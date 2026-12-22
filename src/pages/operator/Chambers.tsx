import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { cn } from '@/lib/utils'
import { isPlausibleBatchNumber } from '@/lib/productionJobs'
import { LABEL_ROTATIONS, loadLabelRotation, printLabelHtml, saveLabelRotation, type LabelRotation } from '@/lib/labelPrint'
import {
  batchesOf, buildChamberLabelsHtml, CHAMBER_COMPONENTS, CHAMBER_SIDES, one,
  type ChamberContainer, type ChamberRun, type ChamberSide, type ChamberStatus
} from '@/lib/chamberProduction'
import { fetchCurrentRun, fetchOpenAndRecent } from '@/hooks/useChamberProduction'

type Edit = { key: string; mode: 'first' | 'exchange' | 'correction'; value: string }
const time = (iso: string) => new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

// Komora IS PRO na magazyn: bez zlecenia, dwa pojemniki napełniane jednocześnie (LEWA i PRAWA).
export default function OperatorChambers() {
  const navigate = useNavigate()
  const { profile } = useAuthStore()
  const [run, setRun] = useState<ChamberRun | null>(null)
  const [machine, setMachine] = useState<{ name: string; code: string } | null>(null)
  const [status, setStatus] = useState<ChamberStatus | null>(null)
  const [mounted, setMounted] = useState<Record<string, string>>({})
  const [containers, setContainers] = useState<ChamberContainer[]>([])
  const [quantities, setQuantities] = useState<Partial<Record<ChamberSide, string>>>({})
  const [edit, setEdit] = useState<Edit | null>(null)
  const [justPrinted, setJustPrinted] = useState<ChamberContainer[]>([])
  const [rotation, setRotation] = useState<LabelRotation>(loadLabelRotation)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const refresh = async (): Promise<ChamberContainer[]> => {
    if (!profile) return []
    const current = await fetchCurrentRun({ operatorId: profile.id })
    setRun(current)
    if (!current) return []
    const id = current.machine_id
    const [m, st, comps, list] = await Promise.all([
      supabase.from('machines').select('name, code').eq('id', id).maybeSingle(),
      supabase.rpc('chamber_status', { p_machine: id }),
      supabase.from('chamber_machine_components').select('component_key, batch_number').eq('machine_id', id),
      fetchOpenAndRecent(id)
    ])
    const failed = m.error ?? st.error ?? comps.error
    if (failed) throw new Error(failed.message)
    setMachine(m.data as { name: string; code: string } | null)
    setStatus((one(st.data) as ChamberStatus | undefined) ?? null)
    setMounted(Object.fromEntries(((comps.data ?? []) as { component_key: string; batch_number: string }[]).map(c => [c.component_key, c.batch_number])))
    setContainers(list)
    return list
  }

  useEffect(() => {
    let alive = true
    const load = () => refresh().catch(e => { if (alive) setError(e instanceof Error ? e.message : 'Nie udało się pobrać danych.') })
    void load().finally(() => { if (alive) setLoading(false) })
    const timer = window.setInterval(() => { void load() }, 30_000)
    return () => { alive = false; window.clearInterval(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id])

  const act = async (action: () => Promise<void>) => {
    setError(''); setInfo(''); setBusy(true)
    try { await action() } catch (e) {
      setError(e instanceof Error ? e.message : 'Operacja nie powiodła się.')
      await refresh().catch(() => undefined)
    } finally { setBusy(false) }
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error: rpcError } = await supabase.rpc(name, args)
    if (rpcError) throw new Error(rpcError.message)
    return data
  }

  if (loading) return <div className="card text-navy-300">Ładowanie...</div>
  if (!run || !machine) return (
    <div className="card mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-bold text-white">Komora IS PRO — na magazyn</h1>
      {error ? <p role="alert" className="text-sm text-red-300">{error}</p>
        : <p className="text-navy-300">Nie masz rozpoczętej pracy przy komorach. W „Moja zmiana” wybierz automat i produkt Komora IS PRO.</p>}
      <Link to="/operator/shift" className="btn-primary inline-block px-4 py-3">Przejdź do „Moja zmiana”</Link>
    </div>
  )

  const machineId = run.machine_id
  const open = (side: ChamberSide) => containers.find(c => c.side === side && !c.closed_at)
  const openSides = CHAMBER_SIDES.filter(open)
  const freeSides = CHAMBER_SIDES.filter(s => !open(s))
  const missing = CHAMBER_COMPONENTS.filter(c => !mounted[c.key])
  const quantityOf = (side: ChamberSide) => quantities[side] ?? (status?.pieces_per_container ? String(status.pieces_per_container) : '')

  const print = (list: ChamberContainer[], copy: boolean) => printLabelHtml(buildChamberLabelsHtml(list, {
    machineName: machine.name, machineCode: machine.code, pieces: status?.pieces_per_container ?? null, copy,
    operatorName: one(list[0].operator)?.full_name ?? profile?.full_name ?? ''
  }, rotation))

  const startAndPrint = async (sides: ChamberSide[]) => {
    const created = await rpc('chamber_containers_start', { p_machine: machineId, p_sides: sides }) as ChamberContainer[]
    const ids = created.map(c => c.id)
    const fresh = (await refresh()).filter(c => ids.includes(c.id)).sort((a, b) => a.side.localeCompare(b.side))
    if (!fresh.length) throw new Error('Serie nadano, ale nie udało się ich odczytać. Odśwież ekran i wydrukuj etykiety z listy.')
    setJustPrinted(fresh)
    setInfo(`Nowe pojemniki: ${fresh.map(c => `${c.side} ${c.series_number}`).join(', ')}.`)
    await print(fresh, false)
  }
  const closeSides = async (sides: ChamberSide[]) => {
    const items = sides.map(side => ({ side, container: open(side)!, quantity: Number(quantityOf(side)) }))
    const wrong = items.find(i => !Number.isInteger(i.quantity) || i.quantity < 1)
    if (wrong) throw new Error(`Podaj liczbę sztuk w pojemniku ${wrong.side}.`)
    for (const i of items) await rpc('chamber_container_close', { p_container: i.container.id, p_quantity: i.quantity })
    setQuantities({})
    setJustPrinted([])
    await refresh()
  }

  const saveBatch = () => act(async () => {
    if (!edit) return
    const value = edit.value.trim()
    if (!isPlausibleBatchNumber(value)) throw new Error('To nie jest poprawny numer serii.')
    const touched = Number(await rpc('chamber_component_set', { p_machine: machineId, p_key: edit.key, p_batch: value, p_correction: edit.mode === 'correction' }))
    const label = CHAMBER_COMPONENTS.find(c => c.key === edit.key)?.label
    setInfo(touched > 0
      ? `${label}: ${value} — ${edit.mode === 'correction' ? 'poprawiono w otwartych pojemnikach' : 'dopisano do otwartych pojemników'} (${openSides.join(' i ')}).`
      : `${label}: zapisano ${value}.`)
    setEdit(null)
    await refresh()
  })

  const reprint = (c: ChamberContainer) => {
    if (!window.confirm(`Wydrukować ponownie etykietę ${c.side} ${c.series_number}? Wydruk będzie oznaczony „KOPIA”.`)) return
    void act(async () => { await rpc('chamber_container_reprinted', { p_container: c.id }); await print([c], true); await refresh() })
  }
  const finish = () => {
    const note = openSides.length ? ` Otwarte pojemniki (${openSides.join(' i ')}) zostaną na automacie dla następnego operatora.` : ''
    if (!window.confirm(`Zakończyć pracę przy komorach?${note}`)) return
    void act(async () => { await rpc('chamber_run_end', { p_run: run.id }); navigate('/operator/shift') })
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white">Komora IS PRO — na magazyn</h1>
          <p className="text-sm text-navy-400">{machine.name} · zmiana {run.shift_type} · bez zlecenia</p>
        </div>
        <button onClick={finish} disabled={busy} className="btn-danger px-4 py-2">Zakończ pracę</button>
      </div>

      {error && <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {info && <p role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">{info}</p>}

      <section className="card space-y-3" aria-label="Pojemniki">
        <h2 className="text-base font-bold text-white">Pojemniki</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {CHAMBER_SIDES.map(side => {
            const c = open(side)
            return (
              <div key={side} role="group" aria-label={`Pojemnik ${side}`} className={cn('rounded-xl border-2 p-4 space-y-3', c ? 'border-brand/50 bg-brand/5' : 'border-dashed border-navy-600')}>
                <div className="text-sm font-bold tracking-wide text-navy-300">{side}</div>
                {c ? <>
                  <div>
                    <div className="font-mono text-3xl font-bold text-white">{c.series_number}</div>
                    <div className="text-xs text-navy-400">od {time(c.created_at)}</div>
                  </div>
                  <label className="label block">Sztuk w pojemniku
                    <input className="input mt-1 font-mono" inputMode="numeric" value={quantityOf(side)}
                      onChange={e => setQuantities(q => ({ ...q, [side]: e.target.value.replace(/\D/g, '') }))} />
                  </label>
                  <button disabled={busy} onClick={() => void act(async () => { await closeSides([side]); setInfo(`Pojemnik ${side} ${c.series_number} zamknięty.`) })}
                    className="btn-secondary w-full py-2">Zamknij {side}</button>
                </> : <div className="py-6 text-center text-navy-400">Brak otwartego pojemnika</div>}
              </div>
            )
          })}
        </div>
        {missing.length > 0
          ? <p className="text-sm text-amber-300">Przed nowym pojemnikiem wpisz serie: {missing.map(c => c.label).join(', ')}.</p>
          : freeSides.length > 0
            ? <button disabled={busy} onClick={() => void act(() => startAndPrint(freeSides))} className="btn-primary flex w-full items-center justify-center gap-2 py-4">
                <Printer className="h-4 w-4" />
                {freeSides.length === 2 ? 'Nowa para' : `Nowy pojemnik ${freeSides[0]}`} — {freeSides.map((_, i) => status?.next_series[i]).join(' i ')} i drukuj
              </button>
            : <button disabled={busy} onClick={() => void act(async () => { await closeSides(CHAMBER_SIDES); await startAndPrint(CHAMBER_SIDES) })}
                className="btn-primary flex w-full items-center justify-center gap-2 py-4">
                <Printer className="h-4 w-4" /> Zamknij oba i zacznij nową parę — {status?.next_series.join(' i ')}
              </button>}
        {justPrinted.length > 0 && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
            <p className="text-sm text-amber-200">Czy wydrukowały się etykiety <b className="font-mono">{justPrinted.map(c => `${c.side} ${c.series_number}`).join(' i ')}</b>?</p>
            <div className="flex gap-2">
              <button onClick={() => setJustPrinted([])} disabled={busy} className="btn-primary flex-1 py-2">Tak</button>
              <button disabled={busy} className="btn-secondary flex-1 py-2" onClick={() => void act(async () => {
                for (const c of justPrinted) await rpc('chamber_container_reprinted', { p_container: c.id })
                await print(justPrinted, false)
              })}>Nie — drukuj jeszcze raz</button>
            </div>
          </div>
        )}
      </section>

      <section className="card space-y-2" aria-label="Składniki">
        <h2 className="text-base font-bold text-white">Składniki na automacie</h2>
        <p className="text-xs text-navy-400">Po wymianie nowa seria dopisuje się do otwartych pojemników. „Popraw” zastępuje w nich błędnie wpisaną serię.</p>
        {CHAMBER_COMPONENTS.map(c => {
          const current = mounted[c.key]
          const editing = edit?.key === c.key ? edit : null
          return (
            <div key={c.key} role="group" aria-label={c.label} className="rounded-lg border border-navy-700 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm text-navy-300">{c.label}</div>
                  <div className={cn('font-mono text-lg font-bold', current ? 'text-emerald-300' : 'text-amber-300')}>{current ?? 'Brak wpisu'}</div>
                </div>
                {!editing && <div className="flex gap-2">
                  <button disabled={busy} onClick={() => setEdit({ key: c.key, mode: current ? 'exchange' : 'first', value: '' })} className="btn-secondary px-4 py-2">{current ? 'Wymiana' : 'Wpisz serię'}</button>
                  {current && <button disabled={busy} onClick={() => setEdit({ key: c.key, mode: 'correction', value: current })} className="px-2 py-2 text-xs text-navy-400 underline">Popraw</button>}
                </div>}
              </div>
              {editing && <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void saveBatch() }}>
                <input autoFocus aria-label={`Seria: ${c.label}`} maxLength={64} className="input min-w-0 flex-1 font-mono" value={editing.value}
                  placeholder={editing.mode === 'exchange' ? 'Nowa seria' : 'Numer serii'} onChange={e => setEdit({ ...editing, value: e.target.value })} />
                <button type="submit" disabled={busy || !editing.value.trim()} className="btn-primary px-4">
                  {editing.mode === 'exchange' ? 'Zapisz wymianę' : editing.mode === 'correction' ? 'Zapisz poprawkę' : 'Zapisz'}
                </button>
                <button type="button" onClick={() => setEdit(null)} className="btn-secondary px-4">Anuluj</button>
              </form>}
            </div>
          )
        })}
      </section>

      {containers.length > 0 && <section className="card space-y-2" aria-label="Ostatnie pojemniki">
        <h2 className="text-base font-bold text-white">Ostatnie pojemniki</h2>
        <div className="max-h-80 space-y-1.5 overflow-y-auto">
          {containers.map(c => {
            const changes = CHAMBER_COMPONENTS.filter(k => batchesOf(c, k.key).length > 1).map(k => k.label)
            return (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-navy-700 px-3 py-2 text-sm">
                <span><b className="font-mono text-white">{c.series_number}</b> <span className="text-navy-300">{c.side}</span></span>
                <span className="text-xs text-navy-400">{time(c.created_at)} · {c.closed_at ? `${c.quantity} szt.` : 'otwarty'}{changes.length > 0 && ` · wymiany: ${changes.join(', ')}`}</span>
                <button onClick={() => reprint(c)} disabled={busy} className="btn-secondary px-3 py-1 text-xs">Drukuj ponownie</button>
              </div>
            )
          })}
        </div>
      </section>}

      <label className="label block text-xs">Obrót wydruku (zapamiętywany na tym komputerze)
        <select className="input mt-1" value={rotation} onChange={e => { const r = Number(e.target.value) as LabelRotation; setRotation(r); saveLabelRotation(r) }}>
          {LABEL_ROTATIONS.map(r => <option key={r} value={r}>{r === 0 ? 'Bez obrotu (standard)' : `Obrót o ${r}°`}</option>)}
        </select>
      </label>
    </div>
  )
}
