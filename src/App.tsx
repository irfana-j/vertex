import { useEffect, useRef, useState } from 'react'
import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import TemplatesListPage from './pages/TemplatesListPage'
import TemplateBuilderPage from './pages/TemplateBuilderPage'
import DashboardPage from './pages/DashboardPage'
import CycleControl from './components/CycleControl'
import SymphonyStatus from './components/SymphonyStatus'
import AutoSyncStatus from './components/AutoSyncStatus'
import LoginScreen from './components/LoginScreen'
import BrandMark from './components/BrandMark'
import IdleTimeoutWarning from './components/IdleTimeoutWarning'
import SettingsPage from './pages/SettingsPage'
import ActivityLogPage from './pages/ActivityLogPage'
import { useStore, onHydrationError } from './store/useStore'
import { useAuthStore } from './store/useAuthStore'
import { roleLabel } from './lib/permissions'
import { ENVIRONMENTS, useEnvStore } from './lib/env'
import { resetSymphonyConnection } from './lib/symphonyConnector'

const AUTO_SYNC_INTERVAL_MS = 10 * 60 * 1000
// Matches the 15-minute poll the reference Azure DevOps sync logic uses —
// a ticket's board status (and the auto-close-on-terminal-state it drives)
// refreshes on its own instead of only on a manual "Sync" click.
const TICKET_SYNC_INTERVAL_MS = 15 * 60 * 1000
// A read-only viewer never writes back to the backend, so it has no other
// way to see what an admin's browser just synced — this just re-pulls the
// shared state on a shorter interval instead.
const VIEWER_REFRESH_INTERVAL_MS = 60 * 1000

function FullScreenMessage({ text }: { text: string }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
      {text}
    </div>
  )
}

export default function App() {
  const authStatus = useAuthStore((s) => s.status)
  const role = useAuthStore((s) => s.role)
  const username = useAuthStore((s) => s.username)
  const checkSession = useAuthStore((s) => s.checkSession)
  const sessionCheckFailed = useAuthStore((s) => s.sessionCheckFailed)
  const logout = useAuthStore((s) => s.logout)
  const activeEnv = useEnvStore((s) => s.activeEnv)
  const setActiveEnv = useEnvStore((s) => s.setActiveEnv)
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
    checkSession()
  }, [checkSession])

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

  // The cached Symphony bearer token belongs to whichever environment's
  // credentials it was exchanged with — never carry it across a switch.
  const switchEnv = (env: typeof activeEnv) => {
    if (env === activeEnv) return
    resetSymphonyConnection()
    setActiveEnv(env)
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
    <div className="shell">
      <IdleTimeoutWarning />
      <aside className="sidebar">
        <div className="brand">
          <BrandMark className="mark" />
          <span className="name">
            Vertex
            <small>Regression Studio</small>
          </span>
        </div>
        <div className="env-switch" role="tablist" aria-label="Environment">
          {ENVIRONMENTS.map((e) => (
            <button
              key={e.id}
              type="button"
              role="tab"
              aria-selected={e.id === activeEnv}
              className={e.id === activeEnv ? 'active' : ''}
              onClick={() => switchEnv(e.id)}
            >
              {e.label}
            </button>
          ))}
        </div>

        <nav className="nav">
          <NavLink to="/templates" className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="dot" /> Templates
          </NavLink>
          <NavLink to="/dashboard" className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="dot" /> Regression Dashboard
          </NavLink>
          <NavLink to="/activity" className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="dot" /> Activity Log
          </NavLink>
          {role === 'admin' && (
            <NavLink to="/settings" className={({ isActive }) => (isActive ? 'active' : '')}>
              <span className="dot" /> Settings
            </NavLink>
          )}
        </nav>

        <SymphonyStatus />
        <AutoSyncStatus />
        <CycleControl />

        <div className="sidebar-foot">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
            <span>
              Signed in as <b>{username}</b> ({roleLabel(role)})
            </span>
            <button className="btn small" onClick={() => logout()}>
              Log out
            </button>
          </div>
          Tracks Symphony templates for regression. Data is shared across everyone signed in to this app, per environment.
          {role === 'reader' && ' You have read-only access.'}
          {role === 'team_reader' && ' You have read-only access to your team.'}
          {(role === 'team_admin' || role === 'team_editor') && " You can only see and act on your own team's templates."}
        </div>
      </aside>

      <Routes>
        <Route path="/" element={<Navigate to="/templates" replace />} />
        <Route path="/templates" element={<TemplatesListPage />} />
        <Route path="/templates/:id" element={<TemplateBuilderPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/activity" element={<ActivityLogPage />} />
        {role === 'admin' && <Route path="/settings" element={<SettingsPage />} />}
        <Route path="*" element={<Navigate to="/templates" replace />} />
      </Routes>
    </div>
  )
}
