import { useEffect, useState } from 'react'
import { History } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { fetchJobContainers, toLabelContainer } from '@/components/operator/ProductionContainers'
import { printJobLabels, loadLabelRotation, type JobLabelData, type LabelComponent } from '@/lib/labelPrint'
import type { ProductionJobContainer } from '@/types/database'

interface ReprintEntry { record_id: string; created_at: string; user?: { full_name: string } | { full_name: string }[] | null }

const one = <T,>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : v ?? undefined)
const fmt = (iso: string) => new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

// Historia wydruku etykiet zlecenia w panelu kierownika: każdy pojemnik (pierwszy wydruk - kto, kiedy, zmiana)
// i jego ponowne wydruki (audit_logs, migracja 093). Kierownik/admin drukuje ponownie każdą etykietę jako „KOPIA”.
export default function JobPrintHistory({ jobId, job, components }: { jobId: string; job: JobLabelData; components: LabelComponent[] }) {
  const [containers, setContainers] = useState<ProductionJobContainer[]>([])
  const [reprints, setReprints] = useState<ReprintEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const refresh = async () => {
    try {
      const list = await fetchJobContainers(jobId)
      setContainers(list)
      if (list.length === 0) { setReprints([]); return }
      const { data, error: logError } = await supabase.from('audit_logs')
        .select('record_id, created_at, user:profiles(full_name)')
        .eq('table_name', 'production_job_containers').eq('new_values->>event', 'label_reprint')
        .eq('new_values->>job_id', jobId).order('created_at')
      // Bez historii (np. migracja 093 jeszcze nie wdrożona) lista pojemników i tak działa.
      setReprints(logError ? [] : (data ?? []) as ReprintEntry[])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udało się pobrać historii wydruku.')
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void refresh() }, [jobId])

  const handleReprint = (c: ProductionJobContainer) => {
    if (!window.confirm(`Wydrukować ponownie etykietę ${c.series_number} (etykieta ${c.label_no})? Wydruk będzie oznaczony „KOPIA” — zniszcz poprzednią.`)) return
    setError('')
    setInfo('')
    setBusy(true)
    void (async () => {
      try {
        const { error: rpcError } = await supabase.rpc('production_job_container_reprinted', { p_container: c.id })
        if (rpcError) throw new Error(rpcError.message)
        await printJobLabels(job, components, c.label_no, c.label_no, loadLabelRotation(), [toLabelContainer(c, true)])
        setInfo(`Etykieta ${c.series_number} wysłana do drukarki jako KOPIA.`)
        await refresh()
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Nie udało się wydrukować.')
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <div className="rounded-xl border border-navy-700 p-4 space-y-3" aria-label="Historia wydruku etykiet">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-bold text-white flex items-center gap-2"><History className="w-4 h-4" /> Historia wydruku etykiet</h3>
        <span className="text-xs text-navy-400 font-mono">{containers.length} / {job.label_count} etykiet</span>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {info && <p className="text-sm text-emerald-300">{info}</p>}
      {containers.length === 0
        ? <p className="text-sm text-navy-400">Operator nie wydrukował jeszcze żadnej etykiety tego zlecenia.</p>
        : (
          <div className="space-y-1.5 max-h-96 overflow-y-auto">
            {[...containers].reverse().map(c => {
              const copies = reprints.filter(r => r.record_id === c.id)
              return (
                <div key={c.id} className="rounded-lg border border-navy-700 px-3 py-2 text-sm space-y-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-mono text-white font-bold">{c.series_number}</span>
                    <span className="text-xs text-navy-400 flex-1">
                      etyk. {c.label_no} · {fmt(c.created_at)} · zm. {one(c.shift)?.shift_type ?? '—'} · {one(c.operator)?.full_name ?? '—'}
                    </span>
                    <button onClick={() => handleReprint(c)} disabled={busy} className="btn-secondary text-xs px-3 py-1 disabled:opacity-40">Drukuj ponownie</button>
                  </div>
                  {(c.reprint_count ?? 0) > 0 && (
                    <div className="text-xs text-amber-300 pl-2 border-l border-amber-500/40">
                      Kopie: {c.reprint_count}
                      {copies.map((r, i) => <div key={i} className="text-navy-300">KOPIA {i + 1}: {fmt(r.created_at)} · {one(r.user)?.full_name ?? '—'}</div>)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      <p className="text-xs text-navy-500">Ponowny wydruk ma tę samą serię, oznaczenie „KOPIA” i zapisuje się w historii (kto, kiedy). Nie zmniejsza licznika „do końca zlecenia”.</p>
    </div>
  )
}
