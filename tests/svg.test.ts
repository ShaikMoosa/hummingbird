import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cropSvgToDrawing, drawingBounds } from '../src/server/svg.ts';

const page = (body: string) => [
  '<?xml version="1.0" standalone="no"?>',
  '<svg xmlns="http://www.w3.org/2000/svg"',
  '  version="1.1"',
  '  width="297mm" height="210mm" viewBox="0 0 297 210">',
  '<rect x="0" y="0" width="297" height="210" rx="0" />',
  body,
  '</svg>',
].join('\n');

const rootTag = (svg: string) => /<svg\b[^>]*>/.exec(svg)![0].replace(/\s+/g, ' ');

test('the crop fits the drawing, ignoring the sheet background', () => {
  const svg = page([
    '<path d="M40 50\nL120 50\n" />',
    '<text x="60" y="90">R1</text>',
    '<rect x="100" y="60" width="10" height="20" />',
  ].join('\n'));
  const cropped = cropSvgToDrawing(svg, 5);
  assert.match(rootTag(cropped), /width="90mm" height="50mm" viewBox="35 45 90 50">$/);
  assert.equal(cropped.replace(/<svg\b[^>]*>/, ''), svg.replace(/<svg\b[^>]*>/, ''), 'only the root tag changes');
});

test('relative path commands, H/V and arcs are followed', () => {
  // m 10 10, then relative l 20 0, v 30, an arc of radius 5 ending 10 to the right.
  assert.deepEqual(drawingBounds('<path d="m10 10 l20 0 v30 a5 5 0 0 1 10 0 z" />'), {
    minX: 10,
    minY: 10,
    maxX: 45,
    maxY: 45,
  });
});

test('an SVG with nothing drawn is left as it is', () => {
  const svg = page('');
  assert.equal(cropSvgToDrawing(svg), svg);
});

test('the reference schematic reaches past the old fixed crop', () => {
  // The old preview always used viewBox="20 15 160 110"; the drawing reaches x = 223 mm, so it was clipped.
  const svg = readFileSync(new URL('../apps/web/public/reference/schematic.svg', import.meta.url), 'utf8');
  const body = svg.slice(svg.indexOf('<title>'));
  const bounds = drawingBounds(body, { minX: 0, minY: 0, maxX: 297.0022, maxY: 210.0072 })!;
  assert.ok(bounds.maxX > 180, `drawing ends at x = ${bounds.maxX}`);
  assert.ok(bounds.minX >= 0 && bounds.maxY <= 210);
});
