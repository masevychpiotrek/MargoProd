import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import zxing from '@zxing/library'

// Moduł jest transpilowany do CommonJS, żeby `import qrcode from 'qrcode-generator'` rozwiązał się z node_modules.
const require = createRequire(import.meta.url)
const source = ts.transpileModule(fs.readFileSync(new URL('../src/lib/labelPrint.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }
}).outputText
const lib = { exports: {} }
new Function('require', 'module', 'exports', source)(require, lib, lib.exports)
const { jobQrText, qrMatrix, buildJobLabelsHtml, normalizeLabelRange, toAscii } = lib.exports
const { BinaryBitmap, HybridBinarizer, QRCodeReader, RGBLuminanceSource } = zxing

// Rysuje macierz jako obraz w skali szarości i dekoduje go pełnym czytnikiem QR (detekcja + dekodowanie).
function decodeQr(text) {
  const matrix = qrMatrix(text)
  const scale = 4, quiet = 4, size = (matrix.length + quiet * 2) * scale
  const pixels = new Uint8ClampedArray(size * size).fill(255)
  matrix.forEach((row, r) => row.forEach((dark, c) => {
    if (!dark) return
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
      pixels[((r + quiet) * scale + y) * size + (c + quiet) * scale + x] = 0
    }
  }))
  const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, size, size)))
  return new QRCodeReader().decode(bitmap).getText()
}

const job = {
  order_number: 'Z/41/11/26', assortment_name: 'IS PRO SAFETY 180 cm',
  label_count: 12, multiplier: 700, machineName: 'Aut4', operatorName: 'Patryk Tomicki', started_at: '2026-12-01T13:30:00Z'
}
const labels = ['Osłonka igły biorczej', 'Zatyczka odpowietrznika', 'Igła biorcza', 'Komora kroplowa', 'Osłonka łącznika luer lock',
  'Łącznik luer lock', 'Regulator przepływu', 'Rolka regulatora przepływu', 'Taśma zabezpieczająca', 'Filtr powietrza', 'Filtr płynu', 'Rozpuszczalnik']
const components = [
  ...labels.map((component_label, i) => ({ component_label, is_dren: false, batch_number: `B${2026110 + i}/${i}`, sort_order: i + 1 })),
  ...Array.from({ length: 8 }, (_, i) => ({ component_label: `Stacja ${Math.floor(i / 2) + 1} — ${i % 2 ? 'prawa' : 'lewa'}`, is_dren: true, batch_number: i === 7 ? null : `DR-${5500 + i}`, sort_order: 13 + i }))
]

test('QR holds the order and the latest batch of every component, in ASCII', () => {
  const text = jobQrText(job, null, [...components].reverse())
  assert.doesNotMatch(text, /[\r\n\t]/)
  const lines = text.split('; ')
  assert.equal(lines[0], 'ZLEC: Z/41/11/26')
  assert.equal(lines[1], 'SERIA: -')
  assert.equal(lines[2], 'Oslonka igly biorczej: B2026110/0')
  assert.equal(lines[6], 'Oslonka lacznika luer lock: B2026114/4')
  assert.equal(lines.at(-1), 'Dren Stacja 4 - prawa: -')
  assert.equal(lines.length, 2 + components.length)
  assert.match(text, /^[\x20-\x7e]+$/)
})

test('full QR with 20 components decodes back to the same text', () => {
  const text = jobQrText(job, 'A-00302', components)
  assert.equal(decodeQr(text), text)
})

test('full label QR still fits on the label at 300 dpi', () => {
  assert.doesNotThrow(() => buildJobLabelsHtml(job, components.map(c => ({ ...c, batch_number: `${c.batch_number ?? ''}-LONG-SERIES-NUMBER` }))))
})

test('builds one 100x80 mm FPS/PD/07-13.01 page per label with numbering and boxes', () => {
  const html = buildJobLabelsHtml({ ...job, assortment_name: 'IS <PRO>' }, components, 3, 5)
  assert.match(html, /@page \{ size: 100mm 80mm; margin: 0; \}/)
  assert.equal(html.match(/<section class="label">/g).length, 3)
  for (const n of [3, 4, 5]) assert.match(html, new RegExp(`Nr etykiety <i>${n}</i>`))
  assert.doesNotMatch(html, /Nr etykiety <i>2<\/i>/)
  assert.match(html, /FPS\/PD\/07-13\.01/)
  assert.match(html, /IS &lt;PRO&gt; Aut4/)
  assert.match(html, /700x/)
  assert.match(html, /Pieczątka KJ/)
  assert.match(html, /<span>Z<\/span><span>\/<\/span><span>4<\/span><span>1<\/span>/)
})

test('rejects invalid ranges and transliterates Polish letters', () => {
  assert.throws(() => normalizeLabelRange(0, 3, 5), /1–5/)
  assert.throws(() => normalizeLabelRange(4, 3, 5), /1–5/)
  assert.throws(() => normalizeLabelRange(1, 6, 5), /1–5/)
  assert.deepEqual(normalizeLabelRange(2, 2, 5), { from: 2, to: 2 })
  assert.equal(toAscii('ŁĄCZNIK łódź — żółć'), 'LACZNIK lodz - zolc')
})

test('prints operator name and job date in the signature and date fields', () => {
  const html = buildJobLabelsHtml(job, components, 1, 1)
  assert.match(html, /Czytelny podpis<\/div><div class="val">Patryk Tomicki<\/div>/)
  assert.match(html, /Data<\/div><div class="val">01\.12\.2026<\/div>/)
})

test('rotated print sends a portrait 80x100 mm page with the label turned', () => {
  const plain = buildJobLabelsHtml(job, components, 1, 1, 0)
  assert.match(plain, /@page \{ size: 100mm 80mm; margin: 0; \}/)
  assert.match(plain, /transform: none;/)
  const r90 = buildJobLabelsHtml(job, components, 1, 1, 90)
  assert.match(r90, /@page \{ size: 80mm 100mm; margin: 0; \}/)
  assert.match(r90, /translateX\(79mm\) rotate\(90deg\)/)
  const r270 = buildJobLabelsHtml(job, components, 1, 1, 270)
  assert.match(r270, /translateY\(99mm\) rotate\(-90deg\)/)
})

test('long series numbers are printed in one field instead of overflowing boxes', () => {
  const html = buildJobLabelsHtml(job, components, 1, 1, 0, [{ label_no: 1, series_number: 'SER-A3-20261201-01', batches: components, created_at: '2026-12-01T10:00:00Z' }])
  assert.match(html, /<div class="text-value">SER-A3-20261201-01<\/div>/)
  assert.match(buildJobLabelsHtml(job, components, 1, 1, 0, [{ label_no: 1, series_number: 'A-00302', batches: components, created_at: '2026-12-01T10:00:00Z' }]), /<span>A<\/span><span>-<\/span><span>0<\/span>/)
})

test('batch values with line breaks or semicolons cannot split the single-line QR', () => {
  const text = jobQrText(job, null, [{ component_label: 'Igła biorcza', is_dren: false, batch_number: 'A1;\nB2', sort_order: 1 }])
  assert.equal(text, 'ZLEC: Z/41/11/26; SERIA: -; Igla biorcza: A1 B2')
})

test('each label uses its own container: series, operator, date and batches snapshot; others stay blank', () => {
  const snapshot = components.map(c => ({ ...c, batch_number: c.batch_number ? `OLD-${c.batch_number}` : null }))
  const html = buildJobLabelsHtml(job, components, 1, 3, 0, [
    { label_no: 1, series_number: 'A-00301', batches: snapshot, created_at: '2026-12-03T05:00:00Z', operatorName: 'Anna Nowak' },
    { label_no: 2, series_number: 'A-00302', batches: components, created_at: '2026-12-03T07:00:00Z' }
  ])
  const pages = html.split('<div class="page">').slice(1)
  assert.equal(pages.length, 3)
  assert.match(pages[0], /<span>3<\/span><span>0<\/span><span>1<\/span>/)
  assert.match(pages[0], /Anna Nowak/)
  assert.match(pages[0], /03\.12\.2026/)
  assert.match(pages[1], /Patryk Tomicki/)
  assert.doesNotMatch(pages[2], /A-003/)
  assert.match(pages[2], /01\.12\.2026/)
  assert.ok(jobQrText(job, 'A-00301', snapshot).includes('SERIA: A-00301; Oslonka igly biorczej: OLD-'))
  const qrs = pages.map(p => p.match(/<path d="([^"]+)"/)[1])
  assert.notEqual(qrs[0], qrs[1])
})

test('reprinted container label is marked KOPIA, the original is not', () => {
  const base = { label_no: 1, series_number: '30201', batches: components, created_at: '2026-12-03T05:00:00Z' }
  assert.doesNotMatch(buildJobLabelsHtml(job, components, 1, 1, 0, [base]), /KOPIA/)
  assert.match(buildJobLabelsHtml(job, components, 1, 1, 0, [{ ...base, copy: true }]), /<em>KOPIA<\/em>Nr etykiety/)
})
