import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/authStore'
import { syringeProductionDate } from '@/lib/syringeMetrics'
import type { SaMachine } from '@/types/database'

type Target = { machine_id: string; target_qty: number }
type ProductionRow = { good_qty: number | null; reject_qty: number | null; session: { machine_id: string; session_date: string } | null }

const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień']
const fmt = (n: number) => Math.round(n).toLocaleString('pl')

async function readPages<T>(page: (offset: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = []
  for (let offset = 0; ; offset += 1000) {
    const result = await page(offset)
    if (result.error) throw new Error(result.error.message)
    rows.push(...(result.data ?? []))
    if (!result.data || result.data.length < 1000) return rows
  }
}

function monthDays(year: number, month: number) {
  const days: string[] = []
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  for (let d = 1; d <= last; d++) days.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
  return days
}

const isWorkday = (date: string) => {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay()
  return dow !== 0 && dow !== 6
}

function pctColor(pct: number | null) {
  if (pct === null) return 'text-navy-400'
  return pct >= 100 ? 'text-green-400' : pct >= 90 ? 'text-yellow-400' : 'text-red-400'
}

export default function SyringeMonthlyRealization() {
  const qc = useQueryClient()
  const profile = useAuthStore(s => s.profile)
  const canEdit = profile?.role === 'manager' || profile?.role === 'admin'
  const today = syringeProductionDate()
  const [period, setPeriod] = useState(today.slice(0, 7))
  const year = Number(period.slice(0, 4))
  const month = Number(period.slice(5, 7))
  const days = useMemo(() => monthDays(year, month), [year, month])
  const from = days[0]
  const to = days[days.length - 1]

  const machinesQ = useQuery({
    queryKey: ['sa_monthly_machines'],
    queryFn: async () => {
      const { data, error } = await supabase.from('sa_machines').select('*').is('deleted_at', null).order('sort_order').order('name')
      if (error) throw error
      return (data ?? []) as SaMachine[]
    }
  })
  const targetsQ = useQuery({
    queryKey: ['sa_monthly_targets', year, month],
    queryFn: async () => {
      const { data, error } = await supabase.from('sa_monthly_targets').select('machine_id, target_qty').eq('year', year).eq('month', month)
      if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205') throw new Error('Brak tabeli planów miesięcznych – uruchom migrację 094_syringe_monthly_targets.sql.')
        throw error
      }
      return (data ?? []) as Target[]
    }
  })
  const productionQ = useQuery({
    queryKey: ['sa_monthly_production', from, to],
    queryFn: () => readPages<ProductionRow>(offset => supabase.from('sa_production_entries')
      .select('good_qty, reject_qty, session:sa_sessions!inner(machine_id, session_date)')
      .eq('is_cancelled', false).gte('session.session_date', from).lte('session.session_date', to)
      .order('id').range(offset, offset + 999) as any),
    refetchInterval: 60000
  })

  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    setDrafts(Object.fromEntries((targetsQ.data ?? []).map(t => [t.machine_id, String(t.target_qty)])))
    setMessage(null)
  }, [targetsQ.data])

  const machines = useMemo(() => {
    const all = machinesQ.data ?? []
    const used = new Set([...(targetsQ.data ?? []).map(t => t.machine_id), ...(productionQ.data ?? []).map(r => r.session?.machine_id)])
    return all.filter(m => m.is_active || used.has(m.id))
  }, [machinesQ.data, targetsQ.data, productionQ.data])

  const stats = useMemo(() => {
    const done = new Map<string, number>()
    const rejects = new Map<string, number>()
    const daily = new Map<string, Map<string, number>>()
    for (const r of productionQ.data ?? []) {
      if (!r.session) continue
      const m = r.session.machine_id
      const good = r.good_qty ?? 0
      done.set(m, (done.get(m) ?? 0) + good)
      rejects.set(m, (rejects.get(m) ?? 0) + (r.reject_qty ?? 0))
      const day = daily.get(r.session.session_date) ?? new Map<string, number>()
      day.set(m, (day.get(m) ?? 0) + good)
      daily.set(r.session.session_date, day)
    }
    const workdays = days.filter(isWorkday)
    const isPast = to < today
    const isFuture = from > today
    const elapsed = isPast ? workdays.length : isFuture ? 0 : workdays.filter(d => d <= today).length
    const remainingDays = isPast ? 0 : isFuture ? workdays.length : workdays.filter(d => d >= today).length
    const targets = new Map((targetsQ.data ?? []).map(t => [t.machine_id, t.target_qty]))
    return { done, rejects, daily, workdays: workdays.length, elapsed, remainingDays, targets }
  }, [productionQ.data, targetsQ.data, days, from, to, today])

  const rows = machines.map(m => {
    const target = stats.targets.get(m.id) ?? 0
    const done = stats.done.get(m.id) ?? 0
    const reject = stats.rejects.get(m.id) ?? 0
    const remaining = Math.max(0, target - done)
    const expected = stats.workdays > 0 ? target * stats.elapsed / stats.workdays : 0
    return {
      machine: m, target, done, reject, remaining,
      pct: target > 0 ? done / target * 100 : null,
      expected,
      delta: target > 0 ? done - expected : null,
      perDay: stats.remainingDays > 0 ? remaining / stats.remainingDays : null
    }
  })
  const total = rows.reduce((a, r) => ({ target: a.target + r.target, done: a.done + r.done, reject: a.reject + r.reject, expected: a.expected + r.expected }),
    { target: 0, done: 0, reject: 0, expected: 0 })
  const totalRemaining = Math.max(0, total.target - total.done)
  const totalPct = total.target > 0 ? total.done / total.target * 100 : null
  const dailyRows = days.filter(d => d <= today && (stats.daily.has(d) || isWorkday(d))).reverse()

  const changed = machines.filter(m => (drafts[m.id] ?? '') !== (stats.targets.has(m.id) ? String(stats.targets.get(m.id)) : ''))
  const dirty = changed.length > 0

  async function save() {
    const invalid = changed.find(m => drafts[m.id] && !/^\d+$/.test(drafts[m.id]))
    if (invalid) { setMessage({ ok: false, text: `Nieprawidłowa ilość dla linii ${invalid.name}.` }); return }
    setSaving(true); setMessage(null)
    const { error } = await supabase.from('sa_monthly_targets').upsert(changed.map(m => ({
      year, month, machine_id: m.id, target_qty: Number(drafts[m.id] || 0), updated_by: profile?.id ?? null, updated_at: new Date().toISOString()
    })), { onConflict: 'year,month,machine_id' })
    setSaving(false)
    if (error) { setMessage({ ok: false, text: `Nie zapisano planu: ${error.message}` }); return }
    setMessage({ ok: true, text: 'Plan miesięczny zapisany.' })
    await qc.invalidateQueries({ queryKey: ['sa_monthly_targets', year, month] })
  }

  const shiftMonth = (delta: number) => {
    const d = new Date(Date.UTC(year, month - 1 + delta, 1))
    setPeriod(d.toISOString().slice(0, 7))
  }

  const error = machinesQ.error || targetsQ.error || productionQ.error
  const loading = machinesQ.isLoading || targetsQ.isLoading || productionQ.isLoading

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Realizacja miesiąca – linie strzykawkowe</h1>
          <p className="text-sm text-navy-400">Wykonano = dobre sztuki z wpisów produkcji (wszystkie zmiany). Dni robocze pon–pt: {stats.workdays}, minęło {stats.elapsed}.</p>
        </div>
        <div className="flex items-center gap-2">
          <button className="btn-secondary" onClick={() => shiftMonth(-1)} aria-label="Poprzedni miesiąc">‹</button>
          <input type="month" className="input w-44" value={period} onChange={e => e.target.value && setPeriod(e.target.value)} />
          <button className="btn-secondary" onClick={() => shiftMonth(1)} aria-label="Następny miesiąc">›</button>
        </div>
      </div>

      {error && <div role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-red-300">{(error as Error).message}</div>}
      {loading && <div className="text-navy-400 text-center py-10">Ładowanie...</div>}

      {!loading && !error && <>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { label: `Do zrobienia (${MONTHS[month - 1]})`, value: total.target > 0 ? `${fmt(total.target)} szt` : 'brak planu', color: 'text-white' },
            { label: 'Wykonano', value: `${fmt(total.done)} szt`, color: 'text-green-400' },
            { label: 'Pozostało', value: `${fmt(totalRemaining)} szt`, color: totalRemaining > 0 ? 'text-amber-300' : 'text-green-400' },
            { label: 'Realizacja', value: totalPct !== null ? `${totalPct.toFixed(1)}%` : '—', color: pctColor(totalPct) }
          ].map(k => (
            <div key={k.label} className="rounded-2xl border border-navy-700 bg-navy-800 p-4">
              <div className="text-xs text-navy-400">{k.label}</div>
              <div className={`text-2xl font-bold ${k.color}`}>{k.value}</div>
            </div>
          ))}
        </div>

        <div className="rounded-2xl border border-navy-700 bg-navy-800 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-navy-400 text-xs">
              <tr className="border-b border-navy-700">
                <th className="text-left p-3">Linia</th>
                <th className="text-right p-3">Plan (do zrobienia)</th>
                <th className="text-right p-3">Wykonano</th>
                <th className="text-right p-3">Pozostało</th>
                <th className="p-3 w-48">Realizacja</th>
                <th className="text-right p-3">Wg planu na dziś</th>
                <th className="text-right p-3">Potrzeba / dzień</th>
                <th className="text-right p-3">Braki</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.machine.id} className="border-b border-navy-700/60">
                  <td className="p-3 text-white font-medium">{r.machine.name}{!r.machine.is_active && <span className="ml-2 text-xs text-navy-500">(nieaktywna)</span>}</td>
                  <td className="p-3 text-right">
                    {canEdit
                      ? <input className="input w-32 text-right ml-auto" inputMode="numeric" placeholder="0" value={drafts[r.machine.id] ?? ''}
                          onChange={e => setDrafts(d => ({ ...d, [r.machine.id]: e.target.value.replace(/\s/g, '') }))} />
                      : <span className="text-white">{r.target ? fmt(r.target) : '—'}</span>}
                  </td>
                  <td className="p-3 text-right text-green-400 font-semibold">{fmt(r.done)}</td>
                  <td className="p-3 text-right text-amber-300">{r.target ? fmt(r.remaining) : '—'}</td>
                  <td className="p-3">
                    <div className="flex items-center gap-2">
                      <div className="h-2 flex-1 rounded-full bg-navy-900 overflow-hidden">
                        <div className={`h-full ${r.pct !== null && r.pct >= 100 ? 'bg-green-500' : 'bg-blue-500'}`} style={{ width: `${Math.min(100, r.pct ?? 0)}%` }} />
                      </div>
                      <span className={`w-14 text-right ${pctColor(r.pct)}`}>{r.pct !== null ? `${r.pct.toFixed(0)}%` : '—'}</span>
                    </div>
                  </td>
                  <td className="p-3 text-right">
                    {r.delta === null ? '—' : <>
                      <span className="text-navy-300">{fmt(r.expected)}</span>
                      <span className={`block text-xs ${r.delta >= 0 ? 'text-green-400' : 'text-red-400'}`}>{r.delta >= 0 ? '+' : ''}{fmt(r.delta)}</span>
                    </>}
                  </td>
                  <td className="p-3 text-right text-white">{r.target && r.perDay !== null ? fmt(r.perDay) : '—'}</td>
                  <td className="p-3 text-right text-red-300">{fmt(r.reject)}</td>
                </tr>
              ))}
              <tr className="font-bold">
                <td className="p-3 text-white">Razem</td>
                <td className="p-3 text-right text-white">{total.target ? fmt(total.target) : '—'}</td>
                <td className="p-3 text-right text-green-400">{fmt(total.done)}</td>
                <td className="p-3 text-right text-amber-300">{total.target ? fmt(totalRemaining) : '—'}</td>
                <td className={`p-3 text-right ${pctColor(totalPct)}`}>{totalPct !== null ? `${totalPct.toFixed(1)}%` : '—'}</td>
                <td className="p-3 text-right text-navy-300">{total.target ? fmt(total.expected) : '—'}</td>
                <td className="p-3 text-right text-white">{total.target && stats.remainingDays > 0 ? fmt(totalRemaining / stats.remainingDays) : '—'}</td>
                <td className="p-3 text-right text-red-300">{fmt(total.reject)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-primary" disabled={saving || !dirty} onClick={save}>{saving ? 'Zapisywanie...' : 'Zapisz plan miesiąca'}</button>
            {message && <span className={message.ok ? 'text-green-400 text-sm' : 'text-red-400 text-sm'}>{message.text}</span>}
          </div>
        )}

        <div className="rounded-2xl border border-navy-700 bg-navy-800 overflow-x-auto">
          <div className="p-4 text-white font-semibold">Wykonanie dzienne (dobre szt.)</div>
          {dailyRows.length === 0
            ? <div className="p-4 pt-0 text-navy-500 text-sm">Brak dni w tym okresie.</div>
            : <table className="w-full text-sm">
                <thead className="text-navy-400 text-xs">
                  <tr className="border-b border-navy-700">
                    <th className="text-left p-3">Dzień</th>
                    {machines.map(m => <th key={m.id} className="text-right p-3">{m.name}</th>)}
                    <th className="text-right p-3">Razem</th>
                  </tr>
                </thead>
                <tbody>
                  {dailyRows.map(d => {
                    const day = stats.daily.get(d)
                    const sum = day ? [...day.values()].reduce((a, b) => a + b, 0) : 0
                    return (
                      <tr key={d} className={`border-b border-navy-700/60 ${isWorkday(d) ? '' : 'bg-navy-900/40'}`}>
                        <td className="p-3 text-navy-300">{new Date(`${d}T12:00:00Z`).toLocaleDateString('pl', { weekday: 'short', day: '2-digit', month: '2-digit' })}</td>
                        {machines.map(m => <td key={m.id} className="p-3 text-right text-white">{day?.get(m.id) ? fmt(day.get(m.id)!) : '—'}</td>)}
                        <td className="p-3 text-right font-semibold text-green-400">{sum ? fmt(sum) : '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>}
        </div>
      </>}
    </div>
  )
}
