// Etykiety PDF → plik SQL z seriami do inwentaryzacji (migracja 103). Wymaga Windows i pdftotext (jest w Git Bash).
//   node scripts/etykiety-pdf-na-sql.mjs "C:/ścieżka/Etykiety.pdf"
// Każda strona = jedna etykieta. Kod kreskowy strony jest odczytywany i musi zgadzać się z wydrukowaną serią;
// przy jakiejkolwiek wątpliwości skrypt kończy się błędem i nie tworzy pliku. Wyjątek: strony z pustym polem do wpisania
// („____”) i z niepewnym wyrobem („BPP ?”) są pomijane i wypisywane - brakuje na nich serii, wyrobu albo liczby sztuk.
// Z opcją --wstrzymane przed ścieżką wszystkie pojemniki z PDF dostają status „Wstrzymany” (migracja 104),
// a z --wstrzymane=SAFETY tylko te, które mają to słowo w nazwie wyrobu.
//   node scripts/etykiety-pdf-na-sql.mjs --razem supabase/imports/A.sql supabase/imports/B.sql
// składa migracje 103 i 104 oraz podane pliki w jeden supabase/imports/WSZYSTKO.sql do wklejenia za jednym razem.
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
  // Bez numeru zlecenia (stoi tuż przed sztukami) i z tekstu przed scaleniem odstępów: „Z/07/11/26   700 szt.” to 700, a „1 728 szt.” to 1728.
  const quantity = Number(/(?<![\d/.]|\d )(\d{1,3}(?: \d{3})+|\d+) ?szt\./.exec(text.replace(/Z\/\d+\/\d{2}\/\d{2}(?!\/)/g, '|'))?.[1].replace(/ /g, ''))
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

/** Nazwa na etykiecie → nazwa w systemie (src/lib/productionJobs.ts); potwierdzone przez kierownika. */
const SAME_PRODUCT = {
  'Infusion SAFETY 180 cm': 'IS PRO SAFETY 180 cm',
  'Infusion Set SAFETY 180 cm': 'IS PRO SAFETY 180 cm',
  'IS PRO SAFETY / 180 cm': 'IS PRO SAFETY 180 cm',
  'Infusion Set Air Pass 150 cm': 'IS PRO AIR PASS 150 cm',
  'Infusion Set Air Pass 180 cm': 'IS PRO AIR PASS 180 cm',
  'Infusion Set IS PRO 150 cm': 'IS PRO 150 cm',
  'Infusion Set IS PRO 180 cm': 'IS PRO 180 cm'
}

/** Pojemniki po przeróbce: osobny wyrób, zawsze zwolnione, także gdy reszta jest wstrzymana (decyzja kierownika). */
const REWORKED = ' po przeróbce'

/** Wersja wyrobu dopisana na etykiecie pod nazwą: osobny wyrób w inwentaryzacji (decyzja kierownika). */
const VARIANT = 'Air Stop / Prime Stop'

/** Serie, na których wyrób wydrukowano ze znakiem zapytania, a kierownik go potwierdził. */
const CONFIRMED_PRODUCT = { 79127: 'Strzykawka 50 ml Zwykła' }

export function readLabels(pdf, skipped = []) {
  const pages = execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', pdf, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\f')
  if (!pages.at(-1).trim()) pages.pop()
  const seen = new Map(), codes = barcodes(pdf, pages.length)
  return pages.flatMap((text, i) => {
    const label = parseLabel(text)
    if (/\?/.test(label.product)) label.product = CONFIRMED_PRODUCT[label.series] ?? label.product
    if (/_{3,}/.test(text) || /\?/.test(label.product)) { skipped.push(`strona ${i + 1}: ${text.replace(/\s+/g, ' ').replace(/(Nr serii \S+).*/, '$1').trim()}`); return [] }
    const code = codes[i], page = `Strona ${i + 1}`
    label.product = SAME_PRODUCT[label.product] ?? label.product
    if (text.includes(VARIANT)) label.product += ` ${VARIANT}`
    if (/PO PRZERÓBCE/i.test(text)) label.product += REWORKED
    // Na etykiecie wyrobu tekst serii bywa rozbity - tam źródłem jest kod kreskowy, a tekst musi go zawierać.
    const series = label.series ?? (code && text.includes(code) ? code : null)
    if (!code || code !== series) throw new Error(`${page}: kod kreskowy „${code}” nie zgadza się z serią „${series}”.`)
    if (!label.product || !Number.isInteger(label.quantity) || label.quantity < 1) throw new Error(`${page}: brak wyrobu albo liczby sztuk.`)
    if (seen.has(series)) throw new Error(`${page}: seria ${series} powtarza się (strona ${seen.get(series)}).`)
    seen.set(series, i + 1)
    return { ...label, series }
  })
}

export function importSql(source, labels, skipped = [], held = false) { // held: true = wszystkie, tekst = wyroby z tym słowem w nazwie
  const onHold = labels.filter(l => !l.product.endsWith(REWORKED) && (held === true || (held && l.product.includes(held))))
  const reworked = labels.filter(l => l.product.endsWith(REWORKED))
  const q = v => v == null ? 'NULL' : `'${v.replace(/'/g, "''")}'`
  const release = reworked.length ? `DELETE FROM inventory_holds WHERE (series_number, order_number) IN (${reworked.map(l => `(${q(l.series)}, ${q(l.order_number)})`).join(', ')});\n` : ''
  // Etykiety wgrane wcześniej pod starą nazwą: zmieniamy nazwę, zamiast dodawać drugi raz.
  const rename = Object.entries(SAME_PRODUCT).filter(([, to]) => labels.some(l => l.product === to)).map(([from, to]) => `UPDATE inventory_labels l SET product = ${q(to)} WHERE product = ${q(from)}
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = ${q(to)} AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = ${q(to)} FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.product = ${q(from)};
`).join('')
  // Etykiety z dopiskiem wgrane wcześniej bez niego: poprawiamy po numerze, bo zwykły wyrób ma tę samą nazwę podstawową.
  const variants = [...new Set(labels.map(l => l.product).filter(p => p.endsWith(VARIANT)))].map(to => {
    const base = to.slice(0, -VARIANT.length - 1), olds = [base, ...Object.keys(SAME_PRODUCT).filter(k => SAME_PRODUCT[k] === base)].map(q).join(', ')
    const codes = labels.filter(l => l.product === to).map(l => q(l.series)).join(', ')
    return `UPDATE inventory_labels l SET product = ${q(to)} WHERE series_number IN (${codes}) AND product IN (${olds})
  AND NOT EXISTS (SELECT 1 FROM inventory_labels x WHERE x.series_number = l.series_number AND x.product = ${q(to)} AND x.order_number IS NOT DISTINCT FROM l.order_number);
UPDATE inventory_items i SET product = ${q(to)} FROM inventory_sessions s WHERE s.id = i.session_id AND s.closed_at IS NULL AND i.code IN (${codes}) AND i.product IN (${olds});
`
  }).join('')
  const holds = onHold.length ? `INSERT INTO inventory_holds (series_number, order_number, source) VALUES
${onHold.map(l => `  (${q(l.series)}, ${q(l.order_number)}, ${q(source)})`).join(',\n')}
ON CONFLICT DO NOTHING;
` : ''
  return `-- ${source}: ${labels.length} etykiet, razem ${labels.reduce((n, l) => n + l.quantity, 0)} szt. Uruchom w Supabase SQL Editor (po migracji ${held ? '104' : '103'}).
-- Można uruchomić ponownie: nic się nie zdubluje ani nie nadpisze. W wyniku sprawdź kolumnę „wynik”.
${skipped.map(s => `-- POMINIĘTA ${s}\n`).join('')}${rename}${variants}${release}${holds}SELECT * FROM inventory_labels_import(${q(source)}, ${q(`[\n${labels.map(l => `  ${JSON.stringify(l)}`).join(',\n')}\n]`)}::jsonb);
`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--razem') {
    const parts = process.argv.slice(3).map(f => readFileSync(f, 'utf8'))
    const before = parts.map(p => p.slice(0, p.indexOf('SELECT * FROM')).replace(/^--.*\r?\n/gm, '')).join('')
    const calls = parts.map(p => p.slice(p.indexOf('SELECT * FROM')).trim().replace(/;$/, ''))
    writeFileSync('supabase/imports/WSZYSTKO.sql', `${['103_inventory_labels', '104_inventory_status'].map(m => readFileSync(`supabase/migrations/${m}.sql`, 'utf8')).join('\n')}
-- ═══ Etykiety ═══ (jeden SELECT, bo SQL Editor pokazuje tylko ostatni wynik)
${before}${calls.join('\nUNION ALL\n')};
`)
    process.exit()
  }
  const option = process.argv.find(a => a.startsWith('--wstrzymane')), held = option ? option.split('=')[1] || true : false
  for (const pdf of process.argv.slice(2).filter(a => a !== option)) {
    const skipped = [], labels = readLabels(pdf, skipped), name = basename(pdf).replace(/\.pdf$/i, '')
    mkdirSync('supabase/imports', { recursive: true })
    const out = `supabase/imports/${name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.sql`
    writeFileSync(out, importSql(basename(pdf), labels, skipped, held))
    console.log(out)
    console.table(labels)
    skipped.forEach(s => console.log('POMINIĘTA', s))
  }
}
