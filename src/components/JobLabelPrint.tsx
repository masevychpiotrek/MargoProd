import { useState } from 'react'
import { fetchJobContainers, markContainerReprinted, toLabelContainer } from '@/components/operator/ProductionContainers'
import { Printer } from 'lucide-react'
import { printJobLabels, labelSizeName, machineLabelSize, normalizeLabelRange, loadLabelRotation, saveLabelRotation, LABEL_ROTATIONS, type JobLabelData, type LabelComponent, type LabelRotation } from '@/lib/labelPrint'

// Przycisk + panel wyboru zakresu etykiet półfabrykatu (FPS/PD/07-13.01) do wydruku na drukarce TSC.
export default function JobLabelPrint({ jobId, job, components }: { jobId: string; job: JobLabelData; components: LabelComponent[] }) {
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState('1')
  const [to, setTo] = useState(String(job.label_count))
  const [error, setError] = useState('')
  const [printing, setPrinting] = useState(false)
  const [rotation, setRotation] = useState<LabelRotation>(loadLabelRotation)

  const openPanel = () => {
    setFrom('1')
    setTo(String(job.label_count))
    setError('')
    setOpen(true)
  }

  const handlePrint = async () => {
    setError('')
    try {
      const range = normalizeLabelRange(Number(from), Number(to), job.label_count)
      setPrinting(true)
      // Etykiety rozpoczętych pojemników dostają ich serię Z-XXXYY; pozostałe mają puste kratki „Nr serii”.
      // Brak tabeli pojemników (migracja 086 jeszcze nie wdrożona) nie może blokować wydruku — wtedy puste kratki.
      const list = await fetchJobContainers(jobId).catch(() => [])
      // Etykiety już nadanych pojemników to duplikaty - drukujemy je jako „KOPIA” i liczymy w bazie.
      const copies = list.filter(c => c.label_no >= range.from && c.label_no <= range.to)
      if (copies.length > 0 && !window.confirm(
        `${copies.length} z wybranych etykiet ma już nadaną serię (${copies.map(c => c.series_number).join(', ')}). ` +
        'Zostaną wydrukowane jako „KOPIA”. Kontynuować?')) return
      await Promise.all(copies.map(c => markContainerReprinted(c.id)))
      await printJobLabels(job, components, range.from, range.to, rotation, list.map(c => toLabelContainer(c, true)))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nie udało się wydrukować etykiet.')
    } finally {
      setPrinting(false)
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={openPanel} className="btn-secondary w-full py-3 flex items-center justify-center gap-2">
        <Printer className="w-4 h-4" /> Drukuj etykiety (TSC)
      </button>
    )
  }

  const count = Number(to) - Number(from) + 1
  const missing = components.filter(c => !c.batch_number?.trim()).length
  return (
    <div className="rounded-xl border border-navy-700 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="text-sm font-bold text-white flex items-center gap-2"><Printer className="w-4 h-4" /> Etykiety {labelSizeName(machineLabelSize(job.machineCode))}</div>
        <button type="button" onClick={() => setOpen(false)} className="text-navy-400 hover:text-white text-sm">Zamknij</button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="label">Od etykiety
          <input type="number" min={1} max={job.label_count} step={1} className="input mt-1" value={from} onChange={e => setFrom(e.target.value)} />
        </label>
        <label className="label">Do etykiety
          <input type="number" min={1} max={job.label_count} step={1} className="input mt-1" value={to} onChange={e => setTo(e.target.value)} />
        </label>
      </div>
      <label className="label block">Obrót wydruku (zapamiętywany na tym komputerze)
        <select className="input mt-1" value={rotation} onChange={e => { const r = Number(e.target.value) as LabelRotation; setRotation(r); saveLabelRotation(r) }}>
          {LABEL_ROTATIONS.map(r => (
            <option key={r} value={r}>{r === 0 ? 'Bez obrotu (standard)' : `Obrót o ${r}° — gdy etykieta drukuje się wzdłuż rolki`}</option>
          ))}
        </select>
      </label>
      {missing > 0 && (
        <p className="text-xs text-amber-300">Brak wpisanej serii dla {missing} z {components.length} półfabrykatów — w kodzie QR będą oznaczone „-”.</p>
      )}
      <p className="text-xs text-navy-400">
        Etykiety pojemników rozpoczętych przez operatora mają ich serię montażową i serie półfabrykatów z chwili startu pojemnika; pozostałe mają puste kratki „Nr serii” i aktualne serie półfabrykatów w kodzie QR. W oknie druku wybierz drukarkę TSC z etykietami {labelSizeName(machineLabelSize(job.machineCode))}. Etykiety mają numerację 1–{job.label_count}, więc uszkodzoną możesz wydrukować ponownie, podając jej numer w obu polach.
      </p>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <button type="button" onClick={handlePrint} disabled={printing} className="btn-primary w-full py-3 disabled:opacity-40">
        {printing ? 'Przygotowywanie...' : Number.isFinite(count) && count > 0 ? `Drukuj etykiety (${count} szt.)` : 'Drukuj etykiety'}
      </button>
    </div>
  )
}
