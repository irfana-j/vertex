import type { AuditLogEntry } from '../types'
import { ENVIRONMENTS } from './env'

// Human-readable label for each action auditDiff.ts/index.ts can emit on
// the server — see server/src/auditDiff.ts for exactly what's audited and
// why some things (run results, lastSyncedAt, ticket fields) deliberately
// aren't. Shared by ActivityLogPage and the Overview page's recent-activity
// feed/NotificationBell so the wording never drifts between them.
export const ACTION_LABELS: Record<string, string> = {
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
  ticket_status_change: 'Changed ticket status',
  ticket_assignee_change: 'Ticket picked up',
}

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action
}

// A handful of broad buckets for the filter dropdown — same groupings the
// action labels above fall into, not every individual action.
export const ACTION_GROUPS: { label: string; actions: string[] }[] = [
  { label: 'Sign-in', actions: ['login', 'login_failed', 'logout', 'sso_login'] },
  { label: 'Users', actions: ['user_create', 'user_update', 'user_delete'] },
  { label: 'Teams', actions: ['team_create', 'team_delete', 'team_rename', 'team_budget_change'] },
  { label: 'Groups', actions: ['group_create', 'group_delete', 'group_rename', 'group_membership_change'] },
  { label: 'Templates', actions: ['template_track', 'template_untrack', 'template_reassign_team'] },
  { label: 'Cycles', actions: ['cycle_start'] },
  { label: 'Tickets', actions: ['ticket_raise', 'ticket_comment', 'ticket_status_change', 'ticket_assignee_change'] },
]

export function envLabel(env: AuditLogEntry['env']): string | null {
  return ENVIRONMENTS.find((e) => e.id === env)?.label ?? null
}
