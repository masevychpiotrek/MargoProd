import React from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAuthStore } from '../src/stores/authStore'
import ManagerDayReport from '../src/pages/manager/DayReport'
import '../src/index.css'
// Only this test entry point injects a profile. The production router is unchanged.
useAuthStore.setState({ profile: { id: 'k', role: 'manager', full_name: 'Kierownik Testowy', is_active: true } as any, isInitialized: true, isLoading: false })
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <HashRouter><main className="p-3 md:p-6"><ManagerDayReport /></main></HashRouter>
  </QueryClientProvider>)
