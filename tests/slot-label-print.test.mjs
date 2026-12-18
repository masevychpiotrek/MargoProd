import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import zxing from '@zxing/library'

// Moduły src/lib transpilowane do CommonJS; importy '@/lib/...' rozwiązywane między sobą, reszta z node_modules.
const nodeRequire = createRequire(import.meta.url)
const cache = new Map()
function load(name) {
  if (cache.has(name)) return cache.get(name)
  const source = ts.transpileModule(fs.readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
  }).outputText
  const mod = { exports: {} }
  cache.set(name, mod.exports)
  const req = spec => spec.endsWith('?inline') ? 'data:image/png;base64,TE9HTw=='
    : spec.startsWith('@/lib/') ? load(spec.slice('@/lib/'.length)) : nodeRequire(spec)
  new Function('require', 'module', 'exports', source)(req, mod, mod.exports)
  cache.set(name, mod.exports)
  return mod.exports
}
const { buildSlotLabelsHtml, slotNameFontMm } = load('slotLabelPrint')
const { SCAN_SLOTS, SCANNED_SLOTS } = load('semiProductScan')
const { BinaryBitmap, HybridBinarizer, Code128Reader, RGBLuminanceSource } = zxing

function decodeBarcode(svg) {
  const [, vbX, vbW] = svg.match(/viewBox="(\d+) 0 (\d+) 1"/).map(Number)
  const scale = 3, pad = 20, height = 40, width = (vbW + pad * 2) * scale
  const pixels = new Uint8ClampedArray(width * height).fill(255)
  for (const [, x, w] of svg.matchAll(/<rect x="(\d+)" y="0" width="(\d+)"/g)) {
    for (let px = (Number(x) - vbX + pad) * scale; px < (Number(x) - vbX + pad + Number(w)) * scale; px++) {
      for (let y = 0; y < height; y++) pixels[y * width + px] = 0
    }
  }
  return new Code128Reader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, height)))).getText()
}

test('one 65 x 50 mm page per slot; every barcode decodes to PY-<machine>-<slot>', () => {
  const html = buildSlotLabelsHtml('a3', 'Automat 3', 0, SCAN_SLOTS)
  assert.match(html, /@page \{ size: 65mm 50mm; margin: 0; \}/)
  assert.equal(html.match(/class="page"/g).length, 20)
  assert.ok(html.includes('EW/MA/03'), 'oznaczenie automatu jak na etykiecie wyrobu')
  assert.equal(html.match(/<b>MargoLine<\/b>/g).length, 20, 'logo MargoLine na każdej etykiecie')
  const svgs = [...html.matchAll(/<div class="bc">(<svg[\s\S]*?<\/svg>)<\/div>/g)].map(m => m[1])
  assert.deepEqual(svgs.map(decodeBarcode), SCAN_SLOTS.map(s => `PYA3${String(s.slot).padStart(2, '0')}`))
  for (const svg of svgs) {
    const widthMm = Number(svg.match(/width="([\d.]+)mm"/)[1])
    const modules = Number(svg.match(/viewBox="0 0 (\d+) 1"/)[1])
    assert.ok(widthMm <= 58, 'kod mieści się na etykiecie')
    assert.ok(widthMm / modules >= 0.42, `kreska ≥ 0,42 mm, żeby czytał aparat tabletu (${(widthMm / modules).toFixed(3)} mm)`)
  }
  assert.ok(html.includes('>PY-A3-01<'), 'pod kodem czytelny zapis z myślnikami')
  assert.ok(html.includes('OSŁONKA ŁĄCZNIKA LUER LOCK'))
  assert.ok(html.includes('STACJA 4<br>PRAWA'), 'dren: stacja i strona w osobnych liniach')
  assert.equal((html.match(/>DREN</g) ?? []).length, 8)
})

test('default print skips the four slots that are still entered by hand', () => {
  const html = buildSlotLabelsHtml('A3', 'Automat 3')
  assert.equal(html.match(/class="page"/g).length, 16)
  assert.deepEqual(SCAN_SLOTS.filter(s => s.manual).map(s => s.slot), [9, 10, 11, 12])
  assert.equal(SCANNED_SLOTS.length, 16)
  for (const code of ['PY-A3-09', 'PY-A3-10', 'PY-A3-11', 'PY-A3-12']) assert.ok(!html.includes(code), code)
  assert.ok(html.includes('PY-A3-08') && html.includes('PY-A3-13'))
})

test('rotation swaps the page, a single slot can be reprinted, unknown machine code is refused', () => {
  assert.match(buildSlotLabelsHtml('A3', 'x', 90), /@page \{ size: 50mm 65mm;/)
  const one = buildSlotLabelsHtml('A4', 'Automat 4', 0, SCAN_SLOTS.filter(s => s.slot === 11))
  assert.equal(one.match(/class="page"/g).length, 1)
  assert.ok(one.includes('PY-A4-11') && one.includes('EW/MA/04'))
  assert.throws(() => buildSlotLabelsHtml('', 'x'), /nie ma kodu/)
  assert.throws(() => buildSlotLabelsHtml('A 3', 'x'), /nie ma kodu/)
})

test('long names get a smaller font but stay within two lines', () => {
  assert.ok(slotNameFontMm('Igła biorcza') > slotNameFontMm('Osłonka łącznika luer lock'))
  for (const s of SCAN_SLOTS) assert.ok(slotNameFontMm(s.label) >= 4, `${s.label} czytelne`)
})
