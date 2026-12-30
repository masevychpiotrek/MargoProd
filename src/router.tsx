import { createBrowserRouter, RouterProvider, Navigate, Outlet, useRouteError } from 'react-router-dom'
import { RequireAuth, PublicOnly } from '@/features/auth/RequireAuth'
import AppLayout from '@/components/layout/AppLayout'
import LoginPage from '@/pages/Login'
import ChooseFunction from '@/pages/ChooseFunction'

// Lazy loaded pages
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useAuthStore } from '@/stores/authStore'
const OperatorDashboard  = lazy(() => import('@/pages/operator/Dashboard'))
const Messages = lazy(() => import('@/pages/Messages'))
const OperatorShift      = lazy(() => import('@/pages/operator/Shift'))
const OperatorReport     = lazy(() => import('@/pages/operator/Report'))
const OperatorHistory    = lazy(() => import('@/pages/operator/History'))
const OperatorFailure    = lazy(() => import('@/pages/operator/Failure'))
const OperatorTasks      = lazy(() => import('@/pages/operator/Tasks'))
const OperatorPassword   = lazy(() => import('@/pages/operator/Password'))
const OperatorProductionOrders = lazy(() => import('@/pages/operator/ProductionOrders'))
const OperatorChambers = lazy(() => import('@/pages/operator/Chambers'))
const ManagerChambers = lazy(() => import('@/pages/manager/Chambers'))
const ManagerInventory = lazy(() => import('@/pages/manager/Inventory'))
const ManagerDashboard   = lazy(() => import('@/pages/manager/Dashboard'))
const ManagerOperators   = lazy(() => import('@/pages/manager/Operators'))
const ManagerDayReport   = lazy(() => import('@/pages/manager/DayReport'))
const ManagerPeriodReport = lazy(() => import('@/pages/manager/PeriodReport'))
const ManagerExport      = lazy(() => import('@/pages/manager/Export'))
const ManagerIssuePresets = lazy(() => import('@/pages/manager/IssuePresets'))
const ManagerProductionJobs = lazy(() => import('@/pages/manager/ProductionJobs'))
const ManagerTraceability = lazy(() => import('@/pages/manager/Traceability'))
const ManagerShiftStatPhotos = lazy(() => import('@/pages/manager/ShiftStatPhotos'))
const OperatorQualityComplaint = lazy(() => import('@/pages/operator/QualityComplaint'))
const ManagerQualityComplaints = lazy(() => import('@/pages/manager/QualityComplaints'))
const ViewerDemo         = lazy(() => import('@/pages/viewer/Demo'))
const ExecutiveDashboard = lazy(() => import('@/pages/executive/Dashboard'))
const AdminDashboard     = lazy(() => import('@/pages/admin/Dashboard'))
const AdminUsers         = lazy(() => import('@/pages/admin/Users'))
const AdminAudit         = lazy(() => import('@/pages/admin/Audit'))
const AdminMachines      = lazy(() => import('@/pages/admin/Machines'))
const AdminTargets       = lazy(() => import('@/pages/admin/Targets'))
const AdminSchedules     = lazy(() => import('@/pages/admin/Schedules'))
const AdminReset         = lazy(() => import('@/pages/admin/Reset'))
const SpecialistDashboard = lazy(() => import('@/pages/Specialist/Dashboard'))
const ChangeIssueLog      = lazy(() => import('@/pages/Specialist/ChangeIssueLog'))

// ── SYRINGE OPERATOR MODULE ──
const SyringeSessionStart  = lazy(() => import('@/pages/syringe/SessionStart'))
const SyringeDashboard     = lazy(() => import('@/pages/syringe/Dashboard'))
const SyringeEntry         = lazy(() => import('@/pages/syringe/ProductionEntry'))
const SyringeDowntime      = lazy(() => import('@/pages/syringe/DowntimeEntry'))
const SyringeFailure       = lazy(() => import('@/pages/syringe/FailureReport'))
const SyringeQuality       = lazy(() => import('@/pages/syringe/QualityIssue'))
const SyringeComponents    = lazy(() => import('@/pages/syringe/Components'))
const SyringeChangeover    = lazy(() => import('@/pages/syringe/Changeover'))
const SyringeHandover      = lazy(() => import('@/pages/syringe/ShiftHandover'))
const SyringeHistory       = lazy(() => import('@/pages/syringe/History'))
const SyringeSupervisor    = lazy(() => import('@/pages/syringe/SupervisorView'))
const SyringeMyReports     = lazy(() => import('@/pages/syringe/MyReports'))
const SyringeMonthly       = lazy(() => import('@/pages/syringe/MonthlyRealization'))
const SyringeAdmin         = lazy(() => import('@/pages/admin/SyringeAdmin'))

// ── TPM / PM — IS PRO ──
const TpmOperatorHome    = lazy(() => import('@/pages/tpm/OperatorHome'))
const TpmAmChecklist     = lazy(() => import('@/pages/tpm/AmChecklist'))
const TpmReportIssue     = lazy(() => import('@/pages/tpm/ReportIssue'))
const TpmMyIssues        = lazy(() => import('@/pages/tpm/MyIssues'))
const TpmIssueDetail     = lazy(() => import('@/pages/tpm/IssueDetail'))
const TpmSpecialistQueue = lazy(() => import('@/pages/tpm/SpecialistQueue'))
const TpmManagerDashboard = lazy(() => import('@/pages/tpm/ManagerDashboard'))
const TpmStationsAdmin   = lazy(() => import('@/pages/tpm/StationsAdmin'))
const TpmBoardView       = lazy(() => import('@/pages/tpm/BoardView'))
const TpmPmCards         = lazy(() => import('@/pages/tpm/PmCards'))
const TpmPmCardDetail    = lazy(() => import('@/pages/tpm/PmCardDetail'))
const TpmParameters      = lazy(() => import('@/pages/tpm/Parameters'))
const TpmParts           = lazy(() => import('@/pages/tpm/Parts'))
const TpmPareto          = lazy(() => import('@/pages/tpm/Pareto'))
const TpmReports         = lazy(() => import('@/pages/tpm/Reports'))
const TpmA1tecPackage    = lazy(() => import('@/pages/tpm/A1tecPackage'))
const TpmA1tecRegistry   = lazy(() => import('@/pages/tpm/A1tecRegistry'))
const TpmStationCard     = lazy(() => import('@/pages/tpm/StationCard'))

function PageLoader() {
  return (
    <div className="flex items-center justify-center h-64">
      <div className="flex flex-col items-center gap-3">
        <svg className="animate-spin h-8 w-8 text-brand" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
        </svg>
        <span className="text-navy-300 text-sm">Ładowanie...</span>
      </div>
    </div>
  )
}

function Wrap({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<PageLoader />}>{children}</Suspense>
}

function isDynamicImportError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes('Failed to fetch dynamically imported module') ||
    message.includes('Importing a module script failed') ||
    message.includes('error loading dynamically imported module')
}

async function clearAppCaches() {
  if ('caches' in window) {
    const keys = await caches.keys()
    await Promise.all(keys.map(key => caches.delete(key)))
  }
}

function AppErrorBoundary() {
  const error = useRouteError()
  const dynamicImportError = isDynamicImportError(error)
  const [refreshing, setRefreshing] = useState(dynamicImportError)
  const message = useMemo(() => {
    if (error instanceof Error) return error.message
    return String(error ?? 'Nieznany blad aplikacji')
  }, [error])

  useEffect(() => {
    if (!dynamicImportError) return
    const alreadyReloaded = sessionStorage.getItem('margoline-chunk-reload')
    if (alreadyReloaded) {
      setRefreshing(false)
      return
    }
    sessionStorage.setItem('margoline-chunk-reload', '1')
    clearAppCaches().finally(() => window.location.reload())
  }, [dynamicImportError])

  return (
    <div className="min-h-screen bg-navy-950 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl border border-navy-700 bg-navy-800 p-6 shadow-2xl">
        <div className="text-sm font-bold uppercase tracking-wider text-brand">MargoLine MES</div>
        <h1 className="mt-2 text-2xl font-bold text-white">
          {dynamicImportError ? 'Aktualizuje aplikacje' : 'Blad aplikacji'}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-navy-300">
          {dynamicImportError
            ? 'Przegladarka ma stara wersje plikow po wdrozeniu. Czyszcze pamiec aplikacji i odswiezam widok.'
            : 'Cos poszlo nie tak podczas ladowania widoku. Odswiez strone i sprobuj ponownie.'}
        </p>
        {!refreshing && (
          <div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
            {message}
          </div>
        )}
        <button
          type="button"
          onClick={() => clearAppCaches().finally(() => window.location.reload())}
          className="btn-primary mt-5 w-full py-3"
        >
          {refreshing ? 'Odswiezanie...' : 'Odswiez aplikacje'}
        </button>
      </div>
    </div>
  )
}


function RoleRedirect() {
  const { profile } = useAuthStore()
  if (profile?.role === 'admin')           return <Navigate to="/admin" replace />
  if (profile?.role === 'manager')         return <Navigate to="/manager" replace />
  if (profile?.role === 'viewer')          return <Navigate to="/demo" replace />
  if (profile?.role === 'executive')       return <Navigate to="/executive" replace />
  if (profile?.role === 'specialist')      return <Navigate to="/specialist" replace />
  if (profile?.role === 'syringe_operator') return <Navigate to="/syringe" replace />
  return <Navigate to="/operator" replace />
}

const router = createBrowserRouter([
  {
    path: '/choose-function',
    element: <RequireAuth><ChooseFunction /></RequireAuth>,
    errorElement: <AppErrorBoundary />
  },
  {
    path: '/login',
    element: <PublicOnly><LoginPage /></PublicOnly>,
    errorElement: <AppErrorBoundary />
  },
  {
    path: '/',
    errorElement: <AppErrorBoundary />,
    element: (
      <RequireAuth>
        <AppLayout />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <RoleRedirect /> },
      { path: 'messages', element: <RequireAuth roles={['operator', 'syringe_operator', 'manager', 'specialist', 'executive', 'admin']}><Wrap><Messages /></Wrap></RequireAuth> },
      { path: 'password', element: <RequireAuth><Wrap><OperatorPassword /></Wrap></RequireAuth> },
      { path: 'demo', element: <RequireAuth roles={['viewer', 'admin']}><Wrap><ViewerDemo /></Wrap></RequireAuth> },
      { path: 'executive', element: <RequireAuth roles={['executive', 'admin']}><Wrap><ExecutiveDashboard /></Wrap></RequireAuth> },
      { path: 'executive/charts', element: <RequireAuth roles={['executive', 'admin']}><Wrap><ExecutiveDashboard /></Wrap></RequireAuth> },
      { path: 'executive/machines', element: <RequireAuth roles={['executive', 'admin']}><Wrap><ExecutiveDashboard /></Wrap></RequireAuth> },
      { path: 'executive/details', element: <RequireAuth roles={['executive', 'admin']}><Wrap><ExecutiveDashboard /></Wrap></RequireAuth> },
      { path: 'executive/report', element: <RequireAuth roles={['executive', 'admin']}><Wrap><ExecutiveDashboard /></Wrap></RequireAuth> },

      // ── OPERATOR ──
      {
        path: 'operator',
        element: <RequireAuth roles='operator'><Outlet /></RequireAuth>,
        children: [
          { index: true, element: <Wrap><OperatorDashboard /></Wrap> },
          { path: 'shift',    element: <Wrap><OperatorShift /></Wrap> },
          { path: 'report',   element: <Wrap><OperatorReport /></Wrap> },
          { path: 'failure',  element: <Wrap><OperatorFailure /></Wrap> },
          { path: 'tasks',    element: <Wrap><OperatorTasks /></Wrap> },
          { path: 'password', element: <Wrap><OperatorPassword /></Wrap> },
          { path: 'history',  element: <Wrap><OperatorHistory /></Wrap> },
          { path: 'production-jobs', element: <Wrap><OperatorProductionOrders /></Wrap> },
          { path: 'chambers', element: <Wrap><OperatorChambers /></Wrap> },
          { path: 'complaint', element: <Wrap><OperatorQualityComplaint /></Wrap> },
          { path: 'changes', element: <Wrap><ChangeIssueLog /></Wrap> }
        ]
      },

      // ── MANAGER ──
      {
        path: 'manager',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerDashboard /></Wrap></RequireAuth>
      },
      {
        path: 'manager/monthly',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerDashboard /></Wrap></RequireAuth>
      },
      {
        path: 'manager/operators',
        element: <RequireAuth roles={['manager', 'admin', 'viewer', 'executive']}><Wrap><ManagerOperators /></Wrap></RequireAuth>
      },
      {
        path: 'manager/forecast',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerDashboard /></Wrap></RequireAuth>
      },
      {
        path: 'manager/day-report',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerDayReport /></Wrap></RequireAuth>
      },
      {
        path: 'manager/period-report',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerPeriodReport /></Wrap></RequireAuth>
      },
      {
        path: 'manager/failures',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><SpecialistDashboard /></Wrap></RequireAuth>
      },
      {
        path: 'manager/issue-presets',
        element: <RequireAuth roles={['manager', 'admin']}><Wrap><ManagerIssuePresets /></Wrap></RequireAuth>
      },
      {
        path: 'manager/export',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerExport /></Wrap></RequireAuth>
      },
      {
        path: 'manager/production-jobs',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerProductionJobs /></Wrap></RequireAuth>
      },
      {
        path: 'manager/traceability',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerTraceability /></Wrap></RequireAuth>
      },
      {
        path: 'manager/inventory',
        element: <RequireAuth roles={['manager', 'admin']}><Wrap><ManagerInventory /></Wrap></RequireAuth>
      },
      {
        path: 'manager/chambers',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerChambers /></Wrap></RequireAuth>
      },
      {
        path: 'manager/shift-stat-photos',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerShiftStatPhotos /></Wrap></RequireAuth>
      },
      {
        path: 'manager/complaints',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ManagerQualityComplaints /></Wrap></RequireAuth>
      },
      {
        path: 'manager/changes',
        element: <RequireAuth roles={['manager', 'admin', 'viewer']}><Wrap><ChangeIssueLog /></Wrap></RequireAuth>
      },
      // ── SYRINGE OPERATOR MODULE ──
      {
        path: 'syringe',
        element: <RequireAuth roles={['syringe_operator', 'manager', 'admin']}><Outlet /></RequireAuth>,
        children: [
          { index: true,          element: <Wrap><SyringeDashboard /></Wrap> },
          { path: 'start',        element: <Wrap><SyringeSessionStart /></Wrap> },
          { path: 'entry',        element: <Wrap><SyringeEntry /></Wrap> },
          { path: 'downtime',     element: <Wrap><SyringeDowntime /></Wrap> },
          { path: 'failure',      element: <Wrap><SyringeFailure /></Wrap> },
          { path: 'quality',      element: <Wrap><SyringeQuality /></Wrap> },
          { path: 'components',   element: <Wrap><SyringeComponents /></Wrap> },
          { path: 'changeover',   element: <Wrap><SyringeChangeover /></Wrap> },
          { path: 'handover',     element: <Wrap><SyringeHandover /></Wrap> },
          { path: 'history',      element: <Wrap><SyringeHistory /></Wrap> },
          { path: 'my-reports',   element: <Wrap><SyringeMyReports /></Wrap> },
          { path: 'supervisor',   element: <RequireAuth roles={['manager', 'admin']}><Wrap><SyringeSupervisor /></Wrap></RequireAuth> },
          { path: 'reports',      element: <RequireAuth roles={['manager', 'admin']}><Navigate to="/manager/day-report?line=sa" replace /></RequireAuth> },
          { path: 'monthly',      element: <RequireAuth roles={['manager', 'admin']}><Wrap><SyringeMonthly /></Wrap></RequireAuth> },
          { path: 'ai-report',    element: <RequireAuth roles={['manager', 'admin']}><Navigate to="/manager/day-report?line=sa" replace /></RequireAuth> },
        ]
      },

      // ── TPM / PM — IS PRO ──
      { path: 'tpm',            element: <RequireAuth roles={['operator', 'specialist', 'manager', 'admin']}><Wrap><TpmOperatorHome /></Wrap></RequireAuth> },
      { path: 'tpm/checklist',  element: <RequireAuth roles={['operator', 'specialist', 'manager', 'admin']}><Wrap><TpmAmChecklist /></Wrap></RequireAuth> },
      { path: 'tpm/report',     element: <RequireAuth roles={['operator', 'specialist', 'manager', 'admin']}><Wrap><TpmReportIssue /></Wrap></RequireAuth> },
      { path: 'tpm/my-issues',  element: <RequireAuth roles={['operator', 'specialist', 'manager', 'admin']}><Wrap><TpmMyIssues /></Wrap></RequireAuth> },
      { path: 'tpm/issue/:id',  element: <RequireAuth roles={['operator', 'specialist', 'manager', 'executive', 'admin']}><Wrap><TpmIssueDetail /></Wrap></RequireAuth> },
      { path: 'tpm/issues',     element: <RequireAuth roles={['specialist', 'manager', 'admin']}><Wrap><TpmSpecialistQueue /></Wrap></RequireAuth> },
      { path: 'tpm/manager',    element: <RequireAuth roles={['manager', 'admin']}><Wrap><TpmManagerDashboard /></Wrap></RequireAuth> },
      { path: 'tpm/stations',   element: <RequireAuth roles={['manager', 'admin']}><Wrap><TpmStationsAdmin /></Wrap></RequireAuth> },
      { path: 'tpm/board',      element: <RequireAuth roles={['executive', 'manager', 'admin']}><Wrap><TpmBoardView /></Wrap></RequireAuth> },
      { path: 'tpm/pm',         element: <RequireAuth roles={['specialist', 'manager', 'executive', 'admin']}><Wrap><TpmPmCards /></Wrap></RequireAuth> },
      { path: 'tpm/pm/:id',     element: <RequireAuth roles={['specialist', 'manager', 'executive', 'admin']}><Wrap><TpmPmCardDetail /></Wrap></RequireAuth> },
      { path: 'tpm/parameters', element: <RequireAuth roles={['specialist', 'manager', 'executive', 'admin']}><Wrap><TpmParameters /></Wrap></RequireAuth> },
      { path: 'tpm/parts',      element: <RequireAuth roles={['specialist', 'manager', 'executive', 'admin']}><Wrap><TpmParts /></Wrap></RequireAuth> },
      { path: 'tpm/pareto',     element: <RequireAuth roles={['specialist', 'manager', 'executive', 'admin']}><Wrap><TpmPareto /></Wrap></RequireAuth> },
      { path: 'tpm/reports',    element: <RequireAuth roles={['manager', 'executive', 'admin']}><Wrap><TpmReports /></Wrap></RequireAuth> },
      { path: 'tpm/a1tec',      element: <RequireAuth roles={['specialist', 'manager', 'executive', 'admin']}><Wrap><TpmA1tecRegistry /></Wrap></RequireAuth> },
      { path: 'tpm/a1tec/new/:issueId', element: <RequireAuth roles={['manager', 'admin']}><Wrap><TpmA1tecPackage /></Wrap></RequireAuth> },
      { path: 'tpm/station/:id', element: <RequireAuth roles={['specialist', 'manager', 'executive', 'admin']}><Wrap><TpmStationCard /></Wrap></RequireAuth> },

      // ── SPECIALIST ──
      {
        path: 'specialist',
        element: <RequireAuth roles={['specialist', 'admin']}><Wrap><SpecialistDashboard /></Wrap></RequireAuth>
      },
      {
        path: 'specialist/changes',
        element: <RequireAuth roles={['specialist', 'admin']}><Wrap><ChangeIssueLog /></Wrap></RequireAuth>
      },

      // ── ADMIN ──
      {
        path: 'admin',
        element: <RequireAuth roles="admin"><Wrap><AdminDashboard /></Wrap></RequireAuth>
      },
      {
        path: 'admin/users',
        element: <RequireAuth roles="admin"><Wrap><AdminUsers /></Wrap></RequireAuth>
      },
      {
        path: 'admin/audit',
        element: <RequireAuth roles="admin"><Wrap><AdminAudit /></Wrap></RequireAuth>
      },
      {
        path: 'admin/machines',
        element: <RequireAuth roles="admin"><Wrap><AdminMachines /></Wrap></RequireAuth>
      },
      {
        path: 'admin/targets',
        element: <RequireAuth roles="admin"><Wrap><AdminTargets /></Wrap></RequireAuth>
      },
      {
        path: 'admin/schedules',
        element: <RequireAuth roles="admin"><Wrap><AdminSchedules /></Wrap></RequireAuth>
      },
      {
        path: 'admin/reset',
        element: <RequireAuth roles="admin"><Wrap><AdminReset /></Wrap></RequireAuth>
      },
      {
        path: 'admin/syringe',
        element: <RequireAuth roles={['admin', 'manager']}><Wrap><SyringeAdmin /></Wrap></RequireAuth>
      },

      { path: 'unauthorized', element: (
        <div className="flex items-center justify-center h-64 flex-col gap-4">
          <div className="text-5xl">🚫</div>
          <h2 className="text-xl font-bold text-white">Brak uprawnień</h2>
          <p className="text-navy-300">Nie masz dostępu do tej sekcji.</p>
        </div>
      )}
    ]
  },
  { path: '*', element: <Navigate to="/" replace /> }
])

export default function AppRouter() {
  return <RouterProvider router={router} />
}
