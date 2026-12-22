import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { useAuthStore } from '../src/stores/authStore'
import { useShiftStore } from '../src/stores/shiftStore'
import OperatorShift from '../src/pages/operator/Shift'
import OperatorChambers from '../src/pages/operator/Chambers'
import ManagerChambers from '../src/pages/manager/Chambers'
import type { Profile } from '../src/types/database'
import '../src/index.css'

const manager = location.search.includes('manager')
const profile = { id: 'u1', full_name: 'Jan Kowalski', role: manager ? 'manager' : 'operator', is_active: true, deleted_at: null } as unknown as Profile
useAuthStore.setState({ user: { id: 'u1' } as never, profile, isInitialized: true, isLoading: false })
useShiftStore.setState({ activeShift: null, activeMachine: null, isLoading: false } as never)
createRoot(document.getElementById('root')!).render(<MemoryRouter initialEntries={[manager ? '/manager' : '/operator/shift']}>
  <div className="min-h-screen bg-navy-950 p-4"><Routes>
    <Route path="/operator/shift" element={<OperatorShift />} />
    <Route path="/operator/chambers" element={<OperatorChambers />} />
    <Route path="/operator/report" element={<div>RAPORT IS PRO</div>} />
    <Route path="/manager" element={<ManagerChambers />} />
  </Routes></div></MemoryRouter>)
