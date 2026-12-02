// Drukowanie etykiet półfabrykatu (formularz FPS/PD/07-13.01) na drukarkach TSC 300 dpi (USB + sterownik Windows).
// Etykieta 100 x 80 mm jest generowana jako HTML i drukowana zwykłym oknem druku przeglądarki.
// Kod QR (kwadratowy) zawiera ostatnio wpisane serie półfabrykatów zlecenia. W sterowniku TSC
// trzeba ustawić rozmiar papieru 100 x 80 mm (patrz docs/ETYKIETY_TSC.md).
import qrcode from 'qrcode-generator'

export const LABEL_WIDTH_MM = 100
export const LABEL_HEIGHT_MM = 80
export const LABEL_FORM_CODE = 'FPS/PD/07-13.01'
const DOT_MM = 25.4 / 300 // jeden punkt głowicy 300 dpi
const QR_MAX_MM = 36
const BOX_COUNT = 10

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Zamienia polskie litery na ASCII — skanery podłączone jako klawiatura gubią znaki diakrytyczne. */
export function toAscii(value: string): string {
  return value
    .replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[—–]/g, '-')
    .replace(/[^\x20-\x7e\n]/g, '?')
}

// ─── Kod QR ────────────────────────────────────────────────────────────────

export interface LabelComponent {
  component_label: string
  is_dren: boolean
  batch_number: string | null
  sort_order: number
}

/** Treść kodu QR: nr zlecenia, seria i aktualna (ostatnio wpisana) seria każdego półfabrykatu. */
export function jobQrText(job: Pick<JobLabelData, 'order_number' | 'series_number'>, components: LabelComponent[]): string {
  const lines = [`ZLEC: ${job.order_number.trim()}`, `SERIA: ${job.series_number?.trim() || '-'}`]
  ;[...components].sort((a, b) => a.sort_order - b.sort_order).forEach(c => {
    const name = c.is_dren ? `Dren ${c.component_label}` : c.component_label
    lines.push(`${name}: ${c.batch_number?.trim() || '-'}`)
  })
  return toAscii(lines.join('\n'))
}

/** Macierz modułów QR (true = ciemny), korekcja błędów M. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M')
  qr.addData(toAscii(text), 'Byte')
  qr.make()
  const n = qr.getModuleCount()
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)))
}

/** SVG kodu QR; moduł jest wielokrotnością punktu 300 dpi, żeby był ostry. */
export function qrSvg(text: string, maxSizeMm: number): string {
  const matrix = qrMatrix(text)
  const modules = matrix.length + 8 // strefa ciszy 4 moduły
  const dots = Math.floor(maxSizeMm / (modules * DOT_MM))
  if (dots < 3) throw new Error('Za dużo danych w kodzie QR, żeby zmieścił się czytelnie na etykiecie.')
  const sizeMm = (modules * dots * DOT_MM).toFixed(3)
  const path: string[] = []
  matrix.forEach((row, r) => row.forEach((dark, c) => { if (dark) path.push(`M${c + 4} ${r + 4}h1v1h-1z`) }))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizeMm}mm" height="${sizeMm}mm" viewBox="0 0 ${modules} ${modules}" shape-rendering="crispEdges" role="img" aria-label="Kod QR półfabrykatów"><path d="${path.join('')}"/></svg>`
}

// ─── Etykieta ──────────────────────────────────────────────────────────────

export interface JobLabelData {
  order_number: string
  series_number: string | null
  assortment_name: string
  label_count: number
  multiplier: number
  machineName: string
}

export function normalizeLabelRange(from: number, to: number, total: number): { from: number; to: number } {
  if (!Number.isInteger(total) || total < 1) throw new Error('Zlecenie nie ma etykiet do wydruku.')
  if (!Number.isInteger(from) || !Number.isInteger(to)) throw new Error('Podaj numery etykiet jako liczby całkowite.')
  if (from < 1 || to > total || from > to) throw new Error(`Zakres etykiet musi mieścić się w 1–${total}.`)
  return { from, to }
}

function boxes(value: string | null | undefined): string {
  const chars = [...(value?.trim() ?? '')]
  const count = Math.max(BOX_COUNT, chars.length)
  return `<div class="boxes" style="grid-template-columns:repeat(${count},1fr)">${
    Array.from({ length: count }, (_, i) => `<span>${escapeHtml(chars[i] ?? '')}</span>`).join('')
  }</div>`
}

function labelHtml(job: JobLabelData, index: number, qr: string): string {
  const e = escapeHtml
  return `<section class="label">
  <div class="head"><b>Nazwa półfabrykatu</b><span class="form">${LABEL_FORM_CODE}</span><span class="no">Nr etykiety <i>${index}</i></span></div>
  <div class="name"><span>${e(job.assortment_name)} ${e(job.machineName)}</span><b>${job.multiplier}x</b></div>
  <div class="mid">
    <div class="fields">
      <div class="field"><div class="cap">Nr zlecenia</div>${boxes(job.order_number)}</div>
      <div class="field"><div class="cap">Nr serii</div>${boxes(job.series_number)}</div>
    </div>
    <div class="qr">${qr}</div>
  </div>
  <div class="bottom">
    <div class="sign"><div class="cap">Czytelny podpis</div></div>
    <div class="date"><div class="cap">Data</div></div>
    <div class="kj"><div class="cap">Pieczątka KJ</div></div>
  </div>
</section>`
}

/** Pełny dokument HTML z etykietami od `from` do `to` (numeracja 1..label_count). */
export function buildJobLabelsHtml(job: JobLabelData, components: LabelComponent[], from = 1, to = job.label_count): string {
  const range = normalizeLabelRange(from, to, job.label_count)
  const qr = qrSvg(jobQrText(job, components), QR_MAX_MM)
  const labels: string[] = []
  for (let i = range.from; i <= range.to; i++) labels.push(labelHtml(job, i, qr))
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>Etykiety ${escapeHtml(job.order_number)}</title>
<style>
  @page { size: ${LABEL_WIDTH_MM}mm ${LABEL_HEIGHT_MM}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; color: #000; font-family: 'Segoe UI', Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .label { width: ${LABEL_WIDTH_MM}mm; height: ${LABEL_HEIGHT_MM}mm; padding: 2mm; display: flex; flex-direction: column; gap: 1.2mm; overflow: hidden; page-break-after: always; break-after: page; border: 0.5mm solid #000; }
  .label:last-child { page-break-after: auto; break-after: auto; }
  .head { display: flex; align-items: center; gap: 3mm; font-size: 10pt; }
  .head .form { font-size: 8pt; }
  .head .no { margin-left: auto; font-size: 8.5pt; font-weight: bold; display: flex; align-items: center; gap: 1mm; }
  .head .no i { font-style: normal; font-weight: normal; font-size: 13pt; border: 0.3mm solid #000; min-width: 6mm; text-align: center; line-height: 1.15; }
  .name { display: flex; justify-content: space-between; align-items: baseline; gap: 2mm; font-size: 14pt; line-height: 1.1; }
  .name span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .name b { font-size: 13pt; }
  .mid { display: flex; gap: 1.5mm; }
  .fields { flex: 1; display: flex; flex-direction: column; gap: 1.5mm; min-width: 0; }
  .field { border: 0.5mm solid #000; padding: 0.6mm; }
  .cap { font-weight: bold; font-size: 9pt; line-height: 1.2; }
  .boxes { display: grid; gap: 0.6mm; margin-top: 0.4mm; }
  .boxes span { border: 0.4mm solid #000; height: 8.5mm; display: flex; align-items: center; justify-content: center; font-size: 12pt; font-family: 'Segoe UI', Arial, sans-serif; overflow: hidden; }
  .qr { width: ${QR_MAX_MM}mm; height: ${QR_MAX_MM}mm; display: flex; align-items: center; justify-content: center; }
  .qr svg { display: block; fill: #000; }
  .bottom { flex: 1; display: flex; gap: 1.5mm; min-height: 0; }
  .bottom > div { border: 0.5mm solid #000; padding: 0.6mm 1mm; }
  .sign { flex: 1; } .date { width: 22mm; } .kj { width: ${QR_MAX_MM}mm; }
  @media screen { body { background: #888; padding: 8mm; } .label { background: #fff; margin: 0 auto 6mm; } }
</style></head><body>
${labels.join('\n')}
</body></html>`
}

/** Drukuje etykiety przez ukryty iframe (okno druku przeglądarki → sterownik TSC). */
export function printJobLabels(job: JobLabelData, components: LabelComponent[], from = 1, to = job.label_count): Promise<void> {
  const html = buildJobLabelsHtml(job, components, from, to)
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe')
    frame.setAttribute('aria-hidden', 'true')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
    let done = false
    frame.onload = () => {
      if (done) return
      done = true
      const win = frame.contentWindow
      if (!win) { frame.remove(); reject(new Error('Nie udało się przygotować wydruku.')); return }
      win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 1000))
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
