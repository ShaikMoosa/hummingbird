/** Axis-aligned bounds in SVG user units (millimetres for KiCad's exports). */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function attribute(tag: string, name: string): number | null {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/** Every point a path's data passes through: endpoints and control points, absolute or relative. */
function pathPoints(data: string): Array<[number, number]> {
  const tokens = data.match(/[MLHVCSQTAZmlhvcsqtaz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const points: Array<[number, number]> = [];
  let command = '';
  let x = 0;
  let y = 0;
  let index = 0;
  const next = () => Number(tokens[index++]);
  const isNumber = () => index < tokens.length && !/^[A-Za-z]$/.test(tokens[index]!);
  while (index < tokens.length) {
    if (!isNumber()) command = tokens[index++]!;
    const relative = command === command.toLowerCase();
    const at = (dx: number, dy: number): [number, number] => (relative ? [x + dx, y + dy] : [dx, dy]);
    switch (command.toUpperCase()) {
      case 'M':
      case 'L':
      case 'T': {
        [x, y] = at(next(), next());
        points.push([x, y]);
        if (command === 'M') command = 'L';
        if (command === 'm') command = 'l';
        break;
      }
      case 'H':
        x = relative ? x + next() : next();
        points.push([x, y]);
        break;
      case 'V':
        y = relative ? y + next() : next();
        points.push([x, y]);
        break;
      case 'C':
        points.push(at(next(), next()), at(next(), next()));
        [x, y] = at(next(), next());
        points.push([x, y]);
        break;
      case 'S':
      case 'Q':
        points.push(at(next(), next()));
        [x, y] = at(next(), next());
        points.push([x, y]);
        break;
      case 'A': {
        const rx = Math.abs(next());
        const ry = Math.abs(next());
        index += 3; // rotation, large-arc and sweep flags
        const start: [number, number] = [x, y];
        [x, y] = at(next(), next());
        // An arc stays within its radii of both ends; that box is conservative and cheap.
        for (const [px, py] of [start, [x, y] as [number, number]]) {
          points.push([px - rx, py - ry], [px + rx, py + ry]);
        }
        break;
      }
      case 'Z':
        break;
      default:
        return points; // Unknown command: keep what was read rather than guess.
    }
  }
  return points.filter(([px, py]) => Number.isFinite(px) && Number.isFinite(py));
}

/**
 * The bounds of everything an SVG draws: path data, rects, circles, polylines and text anchors. A rect
 * covering the whole page (`page`, from the root viewBox) is the sheet background and is skipped. Returns
 * null when nothing is drawn.
 */
export function drawingBounds(svg: string, page?: Bounds): Bounds | null {
  const points: Array<[number, number]> = [];
  for (const match of svg.matchAll(/\sd="([^"]*)"/g)) points.push(...pathPoints(match[1]!));
  for (const [tag] of svg.matchAll(/<rect\b[^>]*>/g)) {
    const x = attribute(tag, 'x') ?? 0;
    const y = attribute(tag, 'y') ?? 0;
    const width = attribute(tag, 'width') ?? 0;
    const height = attribute(tag, 'height') ?? 0;
    const background = page
      && x <= page.minX && y <= page.minY && x + width >= page.maxX && y + height >= page.maxY;
    if (!background) points.push([x, y], [x + width, y + height]);
  }
  for (const [tag] of svg.matchAll(/<circle\b[^>]*>/g)) {
    const cx = attribute(tag, 'cx') ?? 0;
    const cy = attribute(tag, 'cy') ?? 0;
    const r = attribute(tag, 'r') ?? 0;
    points.push([cx - r, cy - r], [cx + r, cy + r]);
  }
  for (const match of svg.matchAll(/<poly(?:line|gon)\b[^>]*\spoints="([^"]*)"/g)) {
    const values = (match[1]!.match(NUMBER) ?? []).map(Number);
    for (let index = 0; index + 1 < values.length; index += 2) points.push([values[index]!, values[index + 1]!]);
  }
  for (const [tag] of svg.matchAll(/<text\b[^>]*>/g)) {
    const x = attribute(tag, 'x');
    const y = attribute(tag, 'y');
    if (x !== null && y !== null) points.push([x, y]);
  }
  if (points.length === 0) return null;
  return points.reduce<Bounds>(
    (bounds, [x, y]) => ({
      minX: Math.min(bounds.minX, x),
      minY: Math.min(bounds.minY, y),
      maxX: Math.max(bounds.maxX, x),
      maxY: Math.max(bounds.maxY, y),
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
}

/**
 * Crop an SVG to what it draws plus `margin`, by rewriting the root element's `viewBox`, `width` and
 * `height` (in mm, KiCad's user unit). Replaces the old fixed `viewBox="20 15 160 110"`, which broke as soon
 * as the sheet, the board or KiCad's output changed. An SVG with nothing drawn is returned unchanged.
 */
export function cropSvgToDrawing(svg: string, margin = 5): string {
  const root = /<svg\b[^>]*>/.exec(svg);
  if (!root) return svg;
  const viewBox = /\sviewBox="([^"]*)"/.exec(root[0])?.[1]?.match(NUMBER)?.map(Number);
  const page = viewBox?.length === 4
    ? { minX: viewBox[0]!, minY: viewBox[1]!, maxX: viewBox[0]! + viewBox[2]!, maxY: viewBox[1]! + viewBox[3]! }
    : undefined;
  const bounds = drawingBounds(svg.slice(root.index + root[0].length), page);
  if (!bounds) return svg;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const x = round(bounds.minX - margin);
  const y = round(bounds.minY - margin);
  const width = round(bounds.maxX - bounds.minX + 2 * margin);
  const height = round(bounds.maxY - bounds.minY + 2 * margin);
  const tag = root[0]
    .replace(/\s(?:width|height|viewBox)="[^"]*"/g, '')
    .replace(/\s*>$/, ` width="${width}mm" height="${height}mm" viewBox="${x} ${y} ${width} ${height}">`);
  return svg.slice(0, root.index) + tag + svg.slice(root.index + root[0].length);
}
