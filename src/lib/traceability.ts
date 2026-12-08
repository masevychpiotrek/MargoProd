// Odtworzenie produkcji (traceability): z czego powstał wyrób (pojemnik) i gdzie trafiła seria półfabrykatu.
// Czyste funkcje - bez bazy, testowane w tests/traceability.test.mjs.

export interface TraceComponent { id: string; component_label: string; is_dren: boolean; batch_number: string | null; sort_order: number }
export interface TraceHistory { component_id: string; previous_batch_number: string | null; new_batch_number: string; changed_at: string; changed_by_name?: string }
export interface TraceContainer {
  id: string; job_id: string; production_day: number; container_no: number; series_number: string; created_at: string
  batches: { component_label: string; is_dren: boolean; batch_number: string | null; sort_order: number }[]
}
export interface UsedBatch {
  component_label: string
  is_dren: boolean
  sort_order: number
  /** Seria w chwili startu pojemnika. */
  batch: string | null
  /** Wymiany półfabrykatu w trakcie napełniania tego pojemnika (seria nowa też weszła do wyrobu). */
  changes: { from: string | null; to: string; at: string; by?: string }[]
}

export type TraceQuery =
  | { kind: 'order'; value: string }
  | { kind: 'series'; value: string }
  | { kind: 'batch'; value: string }
  | { kind: 'empty' }

/**
 * Rozpoznaje wpis: numer zlecenia (Z/04/12/26, także „04/12/26”), kod QR etykiety
 * („ZLEC:…;SERIA:B-41101;…” - bierzemy serię), serię pojemnika (cyfry, ew. z literą automatu „B-41101”)
 * albo - wszystko inne - serię półfabrykatu.
 */
export function parseTraceQuery(input: string): TraceQuery {
  const text = input.trim()
  if (!text) return { kind: 'empty' }
  const qrSeries = /SERIA:([^;]+)/i.exec(text)
  if (qrSeries && qrSeries[1].trim() !== '-') return { kind: 'series', value: qrSeries[1].trim().toUpperCase() }
  const qrOrder = /ZLEC:([^;]+)/i.exec(text)
  if (qrOrder) return { kind: 'order', value: qrOrder[1].trim().toUpperCase() }
  const order = /^(?:Z\s*\/\s*)?(\d+)\s*\/\s*(0[1-9]|1[0-2])\s*\/\s*(\d{2})$/i.exec(text)
  if (order) return { kind: 'order', value: `Z/${order[1]}/${order[2]}/${order[3]}` }
  if (/^([A-Z]-)?\d{5,7}$/i.test(text)) return { kind: 'series', value: text.toUpperCase() }
  return { kind: 'batch', value: text }
}

/** Seria bez litery automatu: „B-41101” → „41101” (do porównań). */
export const bareSeries = (s: string) => s.replace(/^[A-Z]-/i, '')

/**
 * Serie półfabrykatów, z których powstał pojemnik: stan w chwili startu + wymiany do startu następnego
 * pojemnika tego zlecenia (albo do końca zlecenia - `until`). Brak zapisanego stanu (stare pojemniki) →
 * odtwarzamy z historii wymian.
 */
export function batchesInUse(container: TraceContainer, until: string | null, components: TraceComponent[], history: TraceHistory[]): UsedBatch[] {
  const start = Date.parse(container.created_at)
  const end = until ? Date.parse(until) : Infinity
  return [...components].sort((a, b) => a.sort_order - b.sort_order).map(c => {
    const own = history.filter(h => h.component_id === c.id).sort((a, b) => Date.parse(a.changed_at) - Date.parse(b.changed_at))
    const snap = container.batches.find(b => b.component_label === c.component_label && b.is_dren === c.is_dren)
    let batch: string | null
    if (snap) batch = snap.batch_number
    else {
      const before = own.filter(h => Date.parse(h.changed_at) <= start).pop()
      const firstAfter = own.find(h => Date.parse(h.changed_at) > start)
      batch = before ? before.new_batch_number : firstAfter ? firstAfter.previous_batch_number : c.batch_number
    }
    const changes = own.filter(h => { const t = Date.parse(h.changed_at); return t > start && t < end })
      .map(h => ({ from: h.previous_batch_number, to: h.new_batch_number, at: h.changed_at, by: h.changed_by_name }))
    return { component_label: c.component_label, is_dren: c.is_dren, sort_order: c.sort_order, batch, changes }
  })
}

/** Czy seria półfabrykatu weszła do pojemnika (na starcie albo przez wymianę w trakcie). */
export function usesBatch(used: UsedBatch[], batch: string): boolean {
  const b = batch.trim().toLowerCase()
  return used.some(u => u.batch?.trim().toLowerCase() === b || u.changes.some(ch => ch.to.trim().toLowerCase() === b))
}

/** Zakresy serii jak w bazie (095): kolejne pojemniki dnia → „41101-41122, 41201-41288”. */
export function formatSeriesRanges(containers: Pick<TraceContainer, 'production_day' | 'container_no' | 'series_number'>[]): string {
  const sorted = [...containers].sort((a, b) => a.production_day - b.production_day || a.container_no - b.container_no)
  const parts: string[] = []
  let first: typeof sorted[number] | null = null
  let last: typeof sorted[number] | null = null
  const flush = () => { if (first && last) parts.push(first === last ? first.series_number : `${first.series_number}-${last.series_number}`) }
  for (const c of sorted) {
    if (last && c.production_day === last.production_day && c.container_no === last.container_no + 1) { last = c; continue }
    flush()
    first = c
    last = c
  }
  flush()
  return parts.join(', ')
}
