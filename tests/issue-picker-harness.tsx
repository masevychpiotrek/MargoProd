import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import IssuePicker from '../src/components/operator/IssuePicker'
import { DEFAULT_PRESETS, EMPTY_SELECTION, REJECT_STATIONS_CODE, checkSelection, describeSelection, resolvePresets, type IssueSelection } from '../src/lib/issuePresets'
import '../src/index.css'

// Podgląd formularza przyczyn bez logowania (lista domyślna z issuePresets.ts).
function App() {
  const downtime = resolvePresets(DEFAULT_PRESETS, null, 'downtime')
  const reject = resolvePresets(DEFAULT_PRESETS, null, 'reject')
  const [d, setD] = useState<IssueSelection>(EMPTY_SELECTION)
  const [r, setR] = useState<IssueSelection>(EMPTY_SELECTION)
  const dp = downtime.find(p => p.code === d.code)
  const rp = reject.find(p => p.code === r.code && p.code !== REJECT_STATIONS_CODE)
  const prev: IssueSelection = { ...EMPTY_SELECTION, code: 'tasma', option: 'Taśma przykleja się do stempli', station: 17 }
  const same = d.code && d.code !== 'inne' ? reject.find(p => p.code === d.code && p.code !== REJECT_STATIONS_CODE) : undefined
  return (
    <main className="p-4 max-w-3xl mx-auto space-y-4">
      <div className="card"><div className="card-title mb-3">Komentarz do wyniku</div>
        <IssuePicker kind="downtime" presets={downtime} value={d} onChange={setD} required minutesRequired previous={prev} previousLabel="Taśma przykleja się do stempli" /></div>
      <div className="card"><div className="card-title mb-3">Komentarz do odrzutu</div>
        <IssuePicker kind="reject" presets={reject} value={r} onChange={setR} required
          sameAs={same ? { code: same.code, option: null, station: same.station_hints.length === 1 ? same.station_hints[0] : r.station, note: '', minutes: null, action: null, resolved: null } : null} sameAsLabel={same?.label} /></div>
      <pre data-testid="out" className="text-xs text-navy-200 whitespace-pre-wrap">{JSON.stringify({
        wynik: describeSelection(dp, d, 'downtime'), wynikOk: checkSelection(dp, d, 'downtime', 'Wynik', true),
        odrzut: describeSelection(rp, r, 'reject'), odrzutOk: checkSelection(rp, r, 'reject', 'Odrzut')
      }, null, 2)}</pre>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
