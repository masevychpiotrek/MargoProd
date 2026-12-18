// Stałe i logika dla funkcji "Zlecenie produkcyjne" (identyfikowalność półfabrykatów, moduł operator IS PRO)
import type { ProductionJob, ProductionJobComponent, ProductionJobComponentHistory } from '@/types/database'

export function productionJobPeriod(orderNumber: string): { key: string; label: string; sequence: number } | null {
  const match = /^Z\/(\d+)\/(\d{1,2})\/(\d{2}|\d{4})$/i.exec(orderNumber.trim())
  if (!match) return null
  const month = Number(match[2])
  if (month < 1 || month > 12) return null
  const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3])
  return { key: `${year}-${String(month).padStart(2, '0')}`, label: `${String(month).padStart(2, '0')}/${year}`, sequence: Number(match[1]) }
}

export function compareProductionJobs(a: Pick<ProductionJob, 'order_number' | 'started_at' | 'id'>, b: Pick<ProductionJob, 'order_number' | 'started_at' | 'id'>): number {
  const ap = productionJobPeriod(a.order_number)
  const bp = productionJobPeriod(b.order_number)
  return (bp?.key ?? '').localeCompare(ap?.key ?? '') ||
    (bp?.sequence ?? 0) - (ap?.sequence ?? 0) ||
    b.started_at.localeCompare(a.started_at) || a.id.localeCompare(b.id)
}

// No line breaks or tabs: Excel pastes all series into one cell.
export function formatBatchCell(batches: string[]): string {
  return batches.map(batch => batch.replace(/[\t\r\n]+/g, ' ').trim()).join('; ')
}

export function batchCellHtml(batches: string[]): string {
  const value = formatBatchCell(batches).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  return `<table><tr><td style='mso-number-format:"\\@"'>${value}</td></tr></table>`
}

export interface AssortmentOption {
  name: string
  length_cm: 150 | 180
  multiplier: 700 | 650
}

export const ASSORTMENTS: AssortmentOption[] = [
  { name: 'IS PRO 150 cm',            length_cm: 150, multiplier: 700 },
  { name: 'IS PRO 180 cm',            length_cm: 180, multiplier: 650 },
  { name: 'IS PRO AIR PASS 150 cm',   length_cm: 150, multiplier: 700 },
  { name: 'IS PRO AIR PASS 180 cm',   length_cm: 180, multiplier: 650 },
  { name: 'IS PRO SAFETY 150 cm',     length_cm: 150, multiplier: 700 },
  { name: 'IS PRO SAFETY 180 cm',     length_cm: 180, multiplier: 650 }
]

export interface ComponentDefinition {
  key: string
  label: string
  sort_order: number
}

// Musi być zgodne 1:1 z kluczami wstawianymi przez trigger production_job_seed_components
// w supabase/migrations/045_production_jobs.sql
export const STANDARD_COMPONENTS: ComponentDefinition[] = [
  { key: 'oslonka_igly_biorczej',      label: 'Osłonka igły biorczej',      sort_order: 1 },
  { key: 'zatyczka_odpowietrznika',    label: 'Zatyczka odpowietrznika',    sort_order: 2 },
  { key: 'igla_biorcza',               label: 'Igła biorcza',               sort_order: 3 },
  { key: 'komora_kroplowa',            label: 'Komora kroplowa',            sort_order: 4 },
  { key: 'oslonka_lacznika_luer_lock', label: 'Osłonka łącznika luer lock', sort_order: 5 },
  { key: 'lacznik_luer_lock',          label: 'Łącznik luer lock',          sort_order: 6 },
  { key: 'regulator_przeplywu',        label: 'Regulator przepływu',        sort_order: 7 },
  { key: 'rolka_regulatora_przeplywu', label: 'Rolka regulatora przepływu', sort_order: 8 },
  { key: 'tasma_zabezpieczajaca',      label: 'Taśma zabezpieczająca',      sort_order: 9 },
  { key: 'filtr_powietrza',            label: 'Filtr powietrza',            sort_order: 10 },
  { key: 'filtr_plynu',                label: 'Filtr płynu',                sort_order: 11 },
  { key: 'rozpuszczalnik',             label: 'Rozpuszczalnik',             sort_order: 12 }
]

/**
 * Półfabrykaty, które przy skanowaniu z etykietą miejsca (migracja 099) operator nadal wpisuje ręcznie - ich etykiety
 * nie mają jeszcze kodu. Na ekranie zlecenia mają stałe pole wpisu; etykiety miejsc dla nich nie są drukowane
 * domyślnie. Gdy dostaną kody, wystarczy usunąć je z tej listy.
 */
export const MANUAL_ENTRY_COMPONENT_KEYS: readonly string[] = [
  'tasma_zabezpieczajaca', 'filtr_powietrza', 'filtr_plynu', 'rozpuszczalnik'
]

export function isManualEntryComponent(key: string): boolean {
  return MANUAL_ENTRY_COMPONENT_KEYS.includes(key)
}

export const DREN_COMPONENTS: ComponentDefinition[] = [
  { key: 'dren_st1_lewa',  label: 'Stacja 1 — lewa',  sort_order: 13 },
  { key: 'dren_st1_prawa', label: 'Stacja 1 — prawa', sort_order: 14 },
  { key: 'dren_st2_lewa',  label: 'Stacja 2 — lewa',  sort_order: 15 },
  { key: 'dren_st2_prawa', label: 'Stacja 2 — prawa', sort_order: 16 },
  { key: 'dren_st3_lewa',  label: 'Stacja 3 — lewa',  sort_order: 17 },
  { key: 'dren_st3_prawa', label: 'Stacja 3 — prawa', sort_order: 18 },
  { key: 'dren_st4_lewa',  label: 'Stacja 4 — lewa',  sort_order: 19 },
  { key: 'dren_st4_prawa', label: 'Stacja 4 — prawa', sort_order: 20 }
]

// ─── Seria montażowa Z-XXXYY (instrukcja 5.3.3) ─────────────────────────────

// A = EW/MA/03, B = EW/MA/04 — musi być zgodne z production_job_machine_letter() w migracji 085.
export function formatProductionDay(day: number): string {
  return day < 1000 ? String(day).padStart(3, '0') : String(day)
}

/** Seria pojemnika jak w bazie (production_label_series): [litera-]XXXYY; litera automatu jest opcjonalna. */
export function formatAssemblySeries(prefix: string | null | undefined, day: number, container: number): string {
  const head = prefix?.trim() ? `${prefix.trim().toUpperCase()}-` : ''
  return `${head}${formatProductionDay(day)}${container < 100 ? String(container).padStart(2, '0') : container}`
}

/** Walidacja numeru dnia produkcyjnego wpisanego przez operatora; zwraca komunikat błędu albo null. */
export function productionDayError(value: string, lastDay: number | null): string | null {
  const trimmed = value.trim()
  if (!/^\d{1,4}$/.test(trimmed) || Number(trimmed) < 1) return 'Wpisz numer dnia produkcyjnego automatu (XXX), np. 003.'
  if (lastDay !== null && Number(trimmed) < lastDay) {
    return `Numer dnia nie może być mniejszy niż ostatnio użyty na tym automacie (${formatProductionDay(lastDay)}).`
  }
  return null
}

/** Operator może poprawić numer zlecenia tylko tyle minut od startu (pilnuje też baza, migracja 089). */
export const ORDER_NUMBER_EDIT_MINUTES = 30

/** Ile minut zostało operatorowi na poprawienie numeru zlecenia (0 = już nie można). */
export function orderNumberEditMinutesLeft(startedAt: string, now: Date = new Date()): number {
  const started = new Date(startedAt).getTime()
  if (Number.isNaN(started)) return 0
  return Math.max(0, Math.ceil(ORDER_NUMBER_EDIT_MINUTES - (now.getTime() - started) / 60_000))
}

export function calculateQty(labelCount: number, multiplier: number): number {
  return labelCount * multiplier
}

export function collectComponentBatches(
  components: ProductionJobComponent[],
  history: ProductionJobComponentHistory[]
) {
  const groups = new Map<string, { key: string; label: string; sortOrder: number; batches: Set<string> }>()
  const byId = new Map(components.map(component => [component.id, component]))
  const add = (component: ProductionJobComponent, value: string | null) => {
    const key = component.is_dren ? 'dren' : component.component_key
    let group = groups.get(key)
    if (!group) {
      group = { key, label: component.is_dren ? 'Dren' : component.component_label, sortOrder: component.sort_order, batches: new Set() }
      groups.set(key, group)
    }
    const batch = value?.trim()
    if (batch) group.batches.add(batch)
  }
  components.forEach(component => add(component, component.batch_number))
  history.forEach(entry => {
    const component = byId.get(entry.component_id)
    if (!component) return
    add(component, entry.previous_batch_number)
    add(component, entry.new_batch_number)
  })
  return [...groups.values()]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(group => ({ key: group.key, label: group.label, batches: [...group.batches].sort((a, b) => a.localeCompare(b, 'pl', { numeric: true })) }))
}

// ─── Walidacja numeru serii/partii ──────────────────────────────────────────

const BANNED_BATCH_VALUES = ['xxx', 'test', 'brak', 'nie wiem', '123', '-', 'n/a', 'brak danych', 'asdf']

function normalize(value: string) {
  return value.trim().toLowerCase()
}

function isRepeatedChar(value: string) {
  return /^(.)\1*$/.test(value)
}

export function isPlausibleBatchNumber(value: string | null | undefined): boolean {
  if (!value) return false
  const trimmed = value.trim()
  if (trimmed.length < 3) return false
  const normalized = normalize(trimmed)
  if (BANNED_BATCH_VALUES.includes(normalized)) return false
  if (isRepeatedChar(trimmed)) return false
  return true
}

// ─── Format kopiowania (jedno źródło prawdy — podgląd operatora + kopiowanie kierownika) ──

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export interface JobCopyContext {
  job: ProductionJob
  machineName: string
  operatorName: string
  components: ProductionJobComponent[]
  history: (ProductionJobComponentHistory & { component_label?: string; changed_by_name?: string })[]
}

export function formatJobCopyText({ job, machineName, operatorName, components, history }: JobCopyContext): string {
  const standard = components.filter(c => !c.is_dren).sort((a, b) => a.sort_order - b.sort_order)
  const dren = components.filter(c => c.is_dren).sort((a, b) => a.sort_order - b.sort_order)

  const lines: string[] = [
    `Zlecenie produkcyjne: ${job.order_number}`,
    `Seria produkcyjna: ${job.series_number ?? '—'}`,
    `Automat: ${machineName}`,
    `Zmiana: ${job.shift_type ?? '—'}`,
    `Operator: ${operatorName}`,
    `Asortyment: ${job.assortment_name}`,
    `Liczba etykiet: ${job.label_count}`,
    `Przelicznik: ${job.multiplier}`,
    `Ilość sztuk: ${job.calculated_qty.toLocaleString('pl-PL')}`,
    `Start: ${formatDateTime(job.started_at)}`,
    '',
    'Półfabrykaty:'
  ]
  const batchesFor = (c: ProductionJobComponent) => collectComponentBatches([c], history)[0]?.batches.join(', ') || '—'
  standard.forEach(c => lines.push(`- ${c.component_label}: ${batchesFor(c)}`))
  lines.push('', 'Dren:')
  dren.forEach(c => lines.push(`- ${c.component_label}: ${batchesFor(c)}`))
  lines.push('', 'Wymiany:')
  if (history.length === 0) {
    lines.push('- brak wymian')
  } else {
    history.slice().sort((a, b) => a.changed_at.localeCompare(b.changed_at) || a.id.localeCompare(b.id)).forEach(h => {
      lines.push(`- ${formatDateTime(h.changed_at)} ${h.component_label ?? ''} zmieniono z ${h.previous_batch_number ?? '—'} na ${h.new_batch_number}, operator: ${h.changed_by_name ?? '—'}`)
    })
  }

  return lines.join('\n')
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
