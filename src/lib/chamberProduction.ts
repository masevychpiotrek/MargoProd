// Komora IS PRO - półprodukt montowany na magazyn, bez zlecenia (migracja 101).
// Automat napełnia jednocześnie dwa pojemniki (LEWA i PRAWA), każdy z własną serią [Z-]XXXYY z osobnego licznika.
import margomedLogo from '@/assets/margomed-logo.png?inline'
import {
  cleanQrValue, escapeHtml, formatLabelDateTime, labelDocumentHtml, machineDesignation, qrSvg, seriesRowHtml, toAscii,
  type LabelRotation
} from '@/lib/labelPrint'

export const CHAMBER_PRODUCT = 'KOMORA IS PRO'

export type ChamberSide = 'LEWA' | 'PRAWA'
export const CHAMBER_SIDES: ChamberSide[] = ['LEWA', 'PRAWA']

/** Zgodne 1:1 z chamber_component_keys() w migracji 101; `qr` = krótka nazwa w kodzie QR. */
export const CHAMBER_COMPONENTS = [
  { key: 'komora', label: 'Komora', qr: 'Komora' },
  { key: 'igla', label: 'Igła', qr: 'Igla' },
  { key: 'zatyczka', label: 'Zatyczka', qr: 'Zatyczka' },
  { key: 'filtr_plynu', label: 'Filtr płynu', qr: 'Filtr pl.' },
  { key: 'filtr_powietrza', label: 'Filtr powietrza', qr: 'Filtr pow.' },
  { key: 'oslonka_igly', label: 'Osłonka igły', qr: 'Osl.igly' },
  { key: 'mieszanina', label: 'Mieszanina', qr: 'Mieszanina' }
] as const

export interface ChamberBatch { component_key: string; batch_number: string; from_start: boolean; added_at: string }
export interface ChamberContainer {
  id: string; machine_id: string; side: ChamberSide; series_number: string; shift_type: string
  created_at: string; closed_at: string | null; quantity: number | null; reprint_count: number
  batches: ChamberBatch[]
  operator?: { full_name: string } | { full_name: string }[] | null
  machine?: { name: string; code: string } | { name: string; code: string }[] | null
}
export interface ChamberRun { id: string; machine_id: string; operator_id: string; shift_type: string; started_at: string; ended_at: string | null }
export interface ChamberSettings {
  machine_id: string; enabled: boolean; series_prefix: string | null; current_day: number | null; pieces_per_container: number | null
}
export interface ChamberStatus { production_day: number; pieces_per_container: number | null; next_series: string[] }

export const one = <T,>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : v ?? undefined)

/** Praca starsza niż 12 h to zapomniany rekord - ekran prosi o ponowny start. */
export function isRunCurrent(run: Pick<ChamberRun, 'started_at' | 'ended_at'>, now = Date.now()): boolean {
  return !run.ended_at && now - Date.parse(run.started_at) < 12 * 3_600_000
}

/** Serie jednego składnika w pojemniku, w kolejności dodania (pierwsza = ze startu). */
export function batchesOf(container: Pick<ChamberContainer, 'batches'>, key: string): ChamberBatch[] {
  return container.batches.filter(b => b.component_key === key)
    .sort((a, b) => Number(b.from_start) - Number(a.from_start) || Date.parse(a.added_at) - Date.parse(b.added_at))
}

/**
 * Kod QR w jednej linii. Pole „SER.KOMORY” (nie „SERIA”) - ten sam numer może mieć zestaw IS PRO, więc wyszukiwarka
 * zestawów nie może wziąć serii komory za serię wyrobu. Kilka serii składnika łączy „+”.
 */
export function chamberQrText(c: ChamberContainer, machine: string): string {
  return toAscii([
    CHAMBER_PRODUCT, `SER.KOMORY:${c.series_number}`, `STRONA:${c.side}`, `AUTOMAT:${cleanQrValue(machine)}`,
    ...CHAMBER_COMPONENTS.map(k => `${k.qr}:${batchesOf(c, k.key).map(b => cleanQrValue(b.batch_number)).join('+') || '-'}`)
  ].join(';'))
}

export type ChamberQuery = { kind: 'series' | 'batch'; value: string } | null

/** Wpis w wyszukiwarce: kod QR etykiety komory, seria pojemnika (04101, A-04101) albo seria składnika. */
export function parseChamberQuery(input: string): ChamberQuery {
  const text = input.trim()
  if (!text) return null
  const qr = /SER\.KOMORY:([^;]+)/i.exec(text)
  if (qr) return { kind: 'series', value: qr[1].trim().toUpperCase() }
  return { kind: /^([A-Z]-)?\d{5,7}$/i.test(text) ? 'series' : 'batch', value: text }
}

export interface ChamberLabelOptions { machineName: string; machineCode?: string | null; operatorName: string; pieces: number | null; copy?: boolean }

function chamberLabelHtml(c: ChamberContainer, o: ChamberLabelOptions): string {
  const e = escapeHtml
  const machine = machineDesignation(o.machineCode, o.machineName)
  const { date, time } = formatLabelDateTime(c.created_at)
  const pieces = c.quantity ?? o.pieces
  return `<section class="label">
  <header>
    <img class="logo" src="${margomedLogo}" alt="Margomed">
    <div class="doc"><b>PÓŁPRODUKT</b><span>NA MAGAZYN</span></div>
    ${o.copy ? '<em class="copy">KOPIA</em>' : ''}
    <div class="no"><span>STRONA</span><b>${c.side}</b></div>
  </header>
  <div class="product"><div class="pname"><div class="cap">NAZWA</div><span>${CHAMBER_PRODUCT}</span></div><b>${pieces ? `${pieces} szt.` : '........ szt.'}</b></div>
  <div class="main">
    <div class="left">
      <div class="op"><div class="cap">OPERATOR — CZYTELNY PODPIS</div><div class="v">${e(o.operatorName)}</div><div class="line"></div></div>
      <div class="grid">
        <div class="w6"><div class="cap">AUTOMAT</div><div class="v">${e(machine)}</div></div>
        <div class="w6 r"><div class="cap">ZMIANA</div><div class="v">${e(c.shift_type)}</div></div>
        <div class="w6 b"><div class="cap">DATA</div><div class="v">${e(date)}</div></div>
        <div class="w6 b r"><div class="cap">GODZINA</div><div class="v">${e(time)}</div></div>
      </div>
    </div>
    <div class="qr">${qrSvg(chamberQrText(c, machine), 30, 'Kod QR składników')}<div class="qcap">serie składników</div></div>
  </div>
  <div class="bottom">
    <div class="series"><div class="cap">NR SERII KOMORY</div>${seriesRowHtml(c.series_number)}</div>
    <div class="kj"><div class="cap">PIECZĄTKA KJ</div></div>
  </div>
</section>`
}

/** Jedna strona na pojemnik; para LEWA + PRAWA drukuje się jednym wydrukiem (dwie etykiety). */
export function buildChamberLabelsHtml(containers: ChamberContainer[], options: ChamberLabelOptions, rotation: LabelRotation = 0): string {
  return labelDocumentHtml(`Komora ${containers.map(c => c.series_number).join(', ')}`,
    containers.map(c => `<div class="page">${chamberLabelHtml(c, options)}</div>`), rotation)
}
