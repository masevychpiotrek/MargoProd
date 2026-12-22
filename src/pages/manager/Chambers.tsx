import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { machineLine } from '@/lib/productionLines'
import { batchesOf, CHAMBER_COMPONENTS, one, parseChamberQuery, type ChamberContainer, type ChamberSettings } from '@/lib/chamberProduction'
import { CHAMBER_SELECT } from '@/hooks/useChamberProduction'
import type { Machine } from '@/types/database'

const fmt = (iso: string | null) => iso
  ? new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

async function findContainers(input: string): Promise<ChamberContainer[]> {
  const q = parseChamberQuery(input)
  const base = () => supabase.from('chamber_containers').select(CHAMBER_SELECT).order('created_at', { ascending: false }).order('container_no', { ascending: false })
  const read = async (query: ReturnType<typeof base>) => {
    const { data, error } = await query
    if (error) throw new Error(error.message)
    return (data ?? []) as ChamberContainer[]
  }
  if (!q) return read(base().limit(50))
  if (q.kind === 'series') {
    const bare = q.value.replace(/^[A-Z]-/i, '')
    const hits = await read(q.value === bare
      ? base().or(`series_number.eq.${bare},series_number.like.*-${bare}`)
      : base().eq('series_number', q.value.toUpperCase()))
    if (hits.length) return hits
  }
  // Seria składnika (może też wyglądać jak seria pojemnika). % i _ to w ilike znaki specjalne.
  const { data, error } = await supabase.from('chamber_container_batches').select('container_id')
    .ilike('batch_number', q.value.replace(/[\\%_]/g, '\\$&')).order('added_at', { ascending: false }).limit(200)
  if (error) throw new Error(error.message)
  const ids = [...new Set(((data ?? []) as { container_id: string }[]).map(r => r.container_id))]
  return ids.length ? read(base().in('id', ids)) : []
}

function ContainerCard({ c, query }: { c: ChamberContainer; query: string }) {
  const hit = (b: string) => !!query && b.toLowerCase() === query.trim().toLowerCase()
  return (
    <details open={!!query} className="rounded-xl border border-navy-700 p-3" aria-label={`Pojemnik ${c.series_number}`}>
      <summary className="flex cursor-pointer select-none flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-lg font-bold text-white">{c.series_number}</span>
        <span className="text-sm font-bold text-brand">{c.side}</span>
        <span className="text-xs text-navy-400">
          {one(c.machine)?.name ?? '—'} · {fmt(c.created_at)} · zm. {c.shift_type} · {one(c.operator)?.full_name ?? '—'} · {c.closed_at ? `${c.quantity} szt., zamknięty ${fmt(c.closed_at)}` : 'w trakcie napełniania'}
          {c.reprint_count > 0 && ` · kopie: ${c.reprint_count}`}
        </span>
      </summary>
      <table className="mt-3 w-full text-sm">
        <thead><tr className="border-b border-navy-700 text-left text-xs uppercase text-navy-400"><th className="py-2 pr-3">Składnik</th><th className="py-2">Serie w pojemniku</th></tr></thead>
        <tbody>{CHAMBER_COMPONENTS.map(k => (
          <tr key={k.key} className="border-b border-navy-800 align-top">
            <td className="py-1.5 pr-3 text-navy-200">{k.label}</td>
            <td className="py-1.5">{batchesOf(c, k.key).map(b => (
              <div key={b.batch_number}>
                <span className={`font-mono ${hit(b.batch_number) ? 'font-bold text-brand' : 'text-white'}`}>{b.batch_number}</span>
                {!b.from_start && <span className="text-xs text-amber-300"> · wymiana {fmt(b.added_at)}</span>}
              </div>
            ))}</td>
          </tr>
        ))}</tbody>
      </table>
    </details>
  )
}

function SettingsRow({ machine, saved, onSaved }: { machine: Machine; saved?: ChamberSettings; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(saved?.enabled ?? false)
  const [day, setDay] = useState(saved?.current_day ? String(saved.current_day) : '')
  const [prefix, setPrefix] = useState(saved?.series_prefix ?? '')
  const [pieces, setPieces] = useState(saved?.pieces_per_container ? String(saved.pieces_per_container) : '')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const digits = (v: string) => v.replace(/\D/g, '')
  const save = async () => {
    setBusy(true); setMessage('')
    const { error } = await supabase.rpc('chamber_settings_set', {
      p_machine: machine.id, p_enabled: enabled, p_prefix: prefix || null, p_day: day ? Number(day) : null, p_pieces: pieces ? Number(pieces) : null
    })
    setBusy(false)
    setMessage(error ? error.message : 'Zapisano.')
    if (!error) onSaved()
  }
  return (
    <div role="group" aria-label={machine.name} className="space-y-3 rounded-xl border border-navy-700 p-3">
      <label className="flex items-center gap-2 font-bold text-white"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> {machine.name} — produkcja komory włączona</label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="label">Dzień produkcyjny (XXX)<input className="input mt-1 font-mono" inputMode="numeric" maxLength={4} placeholder="np. 041" value={day} onChange={e => setDay(digits(e.target.value))} /></label>
        <label className="label">Sztuk w pojemniku<input className="input mt-1 font-mono" inputMode="numeric" value={pieces} onChange={e => setPieces(digits(e.target.value))} /></label>
        <label className="label">Litera automatu (opcjonalnie)<input className="input mt-1 font-mono" maxLength={1} value={prefix} onChange={e => setPrefix(e.target.value.toUpperCase())} /></label>
      </div>
      <div className="flex items-center gap-3"><button disabled={busy} onClick={() => void save()} className="btn-primary px-4 py-2">Zapisz</button>{message && <span role="status" className="text-sm text-navy-200">{message}</span>}</div>
    </div>
  )
}

// Komora IS PRO na magazyn: co było w pojemniku (po serii, kodzie QR albo serii składnika) i ustawienia automatów.
export default function ManagerChambers() {
  const { profile } = useAuthStore()
  const canEdit = profile?.role === 'manager' || profile?.role === 'admin'
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<ChamberContainer[]>([])
  const [machines, setMachines] = useState<Machine[]>([])
  const [settings, setSettings] = useState<ChamberSettings[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const search = async (text: string) => {
    setBusy(true); setError('')
    try { setRows(await findContainers(text)); setQuery(text) }
    catch (e) { setRows([]); setError(e instanceof Error ? e.message : 'Nie udało się pobrać pojemników.') }
    finally { setBusy(false) }
  }
  const loadSettings = async () => {
    const [m, s] = await Promise.all([supabase.from('machines').select('*').order('name'), supabase.from('chamber_machine_settings').select('*')])
    if (m.error || s.error) return
    setMachines(((m.data ?? []) as Machine[]).filter(x => machineLine(x) === 'is_pro'))
    setSettings((s.data ?? []) as ChamberSettings[])
  }
  useEffect(() => { void search(''); void loadSettings() }, [])

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-white">Komora na magazyn</h1>
        <p className="text-sm text-navy-400">Półprodukt Komora IS PRO: pojemniki LEWA i PRAWA oraz serie składników, które w nich były.</p>
      </div>
      <form className="card flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void search(input) }}>
        <input aria-label="Szukaj pojemnika" className="input min-w-0 flex-1 font-mono" value={input} onChange={e => setInput(e.target.value)} placeholder="Seria pojemnika (04101), kod QR albo seria składnika" />
        <button disabled={busy} className="btn-primary flex items-center gap-2 px-4"><Search className="h-4 w-4" /> Szukaj</button>
        {query && <button type="button" onClick={() => { setInput(''); void search('') }} className="btn-secondary px-4">Pokaż ostatnie</button>}
      </form>
      {error && <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      <section className="card space-y-2" aria-label="Wyniki">
        <h2 className="text-base font-bold text-white">{query ? `Znalezione pojemniki: ${rows.length}` : 'Ostatnie pojemniki'}</h2>
        {!busy && !error && rows.length === 0 && <p className="text-sm text-navy-400">{query ? 'Nie znaleziono pojemnika ani składnika o tym numerze.' : 'Nie ma jeszcze żadnych pojemników.'}</p>}
        {rows.map(c => <ContainerCard key={`${c.id}-${query}`} c={c} query={query} />)}
      </section>
      {canEdit && settings && <section className="card space-y-3" aria-label="Ustawienia">
        <h2 className="text-base font-bold text-white">Ustawienia automatów</h2>
        <p className="text-xs text-navy-400">Licznik komór jest osobny od licznika IS PRO. Litera jest potrzebna, gdy komory powstają na dwóch automatach.</p>
        {machines.map(m => <SettingsRow key={m.id} machine={m} saved={settings.find(s => s.machine_id === m.id)} onSaved={() => void loadSettings()} />)}
      </section>}
    </div>
  )
}
