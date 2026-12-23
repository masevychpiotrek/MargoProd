// Drukowanie etykiet wyrobu (formularz FPS/PD/07-13.01) na drukarkach TSC 300 dpi (USB + sterownik Windows).
// Etykieta (100 x 80 mm, na Automacie 3 - 80 x 60 mm) jest generowana jako HTML i drukowana zwykłym oknem druku przeglądarki.
// Kod kreskowy (Code 128) zawiera tylko serię pojemnika, kod QR (kwadratowy) - serie półfabrykatów.
// W sterowniku TSC trzeba ustawić rozmiar papieru zgodny z etykietą automatu (patrz docs/ETYKIETY_TSC.md).
import qrcode from 'qrcode-generator'
// Logo jako data URI: wydruk idzie przez iframe srcdoc, gdzie względne adresy obrazków nie działają.
import margomedLogo from '@/assets/margomed-logo.png?inline'

export type LabelSize = '100x80' | '80x60'

interface LabelSizeSpec {
  width: number
  height: number
  /** Największy bok kodu QR ze strefą ciszy. */
  qrMax: number
  /** Szerokość na kod kreskowy + serię (wnętrze ramki NR SERII) i szerokość znaku serii (Consolas). */
  seriesRow: number
  seriesChar: number
  /** Seria dłuższa niż tyle znaków jest drukowana mniejszą czcionką (klasa `long`). */
  seriesLongFrom: number
  seriesLongChar: number
  barcodeHeight: number
}

export const LABEL_SIZES: Record<LabelSize, LabelSizeSpec> = {
  '100x80': { width: 100, height: 80, qrMax: 30, seriesRow: 58, seriesChar: 4, seriesLongFrom: Infinity, seriesLongChar: 4, barcodeHeight: 9 },
  // Kod QR z kompletem serii (ok. 340 znaków) ma tu dalej moduł 4 punkty (0,34 mm), tak jak na etykiecie 100 x 80 mm.
  '80x60': { width: 80, height: 60, qrMax: 26.2, seriesRow: 47.5, seriesChar: 3.6, seriesLongFrom: 7, seriesLongChar: 2.9, barcodeHeight: 7 }
}

// Automaty z etykietami innymi niż 100 x 80 mm. Rozmiar musi być zgodny z rolką i ustawieniem sterownika drukarki.
const MACHINE_LABEL_SIZES: Record<string, LabelSize> = { A3: '80x60' }

export function machineLabelSize(code: string | null | undefined): LabelSize {
  return (code && MACHINE_LABEL_SIZES[code.trim().toUpperCase()]) || '100x80'
}

/** Rozmiar do wyświetlenia, np. „80 × 60 mm”. */
export function labelSizeName(size: LabelSize): string {
  return `${LABEL_SIZES[size].width} × ${LABEL_SIZES[size].height} mm`
}

// Treść jest o 1 mm mniejsza od strony: przy stronie równej etykiecie zaokrąglenia przeglądarki potrafią dodać
// pustą stronę po każdej etykiecie, a drukarka wysuwa wtedy dwie etykiety zamiast jednej.
const SAFE_INSET_MM = 1
export const LABEL_FORM_CODE = 'FPS/PD/07-13.01'
const DOT_MM = 25.4 / 300 // jeden punkt głowicy 300 dpi
const SERIES_BOX_COUNT = 8
const BARCODE_MAX_MM = 33.5
// Seria jest na dole etykiety (lewy dolny róg), jak najdalej od kodu QR (prawy górny róg) - czytnik nie łapie
// wtedy obu kodów naraz.

export function escapeHtml(value: string): string {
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

// Krótkie nazwy półfabrykatów w kodzie QR - pełne nazwy (ok. 700 znaków) dawały gęsty kod z modułem 0,25 mm,
// którego czytniki nie odczytywały z wydruku termicznego. Legenda: docs/ETYKIETY_TSC.md.
export const cleanQrValue = (value: string) => value.replace(/[\t\r\n;]+/g, ' ').trim()

const QR_SHORT_NAMES: Record<string, string> = {
  'oslonka igly biorczej': 'Osl.igly',
  'zatyczka odpowietrznika': 'Zatyczka',
  'igla biorcza': 'Igla',
  'komora kroplowa': 'Komora',
  'oslonka lacznika luer lock': 'Osl.LL',
  'lacznik luer lock': 'Lacznik',
  'regulator przeplywu': 'Regulator',
  'rolka regulatora przeplywu': 'Rolka',
  'tasma zabezpieczajaca': 'Tasma',
  'filtr powietrza': 'Filtr pow.',
  'filtr plynu': 'Filtr pl.',
  'rozpuszczalnik': 'Rozpuszcz.'
}

/** Krótka nazwa półfabrykatu w kodzie QR, np. „Igla”, dren „Stacja 2 — prawa” → „D2P”. */
export function qrComponentName(c: Pick<LabelComponent, 'component_label' | 'is_dren'>): string {
  const label = toAscii(c.component_label).replace(/\s+/g, ' ').trim()
  if (c.is_dren) {
    const m = /stacja\s*(\d+)\s*-?\s*(lewa|prawa)/i.exec(label)
    return m ? `D${m[1]}${m[2][0].toUpperCase()}` : `Dren ${label}`
  }
  return QR_SHORT_NAMES[label.toLowerCase()] ?? label
}

/**
 * Treść kodu QR: nr zlecenia, seria i aktualna (ostatnio wpisana) seria każdego półfabrykatu — w JEDNEJ linii,
 * pozycje rozdzielone „;”. Skaner działający jak klawiatura zamienia znak nowej linii na Enter, co ucina
 * odczyt po pierwszej pozycji (i np. wysyła formularz). Przykład:
 * ZLEC:Z/04/12/26;SERIA:A-41001;Osl.igly:2511;Zatyczka:2512;...;D1L:777;D1P:777
 */
export function jobQrText(job: Pick<JobLabelData, 'order_number'>, series: string | null, components: LabelComponent[]): string {
  const parts = [`ZLEC:${cleanQrValue(job.order_number)}`, `SERIA:${cleanQrValue(series ?? '') || '-'}`]
  ;[...components].sort((a, b) => a.sort_order - b.sort_order).forEach(c => {
    parts.push(`${cleanQrValue(qrComponentName(c))}:${cleanQrValue(c.batch_number ?? '') || '-'}`)
  })
  return toAscii(parts.join(';'))
}

/** Macierz modułów QR (true = ciemny), domyślnie korekcja błędów M. */
export function qrMatrix(text: string, ecc: 'M' | 'L' = 'M'): boolean[][] {
  const qr = qrcode(0, ecc)
  qr.addData(toAscii(text), 'Byte')
  qr.make()
  const n = qr.getModuleCount()
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)))
}

/**
 * SVG kodu QR; moduł jest wielokrotnością punktu 300 dpi, żeby był ostry. Wybieramy korekcję błędów (M albo L),
 * przy której moduł wychodzi większy (przy remisie M - odporniejsza na zabrudzenia). Min. 3 punkty (0,25 mm).
 */
export function qrSvg(text: string, maxSizeMm: number, ariaLabel = 'Kod QR półfabrykatów'): string {
  let best: { matrix: boolean[][]; modules: number; dots: number } | null = null
  for (const ecc of ['M', 'L'] as const) {
    const matrix = qrMatrix(text, ecc)
    const modules = matrix.length + 8 // strefa ciszy 4 moduły
    const dots = Math.floor(maxSizeMm / (modules * DOT_MM))
    if (dots >= 3 && (!best || dots > best.dots)) best = { matrix, modules, dots }
  }
  if (!best) throw new Error('Za dużo danych w kodzie QR, żeby zmieścił się czytelnie na etykiecie.')
  const { matrix, modules, dots } = best
  const sizeMm = (modules * dots * DOT_MM).toFixed(3)
  const path: string[] = []
  matrix.forEach((row, r) => row.forEach((dark, c) => { if (dark) path.push(`M${c + 4} ${r + 4}h1v1h-1z`) }))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizeMm}mm" height="${sizeMm}mm" viewBox="0 0 ${modules} ${modules}" shape-rendering="crispEdges" role="img" aria-label="${ariaLabel}"><path d="${path.join('')}"/></svg>`
}

// ─── Code 128 (seria pojemnika) ────────────────────────────────────────────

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

/** Wartości symboli Code 128 (start, dane, suma kontrolna, stop). Parzysta liczba cyfr = zestaw C. */
export function code128Values(text: string): number[] {
  if (!text) throw new Error('Brak treści kodu kreskowego.')
  if (!/^[\x20-\x7e]+$/.test(text)) throw new Error('Kod kreskowy może zawierać tylko znaki ASCII.')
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

/**
 * SVG kodu kreskowego; moduł to całkowita liczba punktów 300 dpi (najchętniej 3 = 0,254 mm), żeby kreski były
 * ostre. Strefa ciszy w SVG to `quiet` modułów - resztę zapewnia białe pole wokół kodu na etykiecie.
 * Zwraca null, gdy kod nie mieści się czytelnie w `maxWidthMm`.
 */
export function code128Svg(text: string, maxWidthMm: number, heightMm: number, quiet = 10, maxDots = 3): string | null {
  const widths = code128Widths(text)
  const modules = widths.reduce((a, b) => a + b, 0) + quiet * 2
  const dots = Math.min(maxDots, Math.floor(maxWidthMm / (modules * DOT_MM)))
  if (dots < 2) return null
  let x = quiet
  const bars: string[] = []
  widths.forEach((w, i) => {
    if (i % 2 === 0) bars.push(`<rect x="${x}" y="0" width="${w}" height="1"/>`)
    x += w
  })
  const widthMm = (modules * dots * DOT_MM).toFixed(3)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm}mm" height="${heightMm}mm" viewBox="0 0 ${modules} 1" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="${escapeHtml(text)}">${bars.join('')}</svg>`
}

// ─── Etykieta ──────────────────────────────────────────────────────────────

export interface JobLabelData {
  order_number: string
  assortment_name: string
  label_count: number
  multiplier: number
  machineName: string
  /** Kod automatu (np. A3) - na etykiecie drukowane jest oznaczenie EW/MA/03. */
  machineCode?: string | null
  operatorName: string
  started_at: string
}

// Oznaczenia automatów w dokumentacji (instrukcja 5.3.3). Nieznany automat - drukowana jest jego nazwa.
const MACHINE_DESIGNATIONS: Record<string, string> = { A3: 'EW/MA/03', A4: 'EW/MA/04' }

export function machineDesignation(code: string | null | undefined, name: string): string {
  return (code && MACHINE_DESIGNATIONS[code.trim().toUpperCase()]) || name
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
  /** Zmiana (I/II/III), na której nadano pojemnik. */
  shift_type?: string | null
  /** Ponowny wydruk już nadanej etykiety - w nagłówku drukowane „KOPIA”. */
  copy?: boolean
}

export function formatLabelDateTime(iso: string | null): { date: string; time: string } {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return { date: '', time: '' }
  return {
    date: d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' }),
    time: d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
  }
}

export function normalizeLabelRange(from: number, to: number, total: number): { from: number; to: number } {
  if (!Number.isInteger(total) || total < 1) throw new Error('Zlecenie nie ma etykiet do wydruku.')
  if (!Number.isInteger(from) || !Number.isInteger(to)) throw new Error('Podaj numery etykiet jako liczby całkowite.')
  if (from < 1 || to > total || from > to) throw new Error(`Zakres etykiet musi mieścić się w 1–${total}.`)
  return { from, to }
}

interface LabelItem {
  labelNo: number
  series: string | null
  qr: string
  operatorName: string
  /** Chwila nadania pojemnika; null = etykieta bez pojemnika (data, godzina i zmiana do wpisania ręcznie). */
  createdAt: string | null
  shift: string
  copy?: boolean
}

/** Dolne pole etykiety: kod kreskowy (tylko seria) i seria dużym tekstem; bez serii - puste kratki. */
export function seriesRowHtml(series: string | null, size: LabelSize = '100x80'): string {
  if (!series) return `<div class="series-boxes">${'<i></i>'.repeat(SERIES_BOX_COUNT)}</div>`
  // Kod kreskowy dostaje miejsce, które zostaje obok tekstu serii - tekst nigdy nie jest ucinany.
  const spec = LABEL_SIZES[size]
  const length = [...series].length
  const long = length >= spec.seriesLongFrom
  const textWidth = length * (long ? spec.seriesLongChar : spec.seriesChar)
  const barcode = code128Svg(series, Math.min(BARCODE_MAX_MM, spec.seriesRow - textWidth), spec.barcodeHeight, 6)
  return `<div class="series-row">${barcode ? `<div class="bc">${barcode}</div>` : ''}<div class="series-val${long ? ' long' : ''}">${escapeHtml(series)}</div></div>`
}

function labelHtml(job: JobLabelData, { labelNo, series, qr, operatorName, createdAt, shift, copy }: LabelItem, size: LabelSize): string {
  const e = escapeHtml
  const { date, time } = formatLabelDateTime(createdAt)
  const seriesHtml = seriesRowHtml(series, size)
  const name = job.assortment_name.trim()
  const v = (value: string) => `<div class="v${value.length > 11 ? ' sm' : ''}">${e(value)}</div>`
  return `<section class="label">
  <header>
    <img class="logo" src="${margomedLogo}" alt="Margomed">
    <div class="doc"><b>ETYKIETA WYROBU</b><span>${LABEL_FORM_CODE}</span></div>
    ${copy ? '<em class="copy">KOPIA</em>' : ''}
    <div class="no"><span>ETYKIETA</span><b>${labelNo}<small> / ${job.label_count}</small></b></div>
  </header>
  <div class="product"><div class="pname"><div class="cap">NAZWA WYROBU</div><span${name.length > 18 ? ' class="long"' : ''}>${e(name)}</span></div><b>${job.multiplier} szt.</b></div>
  <div class="main">
    <div class="left">
      <div class="op"><div class="cap">OPERATOR — CZYTELNY PODPIS</div><div class="v${size === '80x60' && operatorName.length > 22 ? ' sm' : ''}">${e(operatorName)}</div><div class="line"></div></div>
      <div class="grid">
        <div class="w6"><div class="cap">NR ZLECENIA</div>${v(job.order_number)}</div>
        <div class="w6 r"><div class="cap">AUTOMAT</div>${v(machineDesignation(job.machineCode, job.machineName))}</div>
        <div class="w5 b"><div class="cap">DATA</div><div class="v">${e(date)}</div></div>
        <div class="w4 b"><div class="cap">GODZINA</div><div class="v">${e(time)}</div></div>
        <div class="w3 b r"><div class="cap">ZMIANA</div><div class="v">${e(shift)}</div></div>
      </div>
    </div>
    <div class="qr">${qr}<div class="qcap">serie półfabrykatów</div></div>
  </div>
  <div class="bottom">
    <div class="series"><div class="cap">NR SERII MONTAŻOWEJ</div>${seriesHtml}</div>
    <div class="kj"><div class="cap">PIECZĄTKA KJ</div></div>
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
  const size = machineLabelSize(job.machineCode)
  const range = normalizeLabelRange(from, to, job.label_count)
  const byLabel = new Map(containers.map(c => [c.label_no, c]))
  const qrCache = new Map<string, string>()
  const qrFor = (text: string) => {
    let svg = qrCache.get(text)
    if (!svg) { svg = qrSvg(text, LABEL_SIZES[size].qrMax); qrCache.set(text, svg) }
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
      operatorName: c ? (c.operatorName ?? job.operatorName) : '',
      createdAt: c ? c.created_at : null,
      shift: c?.shift_type ?? '',
      copy: c?.copy
    }, size)}</div>`)
  }
  return labelDocumentHtml(`Etykiety ${job.order_number}`, labels, rotation, size)
}

// Te same pola co na 100 x 80 mm, tylko ciaśniej. Reguły nadpisują wspólny styl.
const LABEL_80X60_CSS = `
  .label { padding: 1.1mm 1.5mm; gap: 0.8mm; border-width: 0.5mm; }
  header { gap: 1.8mm; height: 7mm; padding-bottom: 0.8mm; border-bottom-width: 0.5mm; }
  .logo { width: 19mm; }
  .doc b { font-size: 6.5pt; letter-spacing: 0; } .doc span { font-size: 6pt; }
  .copy { font-size: 8pt; border-width: 0.4mm; padding: 0 0.8mm; letter-spacing: 0; }
  .no span { font-size: 5pt; letter-spacing: 0.1mm; } .no b { font-size: 12pt; } .no small { font-size: 7.5pt; }
  .pname span { font-size: 12pt; } .pname span.long { font-size: 10.5pt; }
  .product b { font-size: 11pt; padding: 0.3mm 1.6mm; }
  .cap { font-size: 5pt; letter-spacing: 0.1mm; }
  .main { gap: 1.2mm; }
  .left { gap: 0.8mm; }
  .op { flex: 1; height: auto; padding: 0.4mm 1mm; border-width: 0.4mm; } .op .line { margin-bottom: 0.6mm; }
  .grid { border-width: 0.3mm; }
  .grid > div { padding: 0.3mm 0.9mm; min-height: 6.4mm; }
  .v { font-size: 9pt; } .v.sm { font-size: 7.5pt; line-height: 1.4; }
  .qr { width: 26.2mm; } .qcap { font-size: 5pt; letter-spacing: 0; margin-top: -1mm; line-height: 1; }
  .bottom { gap: 1.2mm; }
  .series { border-width: 0.6mm; padding: 0.4mm 1mm 0.5mm; }
  .series-row { gap: 1.5mm; padding-left: 0; }
  .series-val { font-size: 18pt; } .series-val.long { font-size: 14.5pt; }
  .series-boxes { gap: 0.6mm; margin-top: 0.3mm; } .series-boxes i { height: 7.5mm; }
  .kj { width: 23mm; border-width: 0.4mm; padding: 0.4mm 1mm; }
`

/** Dokument do druku: strony <div class="page"> z gotowymi etykietami i wspólnym stylem. */
export function labelDocumentHtml(title: string, labels: string[], rotation: LabelRotation = 0, size: LabelSize = '100x80'): string {
  const { width, height } = LABEL_SIZES[size]
  const contentW = width - SAFE_INSET_MM
  const contentH = height - SAFE_INSET_MM
  const rotated = rotation !== 0
  const pageW = rotated ? height : width
  const pageH = rotated ? width : height
  const transform = rotation === 90 ? `translateX(${contentH}mm) rotate(90deg)`
    : rotation === 270 ? `translateY(${contentW}mm) rotate(-90deg)` : 'none'
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  @page { size: ${pageW}mm ${pageH}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; color: #000; font-family: 'Segoe UI', Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { width: ${pageW - SAFE_INSET_MM}mm; height: ${pageH - SAFE_INSET_MM}mm; overflow: hidden; position: relative; page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  .label { position: absolute; top: 0; left: 0; transform-origin: 0 0; transform: ${transform}; width: ${contentW}mm; height: ${contentH}mm; padding: 1.8mm 2.2mm; display: flex; flex-direction: column; gap: 1.3mm; overflow: hidden; border: 0.6mm solid #000; }
  header { display: flex; align-items: center; gap: 3mm; border-bottom: 0.7mm solid #000; padding-bottom: 1.3mm; height: 10.5mm; flex: none; }
  .logo { width: 27mm; height: auto; display: block; flex: none; }
  .doc { display: flex; flex-direction: column; line-height: 1.15; white-space: nowrap; } .doc b { font-size: 8pt; letter-spacing: 0.2mm; } .doc span { font-size: 7pt; }
  .copy { font-style: normal; font-weight: 800; font-size: 10pt; border: 0.5mm solid #000; padding: 0 1.2mm; letter-spacing: 0.3mm; }
  .no { margin-left: auto; text-align: right; line-height: 1; white-space: nowrap; } .no span { display: block; font-size: 6pt; font-weight: 700; letter-spacing: 0.3mm; }
  .no b { font-size: 15pt; } .no small { font-size: 9pt; font-weight: 600; }
  .product { display: flex; justify-content: space-between; align-items: flex-end; gap: 2mm; flex: none; }
  .pname { display: flex; flex-direction: column; line-height: 1.05; min-width: 0; }
  .pname span { font-size: 14.5pt; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .pname span.long { font-size: 12pt; }
  .product b { font-size: 13pt; background: #000; color: #fff; padding: 0.6mm 2mm; border-radius: 0.8mm; white-space: nowrap; }
  .main { display: flex; gap: 2mm; flex: none; }
  .left { flex: 1; display: flex; flex-direction: column; gap: 1.3mm; min-width: 0; }
  .cap { font-size: 6pt; font-weight: 700; letter-spacing: 0.25mm; line-height: 1.2; }
  .series { flex: 1; min-width: 0; border: 0.8mm solid #000; padding: 0.8mm 1.4mm 1mm; display: flex; flex-direction: column; }
  .series-row { flex: 1; display: flex; align-items: center; justify-content: space-between; gap: 2mm; padding-left: 0.5mm; } .bc { flex: none; }
  .series-val { font-family: Consolas, 'Courier New', monospace; font-size: 20pt; font-weight: 800; line-height: 1; white-space: nowrap; }
  .bc svg { display: block; fill: #000; }
  .series-boxes { display: grid; grid-template-columns: repeat(${SERIES_BOX_COUNT}, 1fr); gap: 0.7mm; margin-top: 0.5mm; } .series-boxes i { border: 0.35mm solid #000; height: 10mm; }
  .grid { display: grid; grid-template-columns: repeat(12, 1fr); border: 0.35mm solid #000; }
  .grid > div { padding: 0.5mm 1.2mm; min-height: 7.6mm; border-right: 0.35mm solid #000; min-width: 0; } .grid > .r { border-right: 0; } .grid > .b { border-top: 0.35mm solid #000; }
  .w6 { grid-column: span 6; } .w5 { grid-column: span 5; } .w4 { grid-column: span 4; } .w3 { grid-column: span 3; }
  .v { font-size: 10pt; font-weight: 700; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .v.sm { font-size: 8pt; line-height: 1.5; }
  .qr { width: 31mm; display: flex; flex-direction: column; align-items: center; } .qr svg { display: block; fill: #000; } .qcap { font-size: 5.5pt; letter-spacing: 0.2mm; margin-top: -0.6mm; }
  .bottom { flex: 1; display: flex; gap: 2mm; min-height: 0; }
  .op { border: 0.6mm solid #000; padding: 0.8mm 1.4mm; display: flex; flex-direction: column; height: 13mm; flex: none; } .op .line { margin-top: auto; border-bottom: 0.3mm dashed #000; margin-bottom: 0.8mm; }
  .kj { width: 31mm; border: 0.6mm solid #000; padding: 0.8mm 1.4mm; }
${size === '80x60' ? LABEL_80X60_CSS : ''}  @media screen { body { background: #888; padding: 8mm; } .page { background: #fff; margin: 0 auto 6mm; } }
</style></head><body>
${labels.join('\n')}
</body></html>`
}

/** Drukuje etykiety przez ukryty iframe (okno druku przeglądarki → sterownik TSC). */
export function printJobLabels(
  job: JobLabelData, components: LabelComponent[], from = 1, to = job.label_count,
  rotation: LabelRotation = 0, containers: LabelContainer[] = []
): Promise<void> {
  return printLabelHtml(buildJobLabelsHtml(job, components, from, to, rotation, containers))
}

/** Drukuje gotowy dokument HTML etykiet przez ukryty iframe (okno druku przeglądarki → sterownik TSC). */
export function printLabelHtml(html: string): Promise<void> {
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
