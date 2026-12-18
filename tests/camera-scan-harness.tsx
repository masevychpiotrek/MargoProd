import { createRoot } from 'react-dom/client'
import DrenBarcodeScanner from '@/components/DrenBarcodeScanner'
import '@/index.css'

// Harness testu aparatu: przeglądarka dostaje sztuczną kamerę z pliku .y4m (etykieta poziomo albo pionowo).
const w = window as unknown as { detected: string[] }
w.detected = []
createRoot(document.getElementById('root')!).render(
  <DrenBarcodeScanner continuous label="test" onDetected={value => { w.detected.push(value) }} onClose={() => {}} />
)
