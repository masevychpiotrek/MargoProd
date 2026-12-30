import { createRoot } from 'react-dom/client'
import { useAuthStore } from '../src/stores/authStore'
import ManagerInventory from '../src/pages/manager/Inventory'
import type { Profile } from '../src/types/database'
import '../src/index.css'

const profile = { id: 'u1', full_name: 'Jan Kowalski', role: 'manager', is_active: true, deleted_at: null } as unknown as Profile
useAuthStore.setState({ user: { id: 'u1' } as never, profile, isInitialized: true, isLoading: false })
createRoot(document.getElementById('root')!).render(<div className="min-h-screen bg-navy-950 p-4"><ManagerInventory /></div>)
