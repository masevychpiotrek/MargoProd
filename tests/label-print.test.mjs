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
// Logo importowane przez Vite (?inline) - w teście zastępujemy je stałym data URI.
const requireStub = name => name.endsWith('?inline') ? 'data:image/png;base64,TE9HTw==' : require(name)
new Function('require', 'module', 'exports', source)(requireStub, lib, lib.exports)
const { LABEL_SIZES, qrSvg, jobQrText, qrMatrix, buildJobLabelsHtml, normalizeLabelRange, toAscii } = lib.exports
const { BinaryBitmap, HybridBinarizer, QRCodeReader, Code128Reader, RGBLuminanceSource } = zxing

// Rysuje kreski z SVG kodu kreskowego jako obraz (z dodatkową białą strefą) i dekoduje czytnikiem Code 128.
function decodeBarcode(svg) {
  const [, vbX, vbW] = svg.match(/viewBox="(\d+) 0 (\d+) 1"/).map(Number)
  const scale = 3, pad = 20, height = 40, width = (vbW + pad * 2) * scale
  const pixels = new Uint8ClampedArray(width * height).fill(255)
  for (const [, x, w] of svg.matchAll(/<rect x="(\d+)" y="0" width="(\d+)"/g)) {
    for (let px = (Number(x) - vbX + pad) * scale; px < (Number(x) - vbX + pad + Number(w)) * scale; px++) {
      for (let y = 0; y < height; y++) pixels[y * width + px] = 0
    }
  }
  const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, height)))
  return new Code128Reader().decode(bitmap).getText()
}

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
  const lines = text.split(';')
  assert.equal(lines[0], 'ZLEC:Z/41/11/26')
  assert.equal(lines[1], 'SERIA:-')
  assert.equal(lines[2], 'Osl.igly:B2026110/0')
  assert.equal(lines[6], 'Osl.LL:B2026114/4')
  assert.equal(lines[14], 'D1L:DR-5500')
  assert.equal(lines.at(-1), 'D4P:-')
  assert.equal(new Set(lines.map(l => l.split(':')[0])).size, lines.length)   // każdy półfabrykat ma inną nazwę
  assert.equal(lines.length, 2 + components.length)
  assert.match(text, /^[\x20-\x7e]+$/)
})

test('full QR with 20 components decodes back to the same text', () => {
  const text = jobQrText(job, 'A-00302', components)
  assert.equal(decodeQr(text), text)
})

test('label QR with 20 components has modules of at least 4 printer dots (0.34 mm)', () => {
  const html = buildJobLabelsHtml(job, components.map(c => ({ ...c, batch_number: `2511${c.sort_order}/A12` })), 1, 1)
  const svg = html.match(/<svg[^>]*aria-label="Kod QR[^>]*>/)[0]
  const [, size, modules] = svg.match(/width="([\d.]+)mm".*viewBox="0 0 (\d+) /)
  assert.ok(Number(size) / Number(modules) >= 4 * 25.4 / 300 - 1e-9, `moduł ${(Number(size) / Number(modules)).toFixed(3)} mm`)
})

test('full label QR still fits on the label at 300 dpi', () => {
  assert.doesNotThrow(() => buildJobLabelsHtml(job, components.map(c => ({ ...c, batch_number: `${c.batch_number ?? ''}-LONG-SERIES-NUMBER` }))))
})

test('builds one 100x80 mm product label (FPS/PD/07-13.01) per label number with logo, quantity and KJ field', () => {
  const html = buildJobLabelsHtml({ ...job, assortment_name: 'IS <PRO>' }, components, 3, 5)
  assert.match(html, /@page \{ size: 100mm 80mm; margin: 0; \}/)
  assert.equal(html.match(/<section class="label">/g).length, 3)
  for (const n of [3, 4, 5]) assert.match(html, new RegExp(`<b>${n}<small> / 12</small></b>`))
  assert.doesNotMatch(html, /<b>2<small>/)
  assert.match(html, /<img class="logo" src="data:image\/png;base64,/)
  assert.match(html, /ETYKIETA WYROBU<\/b><span>FPS\/PD\/07-13\.01/)
  assert.match(html, /NAZWA WYROBU<\/div><span>IS &lt;PRO&gt;<\/span>/)
  assert.match(html, /<b>700 szt\.<\/b>/)
  assert.match(html, /PIECZĄTKA KJ/)
  assert.match(html, /NR ZLECENIA<\/div><div class="v">Z\/41\/11\/26</)
  // Bez pojemnika: puste kratki serii, brak kodu kreskowego.
  assert.equal(html.match(/<div class="series-boxes">/g).length, 3)
  assert.doesNotMatch(html, /class="bc"/)
})

test('machine is printed as its EW/MA designation, unknown machines by name', () => {
  assert.match(buildJobLabelsHtml({ ...job, machineCode: 'A3' }, components, 1, 1), /AUTOMAT<\/div><div class="v">EW\/MA\/03</)
  assert.match(buildJobLabelsHtml({ ...job, machineCode: 'a4' }, components, 1, 1), /AUTOMAT<\/div><div class="v">EW\/MA\/04</)
  assert.match(buildJobLabelsHtml(job, components, 1, 1), /AUTOMAT<\/div><div class="v">Aut4</)
})

test('rejects invalid ranges and transliterates Polish letters', () => {
  assert.throws(() => normalizeLabelRange(0, 3, 5), /1–5/)
  assert.throws(() => normalizeLabelRange(4, 3, 5), /1–5/)
  assert.throws(() => normalizeLabelRange(1, 6, 5), /1–5/)
  assert.deepEqual(normalizeLabelRange(2, 2, 5), { from: 2, to: 2 })
  assert.equal(toAscii('ŁĄCZNIK łódź — żółć'), 'LACZNIK lodz - zolc')
})

test('container label has operator, date, production hour and shift; blank label leaves them for handwriting', () => {
  const at = '2026-12-03T05:42:00Z'
  const local = new Date(at)
  const hh = String(local.getHours()).padStart(2, '0'), mm = String(local.getMinutes()).padStart(2, '0')
  const html = buildJobLabelsHtml(job, components, 1, 1, 0, [{ label_no: 1, series_number: '30201', batches: components, created_at: at, operatorName: 'Jan Kowalski', shift_type: 'II' }])
  assert.match(html, /CZYTELNY PODPIS<\/div><div class="v">Jan Kowalski<\/div>/)
  assert.match(html, /DATA<\/div><div class="v">03\.12\.2026<\/div>/)
  assert.match(html, new RegExp(`GODZINA</div><div class="v">${hh}:${mm}</div>`))
  assert.match(html, /ZMIANA<\/div><div class="v">II<\/div>/)
  const blank = buildJobLabelsHtml(job, components, 1, 1)
  for (const cap of ['CZYTELNY PODPIS', 'DATA', 'GODZINA', 'ZMIANA']) assert.match(blank, new RegExp(`${cap}</div><div class="v"></div>`))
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

test('series is printed as text plus a Code 128 barcode with only the series, which decodes back', () => {
  for (const series of ['30201', 'A-30201', 'B-100001']) {
    const html = buildJobLabelsHtml(job, components, 1, 1, 0, [{ label_no: 1, series_number: series, batches: components, created_at: '2026-12-01T10:00:00Z' }])
    assert.match(html, new RegExp(`<div class="series-row"><div class="bc"><svg[^]*?</svg></div><div class="series-val">${series}</div>`))
    const svg = html.match(/<div class="bc">(<svg[^]*?<\/svg>)/)[1]
    assert.equal(decodeBarcode(svg), series)
    // moduł 3 punkty 300 dpi, kod mieści się w polu serii
    assert.ok(parseFloat(svg.match(/width="([\d.]+)mm"/)[1]) <= 33.5)
  }
  // Seria za długa na czytelny kod - sam tekst, bez kodu kreskowego.
  const long = buildJobLabelsHtml(job, components, 1, 1, 0, [{ label_no: 1, series_number: 'SER-A3-20261201-01-XYZ', batches: components, created_at: '2026-12-01T10:00:00Z' }])
  assert.match(long, /series-val">SER-A3-20261201-01-XYZ</)
})

test('batch values with line breaks or semicolons cannot split the single-line QR', () => {
  const text = jobQrText(job, null, [{ component_label: 'Igła biorcza', is_dren: false, batch_number: 'A1;\nB2', sort_order: 1 }])
  assert.equal(text, 'ZLEC:Z/41/11/26;SERIA:-;Igla:A1 B2')
})

test('each label uses its own container: series, operator, date and batches snapshot; others stay blank', () => {
  const snapshot = components.map(c => ({ ...c, batch_number: c.batch_number ? `OLD-${c.batch_number}` : null }))
  const html = buildJobLabelsHtml(job, components, 1, 3, 0, [
    { label_no: 1, series_number: 'A-00301', batches: snapshot, created_at: '2026-12-03T05:00:00Z', operatorName: 'Anna Nowak' },
    { label_no: 2, series_number: 'A-00302', batches: components, created_at: '2026-12-03T07:00:00Z' }
  ])
  const pages = html.split('<div class="page">').slice(1)
  assert.equal(pages.length, 3)
  assert.match(pages[0], /series-val">A-00301</)
  assert.match(pages[0], /Anna Nowak/)
  assert.match(pages[0], /03\.12\.2026/)
  assert.match(pages[1], /Patryk Tomicki/)
  assert.doesNotMatch(pages[2], /A-003/)
  assert.match(pages[2], /series-boxes/)
  assert.doesNotMatch(pages[2], /Patryk Tomicki/)
  assert.ok(jobQrText(job, 'A-00301', snapshot).includes('SERIA:A-00301;Osl.igly:OLD-'))
  const qrs = pages.map(p => p.match(/<path d="([^"]+)"/)[1])
  assert.notEqual(qrs[0], qrs[1])
})

test('reprinted container label is marked KOPIA, the original is not', () => {
  const base = { label_no: 1, series_number: '30201', batches: components, created_at: '2026-12-03T05:00:00Z' }
  assert.doesNotMatch(buildJobLabelsHtml(job, components, 1, 1, 0, [base]), /KOPIA/)
  assert.match(buildJobLabelsHtml(job, components, 1, 1, 0, [{ ...base, copy: true }]), /<em class="copy">KOPIA<\/em>/)
})

test('layout: operator on top, big series with barcode at the bottom far from the QR', () => {
  const html = buildJobLabelsHtml(job, components, 1, 1, 0, [{ label_no: 1, series_number: 'B-41101', batches: components, created_at: '2026-12-01T10:00:00Z', operatorName: 'Jan Kowalski' }])
  const at = s => { const i = html.indexOf(s); assert.ok(i >= 0, s); return i }
  assert.ok(at('class="op"') < at('class="qr"'), 'operator w górnej części, obok QR')
  assert.ok(at('class="qr"') < at('class="bottom"'), 'seria pod kodem QR')
  assert.ok(at('class="bottom"') < at('NR SERII MONTAŻOWEJ'))
  assert.ok(at('<div class="bc">') < at('<div class="series-val">'), 'kod kreskowy w lewym dolnym rogu')
  assert.match(html, /\.series-val \{[^}]*font-size: 20pt/)
  assert.doesNotMatch(html, /<footer>|MargoLine/)
})

test('Automat 3 prints 80 x 60 mm labels, other machines stay at 100 x 80 mm', () => {
  const containers = [{ label_no: 1, series_number: '38211', batches: components, created_at: '2026-12-01T10:00:00Z' }]
  const a3 = { ...job, machineCode: 'a3' }
  assert.match(buildJobLabelsHtml(a3, components, 1, 1, 0, containers), /@page \{ size: 80mm 60mm; margin: 0; \}/)
  assert.match(buildJobLabelsHtml(a3, components, 1, 1, 90, containers), /@page \{ size: 60mm 80mm; margin: 0; \}[^]*translateX\(59mm\) rotate\(90deg\)/)
  assert.match(buildJobLabelsHtml(a3, components, 1, 1, 270, containers), /translateY\(79mm\) rotate\(-90deg\)/)
  assert.match(buildJobLabelsHtml({ ...job, machineCode: 'A4' }, components, 1, 1, 0, containers), /@page \{ size: 100mm 80mm; margin: 0; \}/)
  for (const series of ['38211', 'A-38211', 'B-100001']) {
    const html = buildJobLabelsHtml(a3, components, 1, 1, 0, [{ ...containers[0], series_number: series }])
    assert.equal(decodeBarcode(html.match(/<div class="bc">(<svg[^]*?<\/svg>)/)[1]), series)
  }
})

test('80 x 60 mm label keeps the 4-dot QR module for a full set of real-length batches', () => {
  const full = Array.from({ length: 20 }, (_, i) => ({ ...components[i % components.length], sort_order: i, batch_number: '26120345'.slice(0, 8) }))
  const text = jobQrText(job, '38211', full)
  assert.ok(text.length > 300 && text.length <= 367, `długość ${text.length}`)
  const svg = qrSvg(text, LABEL_SIZES['80x60'].qrMax)
  const size = Number(svg.match(/width="([\d.]+)mm"/)[1]), modules = Number(svg.match(/viewBox="0 0 (\d+)/)[1])
  assert.ok(Math.abs(size / modules - 4 * 25.4 / 300) < 0.001, `moduł ${size / modules}`)
})
