import { createRoot } from 'react-dom/client'
import { useAuthStore } from '../src/stores/authStore'
import ProductionJobNotifications from '../src/features/notifications/ProductionJobNotifications'
import type { Profile } from '../src/types/database'
import '../src/index.css'

const profile = { id: '00000000-0000-0000-0000-000000000001', full_name: 'Operator IS PRO', role: 'operator', is_active: true, deleted_at: null } as unknown as Profile
useAuthStore.setState({ user: { id: profile.id } as never, profile, isInitialized: true, isLoading: false })

createRoot(document.getElementById('root')!).render(
  <main className="p-6 text-white"><h1>Wpisz wynik godziny</h1><input aria-label="licznik" className="input" /><ProductionJobNotifications /></main>
)
