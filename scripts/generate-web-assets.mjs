import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'apps', 'web', 'public', 'reference')
const schematic = join(root, 'artifacts', 'reference', 'design.kicad_sch')
const pcb = join(root, 'artifacts', 'reference', 'routed.kicad_pcb')
const cli = process.env.KICAD_CLI ?? 'C:\\Program Files\\KiCad\\10.0\\bin\\kicad-cli.exe'

mkdirSync(outDir, { recursive: true })

function run(args) {
  const result = spawnSync(cli, args, { cwd: root, encoding: 'utf8', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${cli} ${args.join(' ')} failed:\n${result.stderr || result.stdout}`)
  }
}

const schematicDir = mkdtempSync(join(tmpdir(), 'humming-schematic-svg-'))
try {
  run(['sch', 'export', 'svg', '-o', schematicDir, '--exclude-drawing-sheet', schematic])
  const svg = readdirSync(schematicDir).find((name) => name.endsWith('.svg'))
  if (!svg) throw new Error('KiCad did not produce a schematic SVG')
  copyFileSync(join(schematicDir, svg), join(outDir, 'schematic.svg'))
  const schematicPath = join(outDir, 'schematic.svg')
  const cropped = readFileSync(schematicPath, 'utf8').replace(
    /width="[^"]+" height="[^"]+" viewBox="[^"]+"/,
    'width="160mm" height="110mm" viewBox="20 15 160 110"',
  )
  writeFileSync(schematicPath, cropped)
} finally {
  rmSync(schematicDir, { recursive: true, force: true })
}

run([
  'pcb', 'export', 'svg',
  '--mode-single',
  '--page-size-mode', '2',
  '--exclude-drawing-sheet',
  '--layers', 'F.Cu,F.SilkS,F.Mask',
  '-o', join(outDir, 'pcb-front.svg'),
  pcb,
])

run([
  'pcb', 'export', 'svg',
  '--mode-single',
  '--page-size-mode', '2',
  '--exclude-drawing-sheet',
  '--mirror',
  '--layers', 'B.Cu,B.SilkS,B.Mask',
  '-o', join(outDir, 'pcb-back.svg'),
  pcb,
])

run([
  'pcb', 'export', 'glb',
  '--include-tracks',
  '--include-pads',
  '--include-zones',
  '--include-silkscreen',
  '--include-soldermask',
  '-o', join(outDir, 'board.glb'),
  pcb,
])

for (const name of ['schematic.svg', 'pcb-front.svg', 'pcb-back.svg', 'board.glb']) {
  const path = join(outDir, name)
  if (!existsSync(path)) throw new Error(`Missing generated asset: ${path}`)
  console.log(`${name}: generated`)
}
