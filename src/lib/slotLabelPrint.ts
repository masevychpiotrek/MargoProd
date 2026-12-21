// Etykiety miejsc poka-yoke 65 x 50 mm (migracja 099): jedna etykieta na każde miejsce półfabrykatu / drenu automatu.
// Drukowane raz (laminowane, naklejone przy stanowisku) przez okno druku przeglądarki → sterownik TSC 300 dpi.
// W sterowniku TSC trzeba ustawić papier 65 x 50 mm i skalę 100 % (patrz docs/SKANOWANIE_POLFABRYKATOW.md).
import { code128Svg, machineDesignation, printLabelHtml, qrSvg, type LabelRotation } from '@/lib/labelPrint'
import { SCANNED_SLOTS, slotBarcodeValue, slotCode, type ScanSlot } from '@/lib/semiProductScan'

export const SLOT_LABEL_WIDTH_MM = 65
export const SLOT_LABEL_HEIGHT_MM = 50
// Jak przy etykietach wyrobu: treść o 1 mm mniejsza od strony, żeby sterownik nie wysuwał pustej etykiety.
const SAFE_INSET_MM = 1
const CONTENT_W = SLOT_LABEL_WIDTH_MM - SAFE_INSET_MM
const CONTENT_H = SLOT_LABEL_HEIGHT_MM - SAFE_INSET_MM
const NAME_WIDTH_MM = CONTENT_W - 5
const BARCODE_MAX_MM = 58
const BARCODE_HEIGHT_MM = 14
// Moduł do 5 punktów 300 dpi (0,42 mm) - grube kreski czyta aparat tabletu, nie tylko czytnik.
const BARCODE_MAX_DOTS = 5
// Etykieta z kodem QR: nazwa na całą szerokość, pod nią QR i kod miejsca.
const QR_SIZE_MM = 23

/**
 * Rodzaj kodu na etykiecie miejsca. QR (domyślny) aparat tabletu czyta pod każdym kątem i z daleka; kod kreskowy
 * zostaje dla czytników tylko 1D. Kody serii na półfabrykatach i drenach są nadal kreskowe - to tylko etykieta miejsca.
 */
export type SlotLabelCodeType = 'qr' | 'barcode'

// Logo MargoLine (sześciokąt jak na ekranie logowania), białe na czarnym pasku - drukarka termiczna drukuje tylko czerń.
const MARGOLINE_LOGO = '<svg class="hex" viewBox="0 0 22 22" aria-hidden="true">'
  + '<path d="M11 2 L19.5 7 L19.5 15 L11 20 L2.5 15 L2.5 7 Z" stroke="#fff" stroke-width="1.8" fill="none"/>'
  + '<path d="M11 2 L11 20 M2.5 7 L19.5 15 M19.5 7 L2.5 15" stroke="#fff" stroke-width="0.8" opacity="0.45"/>'
  + '<circle cx="11" cy="11" r="2.8" fill="#fff"/></svg>'

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/**
 * Największa czcionka (mm), przy której nazwa mieści się w dwóch liniach. Szerokość znaku pogrubionej wersalikowej
 * czcionki bezszeryfowej ≈ 0,8 wysokości - z zapasem, żeby nazwa nigdy nie była ucięta. „\n” = wymuszony podział.
 */
export function slotNameFontMm(name: string, widthMm = NAME_WIDTH_MM, maxLines = 2): number {
  const paragraphs = name.toUpperCase().split('\n').map(p => p.split(/\s+/).filter(Boolean))
  for (let size = 6.5; size >= 3; size -= 0.25) {
    const perLine = Math.floor(widthMm / (size * 0.8))
    const lines: string[] = []
    for (const words of paragraphs) {
      let line = ''
      for (const word of words) {
        const next = line ? `${line} ${word}` : word
        if (next.length <= perLine) line = next
        else { if (line) lines.push(line); line = word }
      }
      if (line) lines.push(line)
    }
    if (lines.length <= maxLines && lines.every(l => l.length <= perLine)) return size
  }
  return 3
}

/** Nazwa na etykiecie: przy drenie stacja w pierwszej linii, strona w drugiej („STACJA 1” / „LEWA”). */
export function slotLabelName(slot: ScanSlot): string {
  return (slot.isDren ? slot.label.replace(/\s+[—–-]\s+/, '\n') : slot.label).toUpperCase()
}

function slotLabelHtml(designation: string, machineCode: string, slot: ScanSlot, codeType: SlotLabelCodeType): string {
  const code = slotCode(machineCode, slot.slot)
  const kind = slot.isDren ? 'DREN' : `PÓŁFABRYKAT ${String(slot.slot).padStart(2, '0')}`
  const name = slotLabelName(slot)
  if (codeType === 'qr') {
    return `<div class="label">
  <header><span class="brand">${MARGOLINE_LOGO}<b>MargoLine</b></span><b>${escapeHtml(designation)}</b></header>
  <div class="name qrname" style="font-size:${Math.min(5.5, slotNameFontMm(name))}mm">${escapeHtml(name).replace('\n', '<br>')}</div>
  <div class="qrrow">
    <div class="qr">${qrSvg(code, QR_SIZE_MM, `Kod QR miejsca ${code}`)}</div>
    <div class="side">
      <div class="kind">${kind}</div>
      <div class="code big">${escapeHtml(code)}</div>
      <div class="hint">aparat: dowolny kąt</div>
    </div>
  </div>
  <footer>POKA-YOKE · skanuj najpierw miejsce, potem serię</footer>
</div>`
  }
  const barcode = code128Svg(slotBarcodeValue(machineCode, slot.slot), BARCODE_MAX_MM, BARCODE_HEIGHT_MM, 10, BARCODE_MAX_DOTS)
  if (!barcode) throw new Error(`Kod ${code} nie mieści się na etykiecie.`)
  return `<div class="label">
  <header><span class="brand">${MARGOLINE_LOGO}<b>MargoLine</b></span><b>${escapeHtml(designation)}</b></header>
  <div class="kind">${kind}</div>
  <div class="name" style="font-size:${slotNameFontMm(name)}mm">${escapeHtml(name).replace('\n', '<br>')}</div>
  <div class="bc">${barcode}</div>
  <div class="code">${escapeHtml(code)}</div>
  <footer>POKA-YOKE · skanuj najpierw miejsce, potem serię</footer>
</div>`
}

/** Dokument HTML z etykietami miejsc automatu (domyślnie miejsca skanowane, bez pozycji wpisywanych ręcznie). */
export function buildSlotLabelsHtml(
  machineCode: string, machineName: string, rotation: LabelRotation = 0, slots: ScanSlot[] = SCANNED_SLOTS,
  codeType: SlotLabelCodeType = 'qr'
): string {
  const code = machineCode.trim().toUpperCase()
  if (!/^[A-Z0-9]{1,8}$/.test(code)) throw new Error('Automat nie ma kodu (np. A3) — uzupełnij go w Konfiguracji maszyn.')
  const designation = machineDesignation(code, machineName)
  const rotated = rotation !== 0
  const pageW = rotated ? SLOT_LABEL_HEIGHT_MM : SLOT_LABEL_WIDTH_MM
  const pageH = rotated ? SLOT_LABEL_WIDTH_MM : SLOT_LABEL_HEIGHT_MM
  const transform = rotation === 90 ? `translateX(${CONTENT_H}mm) rotate(90deg)`
    : rotation === 270 ? `translateY(${CONTENT_W}mm) rotate(-90deg)` : 'none'
  const pages = slots.map(slot => `<div class="page">${slotLabelHtml(designation, code, slot, codeType)}</div>`)
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>Etykiety miejsc ${escapeHtml(designation)}</title>
<style>
  @page { size: ${pageW}mm ${pageH}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; color: #000; font-family: Arial, 'Segoe UI', sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { width: ${pageW - SAFE_INSET_MM}mm; height: ${pageH - SAFE_INSET_MM}mm; overflow: hidden; position: relative; page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  .label { position: absolute; top: 0; left: 0; transform-origin: 0 0; transform: ${transform}; width: ${CONTENT_W}mm; height: ${CONTENT_H}mm; padding: 1.5mm 2mm; display: flex; flex-direction: column; align-items: center; overflow: hidden; }
  header { width: 100%; display: flex; justify-content: space-between; align-items: center; background: #000; color: #fff; padding: 0 1.5mm; height: 6.5mm; flex: none; font-size: 9pt; }
  .brand { display: flex; align-items: center; gap: 1.2mm; } .brand b { font-size: 10pt; letter-spacing: 0.15mm; }
  .hex { width: 4.6mm; height: 4.6mm; display: block; }
  .kind { flex: none; font-size: 7pt; font-weight: 800; letter-spacing: 0.4mm; margin-top: 0.6mm; }
  .name { flex: 1; width: 100%; display: flex; align-items: center; justify-content: center; text-align: center; font-weight: 800; line-height: 1.05; padding: 0.5mm 0; }
  .bc { flex: none; } .bc svg { display: block; fill: #000; }
  .code { flex: none; font-weight: 800; font-size: 10pt; letter-spacing: 0.3mm; margin-top: 0.4mm; }
  footer { flex: none; font-size: 6pt; margin-top: 0.3mm; }
  .name.qrname { flex: none; height: 11.5mm; padding: 0; }
  .qrrow { flex: 1; width: 100%; display: flex; align-items: center; justify-content: center; gap: 3mm; min-height: 0; }
  .qr { flex: none; } .qr svg { display: block; fill: #000; }
  .side { display: flex; flex-direction: column; align-items: center; gap: 1mm; }
  .side .kind { margin-top: 0; } .code.big { font-size: 13pt; margin: 0; } .hint { font-size: 6.5pt; }
  @media screen { body { background: #888; padding: 8mm; } .page { background: #fff; margin: 0 auto 6mm; } }
</style></head><body>
${pages.join('\n')}
</body></html>`
}

export function printSlotLabels(
  machineCode: string, machineName: string, rotation: LabelRotation = 0, slots?: ScanSlot[], codeType: SlotLabelCodeType = 'qr'
): Promise<void> {
  return printLabelHtml(buildSlotLabelsHtml(machineCode, machineName, rotation, slots, codeType))
}
