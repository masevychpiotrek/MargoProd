// Drukowanie etykiet półfabrykatu (formularz FPS/PD/07-13.01) na drukarkach TSC 300 dpi (USB + sterownik Windows).
// Etykieta 100 x 80 mm jest generowana jako HTML i drukowana zwykłym oknem druku przeglądarki.
// Kod QR (kwadratowy) zawiera ostatnio wpisane serie półfabrykatów zlecenia. W sterowniku TSC
// trzeba ustawić rozmiar papieru 100 x 80 mm (patrz docs/ETYKIETY_TSC.md).
import qrcode from 'qrcode-generator'

export const LABEL_WIDTH_MM = 100
export const LABEL_HEIGHT_MM = 80
// Treść jest o 1 mm mniejsza od strony: przy stronie równej etykiecie zaokrąglenia przeglądarki potrafią dodać
// pustą stronę po każdej etykiecie, a drukarka wysuwa wtedy dwie etykiety zamiast jednej.
const SAFE_INSET_MM = 1
const CONTENT_W = LABEL_WIDTH_MM - SAFE_INSET_MM
const CONTENT_H = LABEL_HEIGHT_MM - SAFE_INSET_MM
export const LABEL_FORM_CODE = 'FPS/PD/07-13.01'
const DOT_MM = 25.4 / 300 // jeden punkt głowicy 300 dpi
const QR_MAX_MM = 36
const BOX_COUNT = 10
const MAX_BOX_CHARS = 12

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Zamienia polskie litery na ASCII — skanery podłączone jako klawiatura gubią znaki diakrytyczne. */
export function toAscii(value: string): string {
  return value
    .replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[—–]/g, '-')
    .replace(/[^\x20-\x7e]/g, '?')
}

// ─── Kod QR ────────────────────────────────────────────────────────────────

export interface LabelComponent {
  component_label: string
  is_dren: boolean
  batch_number: string | null
  sort_order: number
}

/**
 * Treść kodu QR: nr zlecenia, seria i aktualna (ostatnio wpisana) seria każdego półfabrykatu — w JEDNEJ linii,
 * pozycje rozdzielone „; ”. Skaner działający jak klawiatura zamienia znak nowej linii na Enter, co ucina
 * odczyt po pierwszej pozycji (i np. wysyła formularz).
 */
export function jobQrText(job: Pick<JobLabelData, 'order_number'>, series: string | null, components: LabelComponent[]): string {
  const lines = [`ZLEC: ${job.order_number.trim()}`, `SERIA: ${series?.trim() || '-'}`]
  ;[...components].sort((a, b) => a.sort_order - b.sort_order).forEach(c => {
    const name = c.is_dren ? `Dren ${c.component_label}` : c.component_label
    lines.push(`${name}: ${c.batch_number?.trim() || '-'}`)
  })
  return toAscii(lines.map(line => line.replace(/[\t\r\n;]+/g, ' ').trim()).join('; '))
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
  assortment_name: string
  label_count: number
  multiplier: number
  machineName: string
  operatorName: string
  started_at: string
}

/**
 * Obrót etykiety na stronie. Przeglądarka wysyła stronę 100 x 80 mm jako „poziomą” i część sterowników TSC
 * obraca ją wtedy o 90°, przez co treść wychodzi wzdłuż rolki na dwie etykiety. Dla takich stanowisk
 * strona jest wysyłana jako pionowa 80 x 100 mm z treścią obróconą o 90° lub 270°.
 */
export type LabelRotation = 0 | 90 | 270
export const LABEL_ROTATIONS: LabelRotation[] = [0, 90, 270]
const ROTATION_STORAGE_KEY = 'margoline.labelRotation'

export function loadLabelRotation(): LabelRotation {
  try {
    const value = Number(localStorage.getItem(ROTATION_STORAGE_KEY))
    return (LABEL_ROTATIONS as number[]).includes(value) ? value as LabelRotation : 0
  } catch {
    return 0
  }
}

export function saveLabelRotation(rotation: LabelRotation) {
  try { localStorage.setItem(ROTATION_STORAGE_KEY, String(rotation)) } catch { /* tryb prywatny — trudno */ }
}

/**
 * Pojemnik (= jedna etykieta) z nadaną serią montażową Z-XXXYY (migracja 086). Serie półfabrykatów są
 * zapamiętane z chwili startu pojemnika, więc ponowny wydruk daje identyczny kod QR.
 */
export interface LabelContainer {
  label_no: number
  series_number: string
  batches: LabelComponent[]
  created_at: string
  operatorName?: string
  /** Ponowny wydruk już nadanej etykiety - w nagłówku drukowane „KOPIA”. */
  copy?: boolean
}

function formatLabelDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

export function normalizeLabelRange(from: number, to: number, total: number): { from: number; to: number } {
  if (!Number.isInteger(total) || total < 1) throw new Error('Zlecenie nie ma etykiet do wydruku.')
  if (!Number.isInteger(from) || !Number.isInteger(to)) throw new Error('Podaj numery etykiet jako liczby całkowite.')
  if (from < 1 || to > total || from > to) throw new Error(`Zakres etykiet musi mieścić się w 1–${total}.`)
  return { from, to }
}

function boxes(value: string | null | undefined): string {
  const chars = [...(value?.trim() ?? '')]
  // Długie numery (np. SER-A3-20261201-01) nie mieszczą się czytelnie w kratkach — drukujemy je jednym polem.
  if (chars.length > MAX_BOX_CHARS) return `<div class="text-value">${escapeHtml(chars.join(''))}</div>`
  const count = Math.max(BOX_COUNT, chars.length)
  return `<div class="boxes" style="grid-template-columns:repeat(${count},1fr)">${
    Array.from({ length: count }, (_, i) => `<span>${escapeHtml(chars[i] ?? '')}</span>`).join('')
  }</div>`
}

interface LabelItem { labelNo: number; series: string | null; qr: string; operatorName: string; date: string; copy?: boolean }

function labelHtml(job: JobLabelData, { labelNo: index, series, qr, operatorName, date, copy }: LabelItem): string {
  const e = escapeHtml
  return `<section class="label">
  <div class="head"><b>Nazwa półfabrykatu</b><span class="form">${LABEL_FORM_CODE}</span><span class="no">${copy ? '<em>KOPIA</em>' : ''}Nr etykiety <i>${index}</i></span></div>
  <div class="name"><span>${e(job.assortment_name)} ${e(job.machineName)}</span><b>${job.multiplier}x</b></div>
  <div class="mid">
    <div class="fields">
      <div class="field"><div class="cap">Nr zlecenia</div>${boxes(job.order_number)}</div>
      <div class="field"><div class="cap">Nr serii</div>${boxes(series)}</div>
    </div>
    <div class="qr">${qr}</div>
  </div>
  <div class="bottom">
    <div class="sign"><div class="cap">Czytelny podpis</div><div class="val">${e(operatorName)}</div></div>
    <div class="date"><div class="cap">Data</div><div class="val">${e(formatLabelDate(date))}</div></div>
    <div class="kj"><div class="cap">Pieczątka KJ</div></div>
  </div>
</section>`
}

/**
 * Pełny dokument HTML z etykietami od `from` do `to` (numeracja 1..label_count). Etykieta, dla której operator
 * rozpoczął pojemnik, dostaje jego serię, operatora, datę i zapamiętane serie półfabrykatów; pozostałe mają puste
 * kratki „Nr serii” (do wpisania ręcznie) i aktualne serie półfabrykatów w kodzie QR.
 */
export function buildJobLabelsHtml(
  job: JobLabelData, components: LabelComponent[], from = 1, to = job.label_count,
  rotation: LabelRotation = 0, containers: LabelContainer[] = []
): string {
  const range = normalizeLabelRange(from, to, job.label_count)
  const byLabel = new Map(containers.map(c => [c.label_no, c]))
  const qrCache = new Map<string, string>()
  const qrFor = (text: string) => {
    let svg = qrCache.get(text)
    if (!svg) { svg = qrSvg(text, QR_MAX_MM); qrCache.set(text, svg) }
    return svg
  }
  const labels: string[] = []
  for (let i = range.from; i <= range.to; i++) {
    const c = byLabel.get(i)
    const series = c?.series_number ?? null
    labels.push(`<div class="page">${labelHtml(job, {
      labelNo: i,
      series,
      qr: qrFor(jobQrText(job, series, c ? c.batches : components)),
      operatorName: c ? (c.operatorName ?? job.operatorName) : job.operatorName,
      date: c ? c.created_at : job.started_at,
      copy: c?.copy
    })}</div>`)
  }
  const rotated = rotation !== 0
  const pageW = rotated ? LABEL_HEIGHT_MM : LABEL_WIDTH_MM
  const pageH = rotated ? LABEL_WIDTH_MM : LABEL_HEIGHT_MM
  const transform = rotation === 90 ? `translateX(${CONTENT_H}mm) rotate(90deg)`
    : rotation === 270 ? `translateY(${CONTENT_W}mm) rotate(-90deg)` : 'none'
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>Etykiety ${escapeHtml(job.order_number)}</title>
<style>
  @page { size: ${pageW}mm ${pageH}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; color: #000; font-family: 'Segoe UI', Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { width: ${pageW - SAFE_INSET_MM}mm; height: ${pageH - SAFE_INSET_MM}mm; overflow: hidden; position: relative; page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  .label { position: absolute; top: 0; left: 0; transform-origin: 0 0; transform: ${transform}; width: ${CONTENT_W}mm; height: ${CONTENT_H}mm; padding: 2mm; display: flex; flex-direction: column; gap: 1.2mm; overflow: hidden; border: 0.5mm solid #000; }
  .head { display: flex; align-items: center; gap: 3mm; font-size: 10pt; }
  .head .form { font-size: 8pt; }
  .head .no { margin-left: auto; font-size: 8.5pt; font-weight: bold; display: flex; align-items: center; gap: 1mm; }
  .head .no em { font-style: normal; font-size: 10pt; border: 0.4mm solid #000; padding: 0 1mm; margin-right: 1.5mm; }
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
  .text-value { border: 0.4mm solid #000; height: 8.5mm; margin-top: 0.4mm; display: flex; align-items: center; padding: 0 1.5mm; font-size: 13pt; font-weight: bold; letter-spacing: 0.2mm; white-space: nowrap; overflow: hidden; }
  .qr { width: ${QR_MAX_MM}mm; height: ${QR_MAX_MM}mm; display: flex; align-items: center; justify-content: center; }
  .qr svg { display: block; fill: #000; }
  .bottom { flex: 1; display: flex; gap: 1.5mm; min-height: 0; }
  .bottom > div { border: 0.5mm solid #000; padding: 0.6mm 1mm; }
  .val { font-size: 11pt; font-weight: bold; margin-top: 1mm; line-height: 1.15; overflow-wrap: anywhere; }
  .date .val { font-size: 10.5pt; white-space: nowrap; }
  .sign { flex: 1; min-width: 0; } .date { width: 24mm; } .kj { width: ${QR_MAX_MM}mm; }
  @media screen { body { background: #888; padding: 8mm; } .page { background: #fff; margin: 0 auto 6mm; } }
</style></head><body>
${labels.join('\n')}
</body></html>`
}

/** Drukuje etykiety przez ukryty iframe (okno druku przeglądarki → sterownik TSC). */
export function printJobLabels(
  job: JobLabelData, components: LabelComponent[], from = 1, to = job.label_count,
  rotation: LabelRotation = 0, containers: LabelContainer[] = []
): Promise<void> {
  const html = buildJobLabelsHtml(job, components, from, to, rotation, containers)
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
