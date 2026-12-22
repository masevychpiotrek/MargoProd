import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAuthStore } from '../src/stores/authStore'
import ManagerDashboard from '../src/pages/manager/Dashboard'
import type { Profile } from '../src/types/database'
import '../src/index.css'

const profile = { id: '00000000-0000-0000-0000-000000000009', full_name: 'Kierownik', role: 'manager', is_active: true, deleted_at: null } as unknown as Profile
useAuthStore.setState({ user: { id: profile.id } as never, profile, isInitialized: true, isLoading: false })

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={['/manager']}><ManagerDashboard /></MemoryRouter>
  </QueryClientProvider>
)
