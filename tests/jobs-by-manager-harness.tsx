import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useAuthStore } from '../src/stores/authStore'
import { useShiftStore } from '../src/stores/shiftStore'
import NewMachineJob from '../src/components/manager/NewMachineJob'
import OperatorProductionOrders from '../src/pages/operator/ProductionOrders'
import JobPrintHistory from '../src/components/manager/JobPrintHistory'
import ProductionBoard from '../src/components/manager/ProductionBoard'
import ManagerProductionJobs from '../src/pages/manager/ProductionJobs'
import Traceability from '../src/pages/manager/Traceability'
import { supabase } from '../src/lib/supabase'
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

// Tryb ?queue: kierownik z panelem „Na produkcji teraz” i kolejką (migracja 094).
function ManagerWithQueue() {
  const [jobs, setJobs] = useState<ProductionJob[]>([])
  const [key, setKey] = useState(0)
  const load = () => { void supabase.from('production_jobs').select('*').then(({ data }) => setJobs((data ?? []) as ProductionJob[])) }
  useEffect(load, [])
  return <div className="space-y-4">
    <NewMachineJob jobs={jobs} onCreated={() => { load(); setKey(k => k + 1) }} onQueued={() => setKey(k => k + 1)} />
    <ProductionBoard jobs={jobs} refreshKey={key} onChanged={load} onOpenJob={() => {}} />
  </div>
}

const historyJob = { id: 'job-1', order_number: 'Z/04/12/26', assortment_name: 'IS PRO SAFETY 180 cm', label_count: 3, multiplier: 650,
  calculated_qty: 1950, machine_id: 'a4', status: 'active', started_at: '2026-12-03T07:00:00Z', series_number: null, shift_type: 'I',
  machineName: 'Automat 4', machineCode: 'A4', operatorName: 'Jan Kowalski' } as never

createRoot(document.getElementById('root')!).render(location.search.includes('trace')
  ? <section aria-label="kierownik" className="p-4"><Traceability /></section>
  : location.search.includes('page')
  ? <section aria-label="kierownik" className="p-4"><ManagerProductionJobs /></section>
  : location.search.includes('history')
  ? <section aria-label="kierownik" className="p-4"><JobPrintHistory jobId="job-1" job={historyJob} components={[]} /></section>
  : <div className="grid grid-cols-2 gap-6 p-4">
    <section aria-label="kierownik">{location.search.includes('queue') ? <ManagerWithQueue /> : <Manager />}</section>
    <section aria-label="operator"><OperatorProductionOrders /></section>
  </div>
)
