import React from 'react'
import { createRoot } from 'react-dom/client'
import OperatorProductionOrders from '../src/pages/operator/ProductionOrders'
import { useShiftStore } from '../src/stores/shiftStore'
import { useAuthStore } from '../src/stores/authStore'
import '../src/index.css'

// Strona zlecenia operatora z podstawionym backendem (patrz semi-product-scan-ui.spec.ts).
useAuthStore.setState({ profile: { id: 'op1', full_name: 'Operator Testowy', role: 'operator' } } as never)
useShiftStore.setState({
  activeMachine: { id: 'm1', name: 'Automat 3', code: 'A3' },
  activeShift: { id: 's1', shift_type: 'I' }
} as never)
createRoot(document.getElementById('root')!).render(<main className="p-3 md:p-6"><OperatorProductionOrders /></main>)
