import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import LoginScreen from './components/LoginScreen'
import Shell from './components/Shell'
import { useStore, onHydrationError } from './store/useStore'
import { useAuthStore } from './store/useAuthStore'
import { useEnvStore } from './lib/env'
import { markTabAuthenticated } from './lib/authTabFlag'

const AUTO_SYNC_INTERVAL_MS = 10 * 60 * 1000
// Matches the 15-minute poll the reference Azure DevOps sync logic uses —
// a ticket's board status (and the auto-close-on-terminal-state it drives)
// refreshes on its own instead of only on a manual "Sync" click.
const TICKET_SYNC_INTERVAL_MS = 15 * 60 * 1000
// A read-only viewer never writes back to the backend, so it has no other
// way to see what an admin's browser just synced — this just re-pulls the
// shared state on a shorter interval instead.
const VIEWER_REFRESH_INTERVAL_MS = 60 * 1000

// Each page is its own chunk, fetched on first visit rather than bundled
// into the one eagerly-loaded main chunk — the login/overview path no
// longer pays for e.g. the Dashboard's SVG trend chart or the Settings
// page's Azure DevOps integration form before either is ever opened.
const OverviewPage = lazy(() => import('./pages/OverviewPage'))
const TemplatesListPage = lazy(() => import('./pages/TemplatesListPage'))
const TemplateBuilderPage = lazy(() => import('./pages/TemplateBuilderPage'))
const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const CycleInsightsPage = lazy(() => import('./pages/CycleInsightsPage'))
const TeamsGroupsPage = lazy(() => import('./pages/TeamsGroupsPage'))
const ActivityLogPage = lazy(() => import('./pages/ActivityLogPage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))

function FullScreenMessage({ text }: { text: string }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
      {text}
    </div>
  )
}

// Suspense fallback for a lazy-loaded page chunk — sized to the content
// area it renders inside (Shell's <main>), not the whole viewport like
// FullScreenMessage above (which only ever appears before Shell itself
// does, pre-login/pre-hydration).
function PageLoadingMessage() {
  return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)' }}>Loading…</div>
}

export default function App() {
  const authStatus = useAuthStore((s) => s.status)
  const role = useAuthStore((s) => s.role)
  const bootstrapSession = useAuthStore((s) => s.bootstrapSession)
  const checkSession = useAuthStore((s) => s.checkSession)
  const sessionCheckFailed = useAuthStore((s) => s.sessionCheckFailed)
  const activeEnv = useEnvStore((s) => s.activeEnv)
  const syncAllTemplates = useStore((s) => s.syncAllTemplates)
  const syncAllTicketsFromBoard = useStore((s) => s.syncAllTicketsFromBoard)
  const startNewCycle = useStore((s) => s.startNewCycle)
  const cycleCount = useStore((s) => s.cycles.length)
  const [hydrated, setHydrated] = useState(false)
  const [hydrationError, setHydrationError] = useState<string | null>(null)
  // Only the very first hydration attempt after login should block the
  // whole screen on failure — the viewer's periodic 60s background refresh
  // (src/App.tsx below) uses this same rehydrate() mechanism, and a
  // transient blip there shouldn't yank an already-working session back to
  // an error screen (zustand already leaves last-known-good state in place
  // on a failed rehydrate, so there's nothing to fix there).
  const hydratedOnceRef = useRef(false)

  useEffect(() => {
    // The SSO callback redirects here with ?sso=1 after a real sign-in in
    // this tab — mark it before bootstrapSession() reads the flag, then
    // drop the param so it doesn't linger in the URL/history.
    const params = new URLSearchParams(window.location.search)
    if (params.get('sso') === '1') {
      markTabAuthenticated()
      params.delete('sso')
      const qs = params.toString()
      window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''))
    }
    bootstrapSession()
  }, [bootstrapSession])

  // The store's backend-backed persist is deliberately not hydrated until
  // we know a session exists (an unauthenticated GET /api/state 401s) —
  // kick it off here, right after login, instead of at module load.
  // Also re-runs on activeEnv changing: switching the QA-V1/QA-V2 toggle is
  // a full workspace swap (see src/lib/env.ts), so it goes through this
  // exact same "show loading, rehydrate, handle failure" flow as a fresh
  // login rather than needing its own separate state machine.
  useEffect(() => {
    if (authStatus !== 'authenticated') return
    setHydrated(false)
    setHydrationError(null)
    hydratedOnceRef.current = false
    const unsubFinish = useStore.persist.onFinishHydration(() => {
      hydratedOnceRef.current = true
      setHydrated(true)
      setHydrationError(null)
    })
    const unsubError = onHydrationError((message) => {
      if (!message) return
      if (hydratedOnceRef.current) {
        console.error('Background state refresh failed:', message)
        return
      }
      setHydrationError(message)
    })
    useStore.persist.rehydrate()
    return () => {
      unsubFinish()
      unsubError()
    }
  }, [authStatus, activeEnv])

  const retryHydration = () => {
    setHydrationError(null)
    useStore.persist.rehydrate()
  }

  // First-ever login against a brand-new backend has no cycle yet — give it
  // one so the rest of the app (which assumes an active cycle) has
  // somewhere to attach new runs and tickets to.
  useEffect(() => {
    if (!hydrated || role !== 'admin' || cycleCount > 0) return
    startNewCycle()
  }, [hydrated, role, cycleCount, startNewCycle])

  // Any write-capable role: admin (everything) or team_admin/team_editor
  // (their own team's templates only — syncAllTemplates() naturally only
  // ever sees those, since a team-scoped account's store only ever holds
  // its own team's slice to begin with, filtered server-side). A read-only
  // role's sync would just get rejected trying to save back to the backend.
  const canSync = role === 'admin' || role === 'team_admin' || role === 'team_editor'
  // Pure read-only roles (reader / team_reader) have no sync of their own to
  // drive fresh data in — this just re-pulls the shared state on a shorter
  // interval instead, same reasoning the comment below always had.
  const isReadOnly = role === 'reader' || role === 'team_reader'

  // Background auto-sync — every tracked template's job results refresh on
  // their own every 10 minutes, not just when someone happens to open that
  // template's page and click Sync.
  useEffect(() => {
    if (!hydrated || !canSync) return
    const id = setInterval(() => {
      syncAllTemplates()
    }, AUTO_SYNC_INTERVAL_MS)
    return () => clearInterval(id)
  }, [hydrated, canSync, syncAllTemplates])

  useEffect(() => {
    if (!hydrated || !canSync) return
    const id = setInterval(() => {
      syncAllTicketsFromBoard()
    }, TICKET_SYNC_INTERVAL_MS)
    return () => clearInterval(id)
  }, [hydrated, canSync, syncAllTicketsFromBoard])

  // A read-only viewer never writes back to the backend, so it has no other
  // way to see what an admin's (or a team editor's) browser just synced —
  // this just re-pulls the shared state on a shorter interval instead.
  useEffect(() => {
    if (!hydrated || !isReadOnly) return
    const id = setInterval(() => {
      useStore.persist.rehydrate()
    }, VIEWER_REFRESH_INTERVAL_MS)
    return () => clearInterval(id)
  }, [hydrated, isReadOnly])

  if (authStatus === 'checking' && sessionCheckFailed) {
    return (
      <div className="hydration-error">
        <p>Couldn't reach the server to check your session.</p>
        <button className="btn" onClick={checkSession}>
          Retry
        </button>
      </div>
    )
  }
  if (authStatus === 'checking') return <FullScreenMessage text="Loading…" />
  if (authStatus === 'anonymous') return <LoginScreen />
  if (hydrationError) {
    return (
      <div className="hydration-error">
        <p>Couldn't load regression data: {hydrationError}</p>
        <button className="btn" onClick={retryHydration}>
          Retry
        </button>
      </div>
    )
  }
  if (!hydrated) return <FullScreenMessage text="Loading regression data…" />

  return (
    <Shell>
      <Suspense fallback={<PageLoadingMessage />}>
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/templates" element={<TemplatesListPage />} />
          <Route path="/templates/:id" element={<TemplateBuilderPage />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/cycle-insights" element={<CycleInsightsPage />} />
          {role === 'admin' && <Route path="/teams" element={<TeamsGroupsPage />} />}
          <Route path="/activity" element={<ActivityLogPage />} />
          {role === 'admin' && <Route path="/settings" element={<SettingsPage />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Shell>
  )
}
