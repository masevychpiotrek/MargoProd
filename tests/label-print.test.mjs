import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
import zxing from '@zxing/library'

const source = ts.transpileModule(fs.readFileSync(new URL('../src/lib/labelPrint.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ES2020, target: ts.ScriptTarget.ES2020 }
}).outputText
const lib = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
const { BitArray, Code128Reader } = zxing

function decode(text) {
  const widths = lib.code128Widths(text)
  const row = [...Array(10).fill(false)]
  widths.forEach((w, i) => { for (let k = 0; k < w; k++) row.push(i % 2 === 0) })
  row.push(...Array(10).fill(false))
  const bits = new BitArray(row.length)
  row.forEach((on, i) => { if (on) bits.set(i) })
  return new Code128Reader().decodeRow(0, bits, new Map()).getText()
}

test('Code 128 round-trips through the ZXing reader used by the dren scanner', () => {
  for (const text of ['Z/12/03/2026', 'S-2026-0451', '123456', '12345', 'abc DEF 09']) {
    assert.equal(decode(text), text)
  }
})

test('every Code 128 symbol has 11 modules (stop 13)', () => {
  const values = lib.code128Values('Ab1')
  const widths = lib.code128Widths('Ab1')
  assert.equal(widths.reduce((a, b) => a + b, 0), (values.length - 1) * 11 + 13)
})

test('rejects non-ASCII barcode content and invalid ranges', () => {
  assert.throws(() => lib.code128Values('ŁÓDŹ'), /ASCII/)
  assert.throws(() => lib.normalizeLabelRange(0, 3, 5), /1–5/)
  assert.throws(() => lib.normalizeLabelRange(4, 3, 5), /1–5/)
  assert.throws(() => lib.normalizeLabelRange(1, 6, 5), /1–5/)
  assert.deepEqual(lib.normalizeLabelRange(2, 2, 5), { from: 2, to: 2 })
})

const job = {
  order_number: 'Z/7/12/2026', series_number: 'S0451', assortment_name: 'IS PRO AIR PASS 180 cm',
  label_count: 12, multiplier: 650, calculated_qty: 7800, started_at: '2026-12-02T06:10:00Z',
  shift_type: 'I', machineName: 'IS PRO 2', operatorName: 'Jan <Test>'
}

test('builds one 100x80 mm page per label with numbering and escaped text', () => {
  const html = lib.buildJobLabelsHtml(job, 3, 5)
  assert.match(html, /@page \{ size: 100mm 80mm; margin: 0; \}/)
  assert.equal(html.match(/<section class="label">/g).length, 3)
  assert.match(html, /3 \/ 12/)
  assert.match(html, /5 \/ 12/)
  assert.doesNotMatch(html, /2 \/ 12/)
  assert.match(html, /Jan &lt;Test&gt;/)
  assert.match(html, /aria-label="S0451"/)
})

test('falls back to the order number when the job has no series', () => {
  assert.equal(lib.jobLabelBarcodeText({ ...job, series_number: null }), 'Z/7/12/2026')
  assert.equal(lib.jobLabelBarcodeText({ ...job, series_number: '  ' }), 'Z/7/12/2026')
})
