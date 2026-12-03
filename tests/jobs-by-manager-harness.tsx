import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useAuthStore } from '../src/stores/authStore'
import { useShiftStore } from '../src/stores/shiftStore'
import NewMachineJob from '../src/components/manager/NewMachineJob'
import OperatorProductionOrders from '../src/pages/operator/ProductionOrders'
import type { Machine, Profile, ProductionJob, Shift } from '../src/types/database'
import '../src/index.css'

// Lewa strona: formularz kierownika, prawa: ekran operatora Automatu 4 (zlecenia od kierownika).
const profile = { id: '00000000-0000-0000-0000-000000000001', full_name: 'Jan Kowalski', role: 'operator', is_active: true, deleted_at: null } as unknown as Profile
const machine = { id: 'a4', name: 'Automat 4', code: 'A4', jobs_by_manager: true } as unknown as Machine
const shift = { id: 's1', machine_id: 'a4', shift_type: 'I', operator_1_id: profile.id, started_at: '2026-12-03T05:00:00Z', ended_at: null } as unknown as Shift
useAuthStore.setState({ user: { id: profile.id } as never, profile, isInitialized: true, isLoading: false })
useShiftStore.setState({ activeShift: shift, activeMachine: machine } as never)

function Manager() {
  const [jobs, setJobs] = useState<ProductionJob[]>([])
  return <NewMachineJob jobs={jobs} onCreated={job => setJobs(prev => [...prev.map(j => j.machine_id === job.machine_id && j.status === 'active' ? { ...j, status: 'confirmed' } : j), job])} />
}

createRoot(document.getElementById('root')!).render(
  <div className="grid grid-cols-2 gap-6 p-4">
    <section aria-label="kierownik"><Manager /></section>
    <section aria-label="operator"><OperatorProductionOrders /></section>
  </div>
)
