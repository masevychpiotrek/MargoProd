// Etykiety PDF → plik SQL z seriami do inwentaryzacji (migracja 103). Wymaga Windows i pdftotext (jest w Git Bash).
//   node scripts/etykiety-pdf-na-sql.mjs "C:/ścieżka/Etykiety.pdf"
// Każda strona = jedna etykieta. Kod kreskowy strony jest odczytywany i musi zgadzać się z wydrukowaną serią;
// przy jakiejkolwiek wątpliwości skrypt kończy się błędem i nie tworzy pliku. Wyjątek: strony z pustym polem do wpisania
// („____”) są pomijane i wypisywane - brakuje na nich serii albo liczby sztuk.
//   node scripts/etykiety-pdf-na-sql.mjs --razem supabase/imports/A.sql supabase/imports/B.sql
// składa migrację 103 i podane pliki w jeden supabase/imports/WSZYSTKO.sql do wklejenia za jednym razem.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zxing from '@zxing/library'

/** Seria, wyrób i sztuki z tekstu jednej strony (pdftotext -layout). */
export function parseLabel(text) {
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const all = lines.join('\n')
  // Z tekstu przed scaleniem odstępów: „Z/07/11/26   700 szt.” to 700, a „1 728 szt.” to 1728.
  const quantity = Number(/(?<![\d/.]|\d )(\d{1,3}(?: \d{3})+|\d+) ?szt\./.exec(text)?.[1].replace(/ /g, ''))
  const order_number = /\bZ\/\d+\/\d{2}\/\d{2}\b/.exec(all)?.[0] ?? null
  if (/ETYKIETA WYROBU/.test(all)) {
    const at = lines.findIndex(l => /NAZWA WYROBU/.test(l))
    const product = lines.slice(at + 1).map(l => l.replace(/\d[\d ]* ?szt\..*$/, '').trim()).find(l => /[a-z]/i.test(l))
    return { series: null, product, quantity, order_number }
  }
  return { series: /Nr serii:? *([A-Z0-9-]+)/i.exec(all)?.[1] ?? null, product: lines[0], quantity, order_number }
}

/** Kody kreskowe kolejnych stron (null = nieodczytany). Strony renderuje Windows. */
function barcodes(pdf, count) {
  const dir = mkdtempSync(join(tmpdir(), 'etykiety-'))
  try {
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('pdf-strony-bmp.ps1', import.meta.url)), '-Pdf', resolve(pdf), '-OutDir', dir, '-Width', '2400'], { stdio: ['ignore', 'ignore', 'inherit'] })
    return Array.from({ length: count }, (_, i) => decode(readFileSync(join(dir, `${i + 1}.bmp`))))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function decode(bmp) {
  const start = bmp.readUInt32LE(10), width = bmp.readInt32LE(18), rawHeight = bmp.readInt32LE(22), bytes = bmp.readUInt16LE(28) / 8
  const height = Math.abs(rawHeight), stride = Math.ceil(width * bytes / 4) * 4
  const pixels = new Uint8ClampedArray(width * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels[y * width + x] = bmp[start + (rawHeight > 0 ? height - 1 - y : y) * stride + x * bytes + 1] // zielony = jasność
  }
  const hints = new Map([[zxing.DecodeHintType.TRY_HARDER, true], [zxing.DecodeHintType.POSSIBLE_FORMATS, [zxing.BarcodeFormat.CODE_128]]])
  // Cała strona albo samo pole „NR SERII” etykiety IS PRO: zxing nie znajduje kodu, gdy na lewo od niego jest ramka.
  for (const [x0, x1, y0, y1] of [[0, 1, 0, 1], [0.055, 0.33, 0.8, 0.88]].map(p => p.map((v, i) => Math.round(v * (i < 2 ? width : height))))) {
    const w = x1 - x0, h = y1 - y0, part = new Uint8ClampedArray(w * h)
    for (let y = 0; y < h; y++) part.set(pixels.subarray((y + y0) * width + x0, (y + y0) * width + x1), y * w)
    const bitmap = new zxing.BinaryBitmap(new zxing.GlobalHistogramBinarizer(new zxing.RGBLuminanceSource(part, w, h)))
    try { return new zxing.Code128Reader().decode(bitmap, hints).getText() } catch { /* następna próba */ }
  }
  return null
}

export function readLabels(pdf, skipped = []) {
  const pages = execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', pdf, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\f')
  if (!pages.at(-1).trim()) pages.pop()
  const seen = new Map(), codes = barcodes(pdf, pages.length)
  return pages.flatMap((text, i) => {
    if (/_{3,}/.test(text)) { skipped.push(`strona ${i + 1}: ${text.replace(/\s+/g, ' ').replace(/(Nr serii \S+).*/, '$1').trim()}`); return [] }
    const label = parseLabel(text), code = codes[i], page = `Strona ${i + 1}`
    // Na etykiecie wyrobu tekst serii bywa rozbity - tam źródłem jest kod kreskowy, a tekst musi go zawierać.
    const series = label.series ?? (code && text.includes(code) ? code : null)
    if (!code || code !== series) throw new Error(`${page}: kod kreskowy „${code}” nie zgadza się z serią „${series}”.`)
    if (!label.product || !Number.isInteger(label.quantity) || label.quantity < 1) throw new Error(`${page}: brak wyrobu albo liczby sztuk.`)
    if (seen.has(series)) throw new Error(`${page}: seria ${series} powtarza się (strona ${seen.get(series)}).`)
    seen.set(series, i + 1)
    return { ...label, series }
  })
}

export function importSql(source, labels, skipped = []) {
  const q = v => `'${v.replace(/'/g, "''")}'`
  return `-- ${source}: ${labels.length} etykiet, razem ${labels.reduce((n, l) => n + l.quantity, 0)} szt. Uruchom w Supabase SQL Editor (po migracji 103).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
${skipped.map(s => `-- POMINIĘTA ${s}\n`).join('')}SELECT * FROM inventory_labels_import(${q(source)}, ${q(`[\n${labels.map(l => `  ${JSON.stringify(l)}`).join(',\n')}\n]`)}::jsonb);
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--razem') {
    const parts = process.argv.slice(3).map(f => readFileSync(f, 'utf8'))
    const calls = parts.map(p => p.slice(p.indexOf('SELECT * FROM')).trim().replace(/;$/, ''))
    writeFileSync('supabase/imports/WSZYSTKO.sql', `${readFileSync('supabase/migrations/103_inventory_labels.sql', 'utf8')}
-- ═══ Etykiety ═══ (jeden SELECT, bo SQL Editor pokazuje tylko ostatni wynik)
${calls.join('\nUNION ALL\n')};
`)
    process.exit()
  }
  for (const pdf of process.argv.slice(2)) {
    const skipped = [], labels = readLabels(pdf, skipped), name = basename(pdf).replace(/\.pdf$/i, '')
    mkdirSync('supabase/imports', { recursive: true })
    const out = `supabase/imports/${name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.sql`
    writeFileSync(out, importSql(basename(pdf), labels, skipped))
    console.log(out)
    console.table(labels)
    skipped.forEach(s => console.log('POMINIĘTA', s))
  }
}
