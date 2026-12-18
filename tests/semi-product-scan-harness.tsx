import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import SemiProductScanStation from '../src/components/operator/SemiProductScanStation'
import '../src/index.css'

function Harness() {
  const [saved, setSaved] = useState(0)
  const [highlight, setHighlight] = useState<string[]>([])
  return (
    <main className="p-3 md:p-6 max-w-3xl mx-auto space-y-3">
      <SemiProductScanStation machineId="m1" machineCode="A3" onSaved={() => setSaved(n => n + 1)}
        onPendingComponents={ids => setHighlight([...ids].sort())} />
      <button className="btn-secondary px-3 py-2">Przycisk z fokusem</button>
      <input aria-label="Pole ręczne" className="input" />
      <p data-testid="saved">zapisy: {saved}</p>
      <p data-testid="highlight">{highlight.join(',')}</p>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<Harness />)
