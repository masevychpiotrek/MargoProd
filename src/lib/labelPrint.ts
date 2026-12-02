// Drukowanie etykiet zlecenia produkcyjnego IS PRO na drukarkach TSC (300 dpi, USB + sterownik Windows).
// Etykieta 100 x 80 mm jest generowana jako HTML i drukowana zwykłym oknem druku przeglądarki,
// więc nie potrzeba żadnego agenta ani dodatkowej instalacji. W sterowniku TSC trzeba ustawić
// rozmiar papieru 100 x 80 mm (patrz docs/ETYKIETY_TSC.md).

export const LABEL_WIDTH_MM = 100
export const LABEL_HEIGHT_MM = 80
const DOT_MM = 25.4 / 300 // jeden punkt głowicy 300 dpi

// ─── Code 128 ───────────────────────────────────────────────────────────────

// Szerokości kresek/przerw dla wartości 0..106 (106 = STOP).
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
]
const START_B = 104
const START_C = 105
const STOP = 106

/** Zwraca wartości symboli Code 128 (start, dane, suma kontrolna, stop). */
export function code128Values(text: string): number[] {
  if (!text) throw new Error('Brak treści kodu kreskowego.')
  if (!/^[\x20-\x7e]+$/.test(text)) throw new Error('Kod kreskowy może zawierać tylko znaki ASCII (bez polskich liter).')
  const values: number[] = []
  if (/^\d+$/.test(text) && text.length % 2 === 0 && text.length >= 4) {
    values.push(START_C)
    for (let i = 0; i < text.length; i += 2) values.push(Number(text.slice(i, i + 2)))
  } else {
    values.push(START_B)
    for (const ch of text) values.push(ch.charCodeAt(0) - 32)
  }
  const checksum = values.reduce((sum, value, i) => sum + value * (i === 0 ? 1 : i), 0) % 103
  values.push(checksum, STOP)
  return values
}

/** Szerokości modułów na przemian kreska/przerwa, zaczynając od kreski. */
export function code128Widths(text: string): number[] {
  return code128Values(text).flatMap(value => [...CODE128_PATTERNS[value]].map(Number))
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** SVG kodu kreskowego w milimetrach; moduł jest wielokrotnością punktu 300 dpi, żeby kreski były ostre. */
export function code128Svg(text: string, maxWidthMm: number, heightMm: number): string {
  const widths = code128Widths(text)
  const modules = widths.reduce((a, b) => a + b, 0) + 20 // + strefy ciszy 10 modułów z każdej strony
  const dots = Math.max(1, Math.min(4, Math.floor(maxWidthMm / (modules * DOT_MM))))
  if (modules * DOT_MM > maxWidthMm) throw new Error('Tekst jest za długi na kod kreskowy etykiety.')
  const moduleMm = dots * DOT_MM
  let x = 10
  const bars: string[] = []
  widths.forEach((w, i) => {
    if (i % 2 === 0) bars.push(`<rect x="${x}" y="0" width="${w}" height="1"/>`)
    x += w
  })
  const widthMm = (modules * moduleMm).toFixed(3)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${modules} 1" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="${escapeHtml(text)}">${bars.join('')}</svg>`
}

// ─── Etykieta zlecenia ─────────────────────────────────────────────────────

export interface JobLabelData {
  order_number: string
  series_number: string | null
  assortment_name: string
  label_count: number
  multiplier: number
  calculated_qty: number
  started_at: string
  shift_type: string | null
  machineName: string
  operatorName: string
}

export function jobLabelBarcodeText(job: Pick<JobLabelData, 'series_number' | 'order_number'>): string {
  return job.series_number?.trim() || job.order_number.trim()
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

export function normalizeLabelRange(from: number, to: number, total: number): { from: number; to: number } {
  if (!Number.isInteger(total) || total < 1) throw new Error('Zlecenie nie ma etykiet do wydruku.')
  if (!Number.isInteger(from) || !Number.isInteger(to)) throw new Error('Podaj numery etykiet jako liczby całkowite.')
  if (from < 1 || to > total || from > to) throw new Error(`Zakres etykiet musi mieścić się w 1–${total}.`)
  return { from, to }
}

function labelHtml(job: JobLabelData, index: number, barcode: string): string {
  const e = escapeHtml
  return `<section class="label">
  <header><span>ZLECENIE PRODUKCYJNE</span><span>${e(formatDate(job.started_at))}</span></header>
  <div class="assortment">${e(job.assortment_name)}</div>
  <table>
    <tr><th>Zlecenie</th><td>${e(job.order_number)}</td><th>Etykieta</th><td>${index} / ${job.label_count}</td></tr>
    <tr><th>Seria</th><td>${e(job.series_number ?? '—')}</td><th>Ilość</th><td>${job.multiplier.toLocaleString('pl-PL')} szt.</td></tr>
    <tr><th>Automat</th><td>${e(job.machineName)}</td><th>Zmiana</th><td>${e(job.shift_type ?? '—')}</td></tr>
    <tr><th>Operator</th><td colspan="3">${e(job.operatorName)}</td></tr>
  </table>
  <div class="barcode">${barcode}<div class="hri">${e(jobLabelBarcodeText(job))}</div></div>
</section>`
}

/** Pełny dokument HTML z etykietami od `from` do `to` (numeracja 1..label_count). */
export function buildJobLabelsHtml(job: JobLabelData, from = 1, to = job.label_count): string {
  const range = normalizeLabelRange(from, to, job.label_count)
  const barcode = code128Svg(jobLabelBarcodeText(job), LABEL_WIDTH_MM - 8, 17)
  const labels: string[] = []
  for (let i = range.from; i <= range.to; i++) labels.push(labelHtml(job, i, barcode))
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>Etykiety ${escapeHtml(job.order_number)}</title>
<style>
  @page { size: ${LABEL_WIDTH_MM}mm ${LABEL_HEIGHT_MM}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .label { width: ${LABEL_WIDTH_MM}mm; height: ${LABEL_HEIGHT_MM}mm; padding: 3mm 4mm; display: flex; flex-direction: column; overflow: hidden; page-break-after: always; break-after: page; }
  .label:last-child { page-break-after: auto; break-after: auto; }
  header { display: flex; justify-content: space-between; font-size: 9pt; font-weight: bold; border-bottom: 0.4mm solid #000; padding-bottom: 1mm; }
  .assortment { font-size: 17pt; font-weight: bold; line-height: 1.1; margin: 1.8mm 0 1.2mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; table-layout: fixed; }
  th { text-align: left; font-weight: normal; width: 17mm; padding: 0.6mm 0; vertical-align: top; }
  td { font-weight: bold; padding: 0.6mm 1mm 0.6mm 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .barcode { margin-top: auto; text-align: center; }
  .barcode svg { display: block; margin: 0 auto; fill: #000; }
  .hri { font-family: 'Courier New', monospace; font-size: 11pt; font-weight: bold; letter-spacing: 0.5mm; margin-top: 0.6mm; }
  @media screen { body { background: #888; padding: 8mm; } .label { background: #fff; margin: 0 auto 6mm; } }
</style></head><body>
${labels.join('\n')}
</body></html>`
}

/** Drukuje etykiety przez ukryty iframe (okno druku przeglądarki → sterownik TSC). */
export function printJobLabels(job: JobLabelData, from = 1, to = job.label_count): Promise<void> {
  const html = buildJobLabelsHtml(job, from, to)
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
    let done = false
    const cleanup = () => setTimeout(() => frame.remove(), 1000)
    frame.onload = () => {
      if (done) return
      done = true
      const win = frame.contentWindow
      if (!win) { frame.remove(); reject(new Error('Nie udało się przygotować wydruku.')); return }
      win.addEventListener('afterprint', cleanup)
      try {
        win.focus()
        win.print()
        resolve()
      } catch (error) {
        frame.remove()
        reject(error instanceof Error ? error : new Error('Nie udało się otworzyć okna druku.'))
      }
      // Część przeglądarek nie wysyła afterprint z iframe — sprzątamy po dłuższym czasie.
      setTimeout(() => frame.remove(), 60_000)
    }
    frame.srcdoc = html
    document.body.appendChild(frame)
  })
}
