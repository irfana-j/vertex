import { useEffect, useMemo, useState } from 'react'
import { fetchAuditLog } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { useAuthStore } from '../store/useAuthStore'
import { isTeamScopedRole } from '../lib/permissions'
import type { AuditLogEntry } from '../types'
import { ENVIRONMENTS } from '../lib/env'

function envLabel(env: AuditLogEntry['env']): string | null {
  return ENVIRONMENTS.find((e) => e.id === env)?.label ?? null
}

// Human-readable label for each action auditDiff.ts/index.ts can emit on
// the server — see server/src/auditDiff.ts for exactly what's audited and
// why some things (run results, lastSyncedAt, ticket fields) deliberately
// aren't.
const ACTION_LABELS: Record<string, string> = {
  login: 'Logged in',
  login_failed: 'Failed login attempt',
  logout: 'Logged out',
  sso_login: 'Signed in via Microsoft SSO',
  user_create: 'Created user',
  user_update: 'Updated user',
  user_delete: 'Deleted user',
  team_create: 'Created team',
  team_delete: 'Deleted team',
  team_rename: 'Renamed team',
  team_budget_change: 'Changed regression window',
  group_create: 'Created regression group',
  group_delete: 'Deleted regression group',
  group_rename: 'Renamed regression group',
  group_membership_change: 'Changed group membership',
  template_track: 'Started tracking template',
  template_untrack: 'Stopped tracking template',
  template_reassign_team: 'Reassigned template to another team',
  cycle_start: 'Started a new regression cycle',
  ticket_raise: 'Raised a ticket',
  ticket_comment: 'Posted a follow-up comment',
}

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action
}

// A handful of broad buckets for the filter dropdown — same groupings the
// action labels above fall into, not every individual action.
const ACTION_GROUPS: { label: string; actions: string[] }[] = [
  { label: 'Sign-in', actions: ['login', 'login_failed', 'logout', 'sso_login'] },
  { label: 'Users', actions: ['user_create', 'user_update', 'user_delete'] },
  { label: 'Teams', actions: ['team_create', 'team_delete', 'team_rename', 'team_budget_change'] },
  { label: 'Groups', actions: ['group_create', 'group_delete', 'group_rename', 'group_membership_change'] },
  { label: 'Templates', actions: ['template_track', 'template_untrack', 'template_reassign_team'] },
  { label: 'Cycles', actions: ['cycle_start'] },
  { label: 'Tickets', actions: ['ticket_raise', 'ticket_comment'] },
]

export default function ActivityLogPage() {
  const role = useAuthStore((s) => s.role)
  const [entries, setEntries] = useState<AuditLogEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [group, setGroup] = useState('all')

  const load = () => {
    setLoading(true)
    setError(null)
    fetchAuditLog()
      .then(setEntries)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    load()
  }, [])

  const filtered = useMemo(() => {
    if (!entries) return []
    const groupActions = group === 'all' ? null : new Set(ACTION_GROUPS.find((g) => g.label === group)?.actions ?? [])
    const q = search.trim().toLowerCase()
    return entries.filter((e) => {
      if (groupActions && !groupActions.has(e.action)) return false
      if (!q) return true
      return (
        e.actorUsername.toLowerCase().includes(q) ||
        actionLabel(e.action).toLowerCase().includes(q) ||
        (e.targetLabel ?? '').toLowerCase().includes(q) ||
        (e.details ?? '').toLowerCase().includes(q)
      )
    })
  }, [entries, search, group])

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Activity Log</h1>
          <p>
            Who did what, when — sign-ins, user management, team/group/template changes, cycle starts, and ticket actions.
            {isTeamScopedRole(role) && " You're seeing activity for your own team(s), plus your own sign-in history."}
          </p>
        </div>
        <button className="btn small" onClick={load} disabled={loading}>
          <span className={`sync-icon${loading ? ' spinning' : ''}`}>⟳</span> {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="card panel">
        <div className="form-grid" style={{ gridTemplateColumns: '2fr 1fr', marginBottom: 14 }}>
          <div className="field">
            <label>Search</label>
            <input className="ctrl" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Actor, action, target, details…" />
          </div>
          <div className="field">
            <label>Category</label>
            <select className="ctrl" value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="all">All activity</option>
              {ACTION_GROUPS.map((g) => (
                <option key={g.label} value={g.label}>
                  {g.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error && <div className="empty-state" style={{ color: 'var(--critical)' }}>{error}</div>}
        {!error && entries === null && <div className="empty-state">Loading…</div>}
        {!error && entries !== null && filtered.length === 0 && <div className="empty-state">No activity found.</div>}

        {!error && filtered.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Environment</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.id}>
                    <td style={{ whiteSpace: 'nowrap', color: 'var(--text-muted)' }}>{formatDateTime(e.at)}</td>
                    <td style={{ fontWeight: 600 }}>{e.actorUsername}</td>
                    <td>{actionLabel(e.action)}</td>
                    <td>{e.targetLabel ?? <span style={{ color: 'var(--text-faint)' }}>—</span>}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{envLabel(e.env) ?? <span style={{ color: 'var(--text-faint)' }}>—</span>}</td>
                    <td style={{ color: 'var(--text-muted)', fontSize: 12.5 }}>{e.details ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
