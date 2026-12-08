import { useState } from 'react'
import { Search, PackageSearch } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import {
  parseTraceQuery, batchesInUse, usesBatch, formatSeriesRanges, bareSeries,
  type TraceComponent, type TraceContainer, type TraceHistory, type UsedBatch
} from '@/lib/traceability'

const one = <T,>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : v ?? undefined)
const fmt = (iso: string | null | undefined) => iso
  ? new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

type Job = {
  id: string; order_number: string; assortment_name: string; label_count: number; multiplier: number; calculated_qty: number
  status: string; started_at: string; confirmed_at: string | null; shift_type: string | null
  machine?: { name: string; code?: string } | { name: string; code?: string }[] | null
  operator?: { full_name: string } | { full_name: string }[] | null
}
type Container = TraceContainer & {
  label_no: number; reprint_count?: number
  operator?: { full_name: string } | { full_name: string }[] | null
  shift?: { shift_type: string } | { shift_type: string }[] | null
}
interface Bundle { job: Job; containers: Container[]; components: TraceComponent[]; history: TraceHistory[] }
type Result =
  | { kind: 'series'; query: string; hits: { bundle: Bundle; container: Container }[] }
  | { kind: 'order'; query: string; bundle: Bundle | null }
  | { kind: 'batch'; query: string; hits: { bundle: Bundle; containers: Container[] }[] }

/** Wartość w filtrze .or() PostgREST w cudzysłowie - przecinki/nawiasy w serii półfabrykatu nie psują zapytania. */
const pgrstQuote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

const JOB_SELECT = '*, machine:machines(name, code), operator:profiles!operator_id(full_name)'

async function loadBundle(job: Job): Promise<Bundle> {
  const [c, k, h] = await Promise.all([
    supabase.from('production_job_containers').select('*, operator:profiles(full_name), shift:shifts(shift_type)').eq('job_id', job.id).order('label_no'),
    supabase.from('production_job_components').select('id, component_label, is_dren, batch_number, sort_order').eq('job_id', job.id).order('sort_order'),
    supabase.from('production_job_component_history').select('component_id, previous_batch_number, new_batch_number, changed_at, changed_by_profile:profiles!changed_by(full_name)')
      .eq('job_id', job.id).order('changed_at')
  ])
  if (c.error || k.error || h.error) throw new Error((c.error ?? k.error ?? h.error)!.message)
  const history = ((h.data ?? []) as (TraceHistory & { changed_by_profile?: { full_name: string } | { full_name: string }[] | null })[])
    .map(x => ({ ...x, changed_by_name: one(x.changed_by_profile)?.full_name }))
  return { job, containers: (c.data ?? []) as Container[], components: (k.data ?? []) as TraceComponent[], history }
}

/** Koniec napełniania pojemnika = start następnego pojemnika zlecenia albo zatwierdzenie zlecenia. */
function untilOf(bundle: Bundle, c: Container): string | null {
  const next = bundle.containers.filter(x => Date.parse(x.created_at) > Date.parse(c.created_at))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0]
  return next?.created_at ?? bundle.job.confirmed_at
}
const usedIn = (bundle: Bundle, c: Container) => batchesInUse(c, untilOf(bundle, c), bundle.components, bundle.history)

async function search(input: string): Promise<Result | null> {
  const q = parseTraceQuery(input)
  if (q.kind === 'empty') return null
  if (q.kind === 'series') {
    const bare = bareSeries(q.value)
    const { data, error } = await supabase.from('production_job_containers').select('job_id, id')
      .or(`series_number.eq.${bare},series_number.like.*-${bare}`)
    if (error) throw new Error(error.message)
    const hits: { bundle: Bundle; container: Container }[] = []
    for (const row of (data ?? []) as { job_id: string; id: string }[]) {
      const { data: job } = await supabase.from('production_jobs').select(JOB_SELECT).eq('id', row.job_id).maybeSingle()
      if (!job) continue
      const bundle = await loadBundle(job as Job)
      const container = bundle.containers.find(c => c.id === row.id)
      if (container) hits.push({ bundle, container })
    }
    return { kind: 'series', query: q.value, hits }
  }
  if (q.kind === 'order') {
    const { data: job, error } = await supabase.from('production_jobs').select(JOB_SELECT).eq('order_number', q.value).maybeSingle()
    if (error) throw new Error(error.message)
    return { kind: 'order', query: q.value, bundle: job ? await loadBundle(job as Job) : null }
  }
  // Seria półfabrykatu: zlecenia, w których była wpisana (także przed/po wymianie), potem pojemniki, do których weszła.
  const [k, h] = await Promise.all([
    supabase.from('production_job_components').select('job_id').ilike('batch_number', q.value),
    supabase.from('production_job_component_history').select('job_id').or(`new_batch_number.ilike.${pgrstQuote(q.value)},previous_batch_number.ilike.${pgrstQuote(q.value)}`)
  ])
  if (k.error || h.error) throw new Error((k.error ?? h.error)!.message)
  const jobIds = [...new Set([...(k.data ?? []), ...(h.data ?? [])].map(r => (r as { job_id: string }).job_id))]
  const hits: { bundle: Bundle; containers: Container[] }[] = []
  if (jobIds.length > 0) {
    const { data: jobs, error } = await supabase.from('production_jobs').select(JOB_SELECT).in('id', jobIds).order('started_at')
    if (error) throw new Error(error.message)
    for (const job of (jobs ?? []) as Job[]) {
      const bundle = await loadBundle(job)
      hits.push({ bundle, containers: bundle.containers.filter(c => usesBatch(usedIn(bundle, c), q.value)) })
    }
  }
  return { kind: 'batch', query: q.value, hits }
}

function JobHeader({ job, extra }: { job: Job; extra?: React.ReactNode }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
      <div><div className="text-navy-500 text-xs">Zlecenie</div><div className="font-mono text-white font-bold">{job.order_number}</div></div>
      <div><div className="text-navy-500 text-xs">Asortyment</div><div className="text-white">{job.assortment_name}</div></div>
      <div><div className="text-navy-500 text-xs">Automat</div><div className="text-white">{one(job.machine)?.name ?? '—'}</div></div>
      <div><div className="text-navy-500 text-xs">Status</div><div className="text-white">{job.status === 'confirmed' ? `Zatwierdzone ${fmt(job.confirmed_at)}` : 'W trakcie'}</div></div>
      {extra}
    </div>
  )
}

function BatchTable({ used, highlight }: { used: UsedBatch[]; highlight?: string }) {
  const hl = (b: string | null) => !!highlight && b?.trim().toLowerCase() === highlight.trim().toLowerCase()
  return (
    <table className="w-full text-sm">
      <thead><tr className="border-b border-navy-700 text-left text-xs uppercase tracking-wider text-navy-400">
        <th className="py-2 pr-3">Półfabrykat</th><th className="py-2 pr-3">Seria</th><th className="py-2">Wymiany w trakcie pojemnika</th>
      </tr></thead>
      <tbody>
        {used.map(u => (
          <tr key={`${u.component_label}-${u.is_dren}`} className="border-b border-navy-800 align-top">
            <td className="py-1.5 pr-3 text-navy-200">{u.component_label}</td>
            <td className={`py-1.5 pr-3 font-mono ${hl(u.batch) ? 'text-brand font-bold' : 'text-white'}`}>{u.batch || '—'}</td>
            <td className="py-1.5 text-xs text-navy-300">
              {u.changes.length === 0 ? '—' : u.changes.map((c, i) => (
                <div key={i}>{fmt(c.at)}: <span className="font-mono">{c.from ?? '—'}</span> → <span className={`font-mono ${hl(c.to) ? 'text-brand font-bold' : 'text-white'}`}>{c.to}</span>{c.by ? ` · ${c.by}` : ''}</div>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function ContainerCard({ bundle, container, highlight, open = true }: { bundle: Bundle; container: Container; highlight?: string; open?: boolean }) {
  const used = usedIn(bundle, container)
  return (
    <details open={open} className="rounded-xl border border-navy-700 p-3" aria-label={`Pojemnik ${container.series_number}`}>
      <summary className="cursor-pointer select-none flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-lg font-bold text-white">{container.series_number}</span>
        <span className="text-xs text-navy-400">
          etyk. {container.label_no} / {bundle.job.label_count} · {fmt(container.created_at)} · zm. {one(container.shift)?.shift_type ?? '—'} · {one(container.operator)?.full_name ?? '—'}
          {(container.reprint_count ?? 0) > 0 && <> · kopie: {container.reprint_count}</>}
        </span>
      </summary>
      <div className="mt-3"><BatchTable used={used} highlight={highlight} /></div>
    </details>
  )
}

// Odtworzenie produkcji: wpisz/zeskanuj serię wyrobu, kod QR etykiety, numer zlecenia albo serię półfabrykatu.
export default function Traceability() {
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result | null>(null)

  const run = async () => {
    setError('')
    setBusy(true)
    try { setResult(await search(input)) } catch (e) { setError(e instanceof Error ? e.message : 'Nie udało się wyszukać.'); setResult(null) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-5 max-w-5xl">
      <div>
        <h1 className="text-2xl font-bold text-white flex items-center gap-2"><PackageSearch className="w-6 h-6" /> Odtworzenie produkcji</h1>
        <p className="text-navy-400 mt-1 text-sm">
          Wpisz lub zeskanuj: <b>serię wyrobu</b> (np. 41205 — z czego powstał pojemnik), <b>kod QR z etykiety</b>,
          <b> numer zlecenia</b> (wszystkie pojemniki i zakresy serii) albo <b>serię półfabrykatu</b> (do których wyrobów weszła).
        </p>
      </div>
      <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void run() }}>
        <input aria-label="Szukaj w produkcji" autoFocus value={input} onChange={e => setInput(e.target.value)}
          placeholder="np. 41205, Z/45/11/26, seria półfabrykatu albo zeskanuj kod QR" className="input flex-1 font-mono" />
        <button disabled={busy || !input.trim()} className="btn-primary flex items-center gap-2 px-5 disabled:opacity-40"><Search className="w-4 h-4" />{busy ? 'Szukam...' : 'Szukaj'}</button>
      </form>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}

      {result?.kind === 'series' && (
        result.hits.length === 0
          ? <p className="text-navy-400">Nie znaleziono wyrobu z serią <b className="font-mono">{result.query}</b>.</p>
          : result.hits.map(({ bundle, container }) => (
            <div key={container.id} className="card space-y-4" aria-label="Wynik wyszukiwania">
              <div className="text-xs uppercase tracking-wider text-navy-400">Wyrób (pojemnik) — z czego powstał</div>
              <JobHeader job={bundle.job} />
              <ContainerCard bundle={bundle} container={container} />
            </div>
          ))
      )}

      {result?.kind === 'order' && (
        !result.bundle
          ? <p className="text-navy-400">Nie znaleziono zlecenia <b className="font-mono">{result.query}</b>.</p>
          : (
            <div className="card space-y-4" aria-label="Wynik wyszukiwania">
              <JobHeader job={result.bundle.job} extra={
                <div className="col-span-2 sm:col-span-4"><div className="text-navy-500 text-xs">Serie wyrobu ({result.bundle.containers.length} / {result.bundle.job.label_count} etykiet)</div>
                  <div className="font-mono text-white font-bold break-words">{formatSeriesRanges(result.bundle.containers) || 'brak nadanych pojemników'}</div></div>
              } />
              {result.bundle.containers.length === 0
                ? <BatchTable used={result.bundle.components.map(c => ({ component_label: c.component_label, is_dren: c.is_dren, sort_order: c.sort_order, batch: c.batch_number,
                    changes: result.bundle!.history.filter(h => h.component_id === c.id).map(h => ({ from: h.previous_batch_number, to: h.new_batch_number, at: h.changed_at, by: h.changed_by_name })) }))} />
                : <div className="space-y-2">{result.bundle.containers.map(c => <ContainerCard key={c.id} bundle={result.bundle!} container={c} open={false} />)}</div>}
            </div>
          )
      )}

      {result?.kind === 'batch' && (
        result.hits.length === 0
          ? <p className="text-navy-400">Seria półfabrykatu <b className="font-mono">{result.query}</b> nie występuje w żadnym zleceniu.</p>
          : (
            <div className="space-y-3" aria-label="Wynik wyszukiwania">
              <p className="text-sm text-navy-300">Seria półfabrykatu <b className="font-mono text-brand">{result.query}</b> weszła do {result.hits.length} zleceń:</p>
              {result.hits.map(({ bundle, containers }) => (
                <div key={bundle.job.id} className="card space-y-3">
                  <JobHeader job={bundle.job} extra={
                    <div className="col-span-2 sm:col-span-4"><div className="text-navy-500 text-xs">Wyroby (pojemniki) z tą serią — {containers.length}</div>
                      <div className="font-mono text-white font-bold break-words">{bundle.containers.length === 0 ? 'zlecenie bez etykiet pojemników — cała ilość zlecenia' : formatSeriesRanges(containers) || 'żaden pojemnik'}</div></div>
                  } />
                  {containers.length > 0 && <div className="space-y-2">{containers.map(c => <ContainerCard key={c.id} bundle={bundle} container={c} highlight={result.query} open={false} />)}</div>}
                </div>
              ))}
            </div>
          )
      )}
    </div>
  )
}
