// Turns a before/after AppState pair (see db.ts) into a list of audit-log
// events — called once per successful PUT /api/state (see index.ts).
//
// Deliberately narrow: only structural/configuration changes are audited
// (teams, groups, which team a template belongs to, cycle lifecycle), plus
// a ticket's status/assignee (see below). Run history, node results and
// lastSyncedAt are NOT diffed here — every set() in the client store fires
// its own PUT /api/state (including the 10-minute background auto-sync of
// Symphony data), so diffing anything that changes on a routine poll would
// flood the audit log with noise instead of surfacing the handful of
// admin/governance actions an audit trail actually exists for. Tickets
// don't have that problem: nothing polls a ticket's board state on a
// timer in this app — status only changes by hand (the status dropdown)
// or when someone clicks "Sync [all] from board" — so diffing status and
// assignee is safe and catches both without needing its own dedicated
// route. Ticket creation/follow-up are logged separately, at the Azure
// DevOps routes themselves (see azureDevOps.ts via index.ts) — they're
// real actions with their own API call, not something this diff would
// catch reliably anyway (a raised ticket's fields arrive already-formed).

interface MinimalTicket {
  id: string
  ticketId?: string
  status?: string
  assignee?: string
  [key: string]: unknown
}
interface MinimalTemplate {
  id: string
  symphonyTemplateName?: string
  teamId?: string | null
  tickets?: MinimalTicket[]
  [key: string]: unknown
}
interface MinimalTeam {
  id: string
  name?: string
  regressionBudgetDays?: number | null
  [key: string]: unknown
}
interface MinimalGroup {
  id: string
  name?: string
  templateIds?: string[]
  [key: string]: unknown
}
interface MinimalCycle {
  id: string
  label?: string
  [key: string]: unknown
}
interface MinimalState {
  templates?: unknown[]
  teams?: unknown[]
  groups?: unknown[]
  cycles?: unknown[]
  activeCycleId?: string | null
}

export interface AuditDiffEvent {
  action: string
  targetType: string
  targetId: string | null
  targetLabel: string | null
  // Which team(s) this event concerns, for scoping a team-scoped account's
  // activity view (see rbac.ts's scopeAuditForUser) — not who performed it,
  // that's the actor recorded alongside this in index.ts.
  teamIds: string[]
  details: string | null
}

function formatBudget(days: number | null): string {
  return days === null ? 'no deadline' : `${days} day${days === 1 ? '' : 's'}`
}

export function diffStateForAudit(current: MinimalState, next: MinimalState): AuditDiffEvent[] {
  const events: AuditDiffEvent[] = []

  const curTeams = (current.teams || []) as MinimalTeam[]
  const nextTeams = (next.teams || []) as MinimalTeam[]
  const curTeamsById = new Map(curTeams.map((t) => [t.id, t]))
  const nextTeamsById = new Map(nextTeams.map((t) => [t.id, t]))

  for (const t of nextTeams) {
    if (!curTeamsById.has(t.id)) {
      events.push({ action: 'team_create', targetType: 'team', targetId: t.id, targetLabel: t.name ?? t.id, teamIds: [t.id], details: null })
    }
  }
  for (const t of curTeams) {
    if (!nextTeamsById.has(t.id)) {
      events.push({ action: 'team_delete', targetType: 'team', targetId: t.id, targetLabel: t.name ?? t.id, teamIds: [t.id], details: null })
    }
  }
  for (const t of nextTeams) {
    const prev = curTeamsById.get(t.id)
    if (!prev) continue
    if (prev.name !== t.name) {
      events.push({ action: 'team_rename', targetType: 'team', targetId: t.id, targetLabel: t.name ?? t.id, teamIds: [t.id], details: `"${prev.name}" → "${t.name}"` })
    }
    const prevBudget = prev.regressionBudgetDays ?? null
    const nextBudget = t.regressionBudgetDays ?? null
    if (prevBudget !== nextBudget) {
      events.push({
        action: 'team_budget_change',
        targetType: 'team',
        targetId: t.id,
        targetLabel: t.name ?? t.id,
        teamIds: [t.id],
        details: `Regression window: ${formatBudget(prevBudget)} → ${formatBudget(nextBudget)}`,
      })
    }
  }

  const curGroups = (current.groups || []) as MinimalGroup[]
  const nextGroups = (next.groups || []) as MinimalGroup[]
  const curGroupsById = new Map(curGroups.map((g) => [g.id, g]))
  const nextGroupsById = new Map(nextGroups.map((g) => [g.id, g]))

  for (const g of nextGroups) {
    if (!curGroupsById.has(g.id)) {
      events.push({ action: 'group_create', targetType: 'group', targetId: g.id, targetLabel: g.name ?? g.id, teamIds: [], details: null })
    }
  }
  for (const g of curGroups) {
    if (!nextGroupsById.has(g.id)) {
      events.push({ action: 'group_delete', targetType: 'group', targetId: g.id, targetLabel: g.name ?? g.id, teamIds: [], details: null })
    }
  }
  for (const g of nextGroups) {
    const prev = curGroupsById.get(g.id)
    if (!prev) continue
    if (prev.name !== g.name) {
      events.push({ action: 'group_rename', targetType: 'group', targetId: g.id, targetLabel: g.name ?? g.id, teamIds: [], details: `"${prev.name}" → "${g.name}"` })
    }
    const prevIds = new Set(prev.templateIds || [])
    const nextIds = new Set(g.templateIds || [])
    const unchanged = prevIds.size === nextIds.size && [...prevIds].every((id) => nextIds.has(id))
    if (!unchanged) {
      events.push({
        action: 'group_membership_change',
        targetType: 'group',
        targetId: g.id,
        targetLabel: g.name ?? g.id,
        teamIds: [],
        details: `${nextIds.size} template${nextIds.size === 1 ? '' : 's'} now in this group (was ${prevIds.size})`,
      })
    }
  }

  const curTemplates = (current.templates || []) as MinimalTemplate[]
  const nextTemplates = (next.templates || []) as MinimalTemplate[]
  const curTplById = new Map(curTemplates.map((t) => [t.id, t]))
  const nextTplById = new Map(nextTemplates.map((t) => [t.id, t]))
  const teamName = (id: string | null | undefined) => (id ? (nextTeamsById.get(id)?.name ?? id) : 'No team')

  for (const t of nextTemplates) {
    if (!curTplById.has(t.id)) {
      events.push({
        action: 'template_track',
        targetType: 'template',
        targetId: t.id,
        targetLabel: t.symphonyTemplateName ?? t.id,
        teamIds: t.teamId ? [t.teamId] : [],
        details: null,
      })
    }
  }
  for (const t of curTemplates) {
    if (!nextTplById.has(t.id)) {
      events.push({
        action: 'template_untrack',
        targetType: 'template',
        targetId: t.id,
        targetLabel: t.symphonyTemplateName ?? t.id,
        teamIds: t.teamId ? [t.teamId] : [],
        details: null,
      })
    }
  }
  for (const t of nextTemplates) {
    const prev = curTplById.get(t.id)
    if (!prev) continue
    const prevTeamId = prev.teamId ?? null
    const nextTeamId = t.teamId ?? null
    if (prevTeamId !== nextTeamId) {
      events.push({
        action: 'template_reassign_team',
        targetType: 'template',
        targetId: t.id,
        targetLabel: t.symphonyTemplateName ?? t.id,
        teamIds: [prevTeamId, nextTeamId].filter((id): id is string => Boolean(id)),
        details: `${teamName(prevTeamId)} → ${teamName(nextTeamId)}`,
      })
    }

    // Diff this template's own tickets — skip one missing from `prev`
    // entirely; that's a brand-new ticket, already logged as ticket_raise
    // at the Azure DevOps route itself, not something to double-log here.
    const prevTicketsById = new Map((prev.tickets || []).map((tk) => [tk.id, tk]))
    for (const tk of t.tickets || []) {
      const prevTicket = prevTicketsById.get(tk.id)
      if (!prevTicket) continue
      const label = tk.ticketId || tk.id
      if (prevTicket.status !== tk.status) {
        events.push({
          action: 'ticket_status_change',
          targetType: 'ticket',
          targetId: tk.id,
          targetLabel: label,
          teamIds: t.teamId ? [t.teamId] : [],
          details: `${prevTicket.status ?? 'Open'} → ${tk.status}`,
        })
      }
      const prevAssignee = prevTicket.assignee || ''
      const nextAssignee = tk.assignee || ''
      if (prevAssignee !== nextAssignee && nextAssignee) {
        events.push({
          action: 'ticket_assignee_change',
          targetType: 'ticket',
          targetId: tk.id,
          targetLabel: label,
          teamIds: t.teamId ? [t.teamId] : [],
          details: prevAssignee ? `${prevAssignee} → ${nextAssignee}` : `Picked up by ${nextAssignee}`,
        })
      }
    }
  }

  // A new active cycle means startNewCycle() ran — it closes the previous
  // one in the same stroke, so this is one combined event, not two.
  const prevActive = current.activeCycleId ?? null
  const nextActive = next.activeCycleId ?? null
  if (prevActive !== nextActive && nextActive) {
    const nextCycles = (next.cycles || []) as MinimalCycle[]
    const newCycle = nextCycles.find((c) => c.id === nextActive)
    events.push({
      action: 'cycle_start',
      targetType: 'cycle',
      targetId: nextActive,
      targetLabel: newCycle?.label ?? nextActive,
      teamIds: [],
      details: null,
    })
  }

  return events
}
