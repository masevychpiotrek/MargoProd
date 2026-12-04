import { useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { cn } from '@/lib/utils'
import { DEFAULT_PRESETS, REJECT_STATIONS_CODE, type IssuePreset, type StationMode } from '@/lib/issuePresets'
import type { ReportIssueType } from '@/lib/issueReports'
import type { Machine } from '@/types/database'

// Edycja listy przyczyn, z której operator wybiera w raporcie godzinowym.
// Lista domyślna (bez automatu) + własne listy automatów (migracja 093).

const DEFAULT_KEY = '__default__'

interface Draft {
  id: string | null
  code: string
  label: string
  icon: string
  options: string
  station_hints: string
  station_mode: StationMode
  needs_note: boolean
  is_active: boolean
  sort_order: number
}

function toDraft(p: IssuePreset): Draft {
  return {
    id: p.id, code: p.code, label: p.label, icon: p.icon ?? '',
    options: p.options.join(', '), station_hints: p.station_hints.join(', '),
    station_mode: p.station_mode, needs_note: p.needs_note, is_active: p.is_active, sort_order: p.sort_order
  }
}

function slug(label: string) {
  return label.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'pozycja'
}

const parseOptions = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean)
const parseStations = (s: string) => s.split(/[,\s]+/).map(x => parseInt(x)).filter(n => Number.isFinite(n) && n > 0 && n < 1000)

export default function IssuePresetsPage() {
  const { profile } = useAuthStore()
  const [machines, setMachines] = useState<Machine[]>([])
  const [machineKey, setMachineKey] = useState(DEFAULT_KEY)
  const [type, setType] = useState<ReportIssueType>('downtime')
  const [rows, setRows] = useState<IssuePreset[]>([])
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [usage, setUsage] = useState<Record<string, number>>({})
  const [otherNotes, setOtherNotes] = useState<string[]>([])

  const machineId = machineKey === DEFAULT_KEY ? null : machineKey

  useEffect(() => {
    supabase.from('machines').select('*').eq('is_active', true).order('code')
      .then(({ data }) => setMachines((data ?? []) as Machine[]))
  }, [])

  const load = async () => {
    setLoading(true); setError(null)
    const { data, error: err } = await supabase.from('issue_presets').select('*').order('sort_order')
    if (err) {
      setError('Nie udało się wczytać listy. Czy migracja 093_issue_presets.sql jest wgrana?')
      setRows([])
    } else {
      setRows((data ?? []) as IssuePreset[])
    }
    setLoading(false)
  }
  useEffect(() => { void load() }, [])

  const ownRows = useMemo(
    () => rows.filter(r => r.machine_id === machineId && r.report_type === type).sort((a, b) => a.sort_order - b.sort_order),
    [rows, machineId, type]
  )
  const usesDefault = machineId !== null && ownRows.length === 0

  useEffect(() => { setDrafts(ownRows.map(toDraft)) }, [ownRows])

  // Ile razy operatorzy wybrali każdą pozycję w ostatnich 30 dniach + ostatnie opisy „Inne”.
  useEffect(() => {
    const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
    const cat = type === 'downtime' ? 'downtime_category' : 'reject_category'
    const reason = type === 'downtime' ? 'downtime_reason' : 'reject_reason'
    const by = type === 'downtime' ? 'downtime_validated_by' : 'reject_validated_by'
    let q = supabase.from('hourly_reports').select(`${cat}, ${reason}, report_date`).eq(by, 'preset').is('deleted_at', null).gte('report_date', since)
    if (machineId) q = q.eq('machine_id', machineId)
    q.then(({ data }) => {
      const counts: Record<string, number> = {}
      const notes: string[] = []
      for (const r of (data ?? []) as Record<string, string | null>[]) {
        const c = r[cat] ?? '(tylko stacja)'
        counts[c] = (counts[c] ?? 0) + 1
        if (c === 'inne' && r[reason]) notes.push(r[reason]!)
      }
      setUsage(counts)
      setOtherNotes(notes.slice(-15).reverse())
    })
  }, [machineId, type])

  const updateDraft = (i: number, patch: Partial<Draft>) => setDrafts(d => d.map((x, j) => j === i ? { ...x, ...patch } : x))

  const payloadOf = (d: Draft, order: number) => ({
    machine_id: machineId, report_type: type, code: d.code, label: d.label.trim(), icon: d.icon.trim() || null,
    options: parseOptions(d.options), station_hints: parseStations(d.station_hints),
    station_mode: d.station_mode, needs_note: d.needs_note, is_active: d.is_active, sort_order: order,
    updated_at: new Date().toISOString(), updated_by: profile?.id ?? null
  })

  const saveAll = async () => {
    if (drafts.some(d => !d.label.trim())) { setError('Każda pozycja musi mieć nazwę.'); return }
    setBusy(true); setError(null)
    for (const [i, d] of drafts.entries()) {
      const payload = payloadOf(d, (i + 1) * 10)
      const { error: err } = d.id
        ? await supabase.from('issue_presets').update(payload).eq('id', d.id)
        : await supabase.from('issue_presets').insert(payload)
      if (err) { setError(`Nie zapisano „${d.label}”: ${err.message}`); break }
    }
    setBusy(false)
    await load()
  }

  const copyDefault = async () => {
    if (!machineId) return
    setBusy(true); setError(null)
    const base = rows.filter(r => r.machine_id === null && r.report_type === type)
    const source = base.length ? base : DEFAULT_PRESETS.filter(p => p.report_type === type)
    const { error: err } = await supabase.from('issue_presets').insert(source.map(p => ({
      machine_id: machineId, report_type: type, code: p.code, label: p.label, icon: p.icon, options: p.options,
      station_hints: p.station_hints, station_mode: p.station_mode, needs_note: p.needs_note,
      is_active: p.is_active, sort_order: p.sort_order, updated_by: profile?.id ?? null
    })))
    if (err) setError(err.message)
    setBusy(false)
    await load()
  }

  const addRow = () => {
    const used = new Set(drafts.map(d => d.code))
    let code = 'nowa_pozycja'
    for (let n = 2; used.has(code); n++) code = `nowa_pozycja_${n}`
    setDrafts(d => [...d, { id: null, code, label: '', icon: '', options: '', station_hints: '', station_mode: type === 'reject' ? 'none' : 'required', needs_note: false, is_active: true, sort_order: 999 }])
  }

  const move = (i: number, dir: -1 | 1) => setDrafts(d => {
    const j = i + dir
    if (j < 0 || j >= d.length) return d
    const next = [...d];[next[i], next[j]] = [next[j], next[i]]
    return next
  })

  const dirty = JSON.stringify(drafts) !== JSON.stringify(ownRows.map(toDraft))
  const machineName = machineId ? machines.find(m => m.id === machineId)?.name : 'Lista domyślna'

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-white">Przyczyny – lista wyboru</h1>
        <p className="text-navy-400 mt-1 text-sm">
          Z tej listy operator wybiera przyczynę w raporcie godzinowym. Kolejność = kolejność przycisków. Stacje = podpowiadane stacje.
          Ukryj pozycję zamiast ją usuwać – stare raporty zachowają kod.
        </p>
      </div>

      <div className="card flex flex-wrap gap-3 items-center">
        <select value={machineKey} onChange={e => setMachineKey(e.target.value)} className="input w-auto text-sm font-bold">
          <option value={DEFAULT_KEY}>Lista domyślna (nowe automaty)</option>
          {machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <div className="flex rounded-lg border border-navy-600 overflow-hidden">
          {(['downtime', 'reject'] as const).map(t => (
            <button key={t} onClick={() => setType(t)}
              className={cn('px-4 py-2 text-sm font-semibold', type === t ? 'bg-brand text-navy-900' : 'text-navy-300 hover:bg-navy-700')}>
              {t === 'downtime' ? 'Komentarz do wyniku' : 'Komentarz do odrzutu'}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</div>}

      {loading ? <div className="text-navy-400">Wczytywanie…</div> : usesDefault ? (
        <div className="card space-y-3">
          <div className="text-white">{machineName} używa listy domyślnej.</div>
          <button disabled={busy} onClick={copyDefault} className="btn-primary">Utwórz własną listę dla {machineName} (kopia domyślnej)</button>
        </div>
      ) : (
        <div className="card space-y-3">
          {drafts.map((d, i) => {
            const special = d.code === REJECT_STATIONS_CODE
            return (
              <div key={d.id ?? d.code} className={cn('rounded-xl border p-3 space-y-2', d.is_active ? 'border-navy-600 bg-navy-900' : 'border-navy-700 bg-navy-900/40 opacity-60')}>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-col">
                    <button onClick={() => move(i, -1)} className="text-navy-400 hover:text-white text-xs leading-none px-1">▲</button>
                    <button onClick={() => move(i, 1)} className="text-navy-400 hover:text-white text-xs leading-none px-1">▼</button>
                  </div>
                  <input value={d.icon} onChange={e => updateDraft(i, { icon: e.target.value })} className="input w-14 text-center text-lg py-1.5" placeholder="🔧" />
                  <input value={d.label} onChange={e => updateDraft(i, { label: e.target.value, code: d.id ? d.code : slug(e.target.value) })}
                    className="input flex-1 min-w-[180px] text-sm font-semibold py-1.5" placeholder="Nazwa przycisku" />
                  <span className="text-xs text-navy-500 font-mono">{d.code}</span>
                  <span className="text-xs text-navy-300 whitespace-nowrap">30 dni: <b className="text-white">{usage[d.code] ?? 0}</b></span>
                  <label className="flex items-center gap-1 text-xs text-navy-300">
                    <input type="checkbox" checked={d.is_active} onChange={e => updateDraft(i, { is_active: e.target.checked })} /> widoczna
                  </label>
                </div>
                {special ? (
                  <div>
                    <div className="text-xs text-navy-400 mb-1">Stacje kontrolne w kroku „Która kontrola odrzuca?” (po przecinku, w kolejności)</div>
                    <input value={d.station_hints} onChange={e => updateDraft(i, { station_hints: e.target.value })} className="input text-sm font-mono py-1.5" />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <div>
                      <div className="text-xs text-navy-400 mb-1">Doprecyzowanie (po przecinku)</div>
                      <input value={d.options} onChange={e => updateDraft(i, { options: e.target.value })} className="input text-sm py-1.5" />
                    </div>
                    <div className="flex gap-2">
                      {(
                        <div className="flex-1">
                          <div className="text-xs text-navy-400 mb-1">{type === 'downtime' ? 'Stacje obszaru' : 'Dla kontroli (stacje, puste = zawsze)'}</div>
                          <input value={d.station_hints} onChange={e => updateDraft(i, { station_hints: e.target.value })} className="input text-sm font-mono py-1.5" />
                        </div>
                      )}
                      {type === 'downtime' && (
                        <div>
                          <div className="text-xs text-navy-400 mb-1">Stacja</div>
                          <select value={d.station_mode} onChange={e => updateDraft(i, { station_mode: e.target.value as StationMode })} className="input text-sm py-1.5">
                            <option value="required">wymagana</option>
                            <option value="optional">opcjonalna</option>
                            <option value="none">bez stacji</option>
                          </select>
                        </div>
                      )}
                      <label className="flex items-end gap-1 pb-2 text-xs text-navy-300 whitespace-nowrap">
                        <input type="checkbox" checked={d.needs_note} onChange={e => updateDraft(i, { needs_note: e.target.checked })} /> wymagany opis
                      </label>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          <div className="flex flex-wrap gap-2">
            <button onClick={addRow} className="btn-secondary text-sm">+ Dodaj pozycję</button>
            <button disabled={busy || !dirty} onClick={saveAll} className="btn-primary text-sm disabled:opacity-40">
              {busy ? 'Zapisywanie…' : 'Zapisz zmiany'}
            </button>
            {machineId === null && <span className="text-xs text-navy-500 self-center">Lista domyślna działa dla automatów bez własnej listy.</span>}
          </div>
        </div>
      )}

      {otherNotes.length > 0 && (
        <div className="card">
          <div className="card-title mb-2">Ostatnie wpisy „Inne” – kandydaci na nowe przyciski</div>
          <ul className="space-y-1 text-sm text-navy-200">
            {otherNotes.map((n, i) => <li key={i}>• {n}</li>)}
          </ul>
        </div>
      )}
    </div>
  )
}
