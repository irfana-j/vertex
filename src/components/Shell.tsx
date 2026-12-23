import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import BrandMark from './BrandMark'
import SymphonyStatus from './SymphonyStatus'
import AutoSyncStatus from './AutoSyncStatus'
import CycleControl from './CycleControl'
import IdleTimeoutWarning from './IdleTimeoutWarning'
import GlobalSearch from './GlobalSearch'
import NotificationBell from './NotificationBell'
import { useAuthStore } from '../store/useAuthStore'
import { useEnvStore, ENVIRONMENTS } from '../lib/env'
import { useThemeStore } from '../lib/theme'
import { roleLabel } from '../lib/permissions'
import { resetSymphonyConnection } from '../lib/symphonyConnector'

function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" width={16} height={16} aria-hidden="true">
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.5 12H2.3M21.7 12h-2.2M6 6l1.5 1.5M16.5 16.5 18 18M18 6l-1.5 1.5M7.5 16.5 6 18" />
    </svg>
  )
}
function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" width={16} height={16} aria-hidden="true">
      <path d="M20 13.4A8.4 8.4 0 1 1 10.6 4 6.6 6.6 0 0 0 20 13.4Z" />
    </svg>
  )
}

export default function Shell({ children }: { children: ReactNode }) {
  const role = useAuthStore((s) => s.role)
  const username = useAuthStore((s) => s.username)
  const logout = useAuthStore((s) => s.logout)
  const activeEnv = useEnvStore((s) => s.activeEnv)
  const setActiveEnv = useEnvStore((s) => s.setActiveEnv)
  const themeMode = useThemeStore((s) => s.mode)
  const toggleTheme = useThemeStore((s) => s.toggle)

  // The cached Symphony bearer token belongs to whichever environment's
  // credentials it was exchanged with — never carry it across a switch.
  const switchEnv = (env: typeof activeEnv) => {
    if (env === activeEnv) return
    resetSymphonyConnection()
    setActiveEnv(env)
  }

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

        <nav className="nav">
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="dot" /> Overview
          </NavLink>
          <NavLink to="/templates" className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="dot" /> Templates
          </NavLink>
          <NavLink to="/dashboard" className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="dot" /> Regression Dashboard
          </NavLink>
          <NavLink to="/cycle-insights" className={({ isActive }) => (isActive ? 'active' : '')}>
            <span className="dot" /> Cycle Insights
          </NavLink>
          {role === 'admin' && (
            <NavLink to="/teams" className={({ isActive }) => (isActive ? 'active' : '')}>
              <span className="dot" /> Teams &amp; Groups
            </NavLink>
          )}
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
          Tracks Symphony templates for regression. Data is shared across everyone signed in to this app, per environment.
          {role === 'reader' && ' You have read-only access.'}
          {role === 'team_reader' && ' You have read-only access to your team.'}
          {(role === 'team_admin' || role === 'team_editor') && " You can only see and act on your own team's templates."}
        </div>
      </aside>

      <div className="shell-body">
        <header className="topbar">
          <div className="env-switch topbar-env" role="tablist" aria-label="Environment">
            {ENVIRONMENTS.map((e) => (
              <button
                key={e.id}
                type="button"
                role="tab"
                aria-selected={e.id === activeEnv}
                className={`env-${e.id}${e.id === activeEnv ? ' active' : ''}`}
                onClick={() => switchEnv(e.id)}
              >
                {e.label}
              </button>
            ))}
          </div>

          <GlobalSearch />

          <div className="topbar-actions">
            <NotificationBell />
            <button
              type="button"
              className="icon-btn"
              onClick={toggleTheme}
              aria-label={themeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={themeMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {themeMode === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
            <div className="topbar-account">
              <span>
                Signed in as <b>{username}</b> ({roleLabel(role)})
              </span>
              <button className="btn small" onClick={() => logout()}>
                Log out
              </button>
            </div>
          </div>
        </header>

        <main className="main">{children}</main>
      </div>
    </div>
  )
}
