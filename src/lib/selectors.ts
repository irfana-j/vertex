import type {
  CycleBrightSpotEntry,
  CycleComparisonRow,
  CycleLagEntry,
  CycleRecommendation,
  CycleTrendPoint,
  Cycle,
  DashboardRow,
  DashboardSummary,
  DisplayStatus,
  FlowNode,
  GroupDashboard,
  NodeFailureInsight,
  NodeResult,
  RegressionGroup,
  RegressionStage,
  Run,
  Team,
  TeamTicketSlaInsight,
  Template,
  TemplateMeta,
  Ticket,
  TicketPickupStats,
  TicketResolutionStats,
  TicketWithTemplate,
  TicketWorkloadEntry,
} from '../types'

const STALE_DAYS = 5
const day = 86400000

export function getRegressionNode(template: Template): FlowNode | null {
  return template.nodes.find((n) => n.type === 'regressionInfo') || null
}

// A "scenario" node is any node Symphony flags as one — an actual
// provisioning step, not setup/config. This is what "number of nodes
// ran / total nodes" progress counts, and it isn't tied to any one node
// "type" string, since Symphony can introduce new operation kinds without
// this app needing to know about them.
export function getScenarioNodes(template: Template): FlowNode[] {
  return template.nodes.filter((n) => n.data?.isScenario)
}

// Grouping (cloud, or a project) is Symphony's call, not inferred here. Only
// used for in-app display (GlobalSearch, etc.) — NOT for a ticket's "Group:"
// field, since Symphony itself often has no real value here and reports it
// back as the literal string "Unknown", which isn't actionable for triage.
// See getTemplateRegressionGroups below for the group a ticket should show.
export function getTemplateGroup(template: Template): string {
  return template.symphonyGroup || 'Ungrouped'
}

// Which of THIS app's own Regression Groups (the ones managed on the Teams
// & Groups page, same ones the Dashboard's "Group rollup" cards show) a
// template belongs to — unlike symphonyGroup above, this is something a
// team actually controls and keeps accurate, so it's what a raised
// ticket's "Group:" field should show. A template can sit in more than one
// group; join every match rather than picking just one.
export function getTemplateRegressionGroups(groups: RegressionGroup[], templateId: string): string {
  const names = groups.filter((g) => g.templateIds.includes(templateId)).map((g) => g.name)
  return names.length ? names.join(', ') : 'Ungrouped'
}

export function getTemplateMeta(template: Template): TemplateMeta {
  const info = getRegressionNode(template)
  return {
    // Owner comes from Symphony, same as the template's name and group —
    // this app doesn't assign ownership, it just reflects it.
    owner: template.symphonyOwner || 'Unassigned',
    enabled: info?.data.enabled ?? true,
    labels: info?.data.labels || [],
  }
}

// A template only counts toward the regression dashboard once it has a
// Template Info node, that node's "Enabled for regression" toggle is
// on, AND its labels include "Regression" — the same label the node
// carries by default. Without all three, an in-progress or throwaway
// template would silently skew the group/use-case percentages.
export function isRegressionTemplate(template: Template): boolean {
  const info = getRegressionNode(template)
  if (!info || info.data.enabled === false) return false
  return (info.data.labels || []).some((l) => l.trim().toLowerCase() === 'regression')
}

// ---- cycle-scoped run helpers ----
// "Current regression period" means: only runs stamped with the active
// cycle's id count toward this template's status and node coverage. A
// template that passed last cycle but hasn't synced a job this cycle
// shows its nodes as not-yet-run, not as still-passing leftover state.

export function getRunsInCycle(template: Template, cycleId: string): Run[] {
  return (template.runHistory || []).filter((r) => r.cycleId === cycleId)
}

// startNewCycle() always stamps the outgoing cycle's closedAt with the same
// moment the new cycle's startedAt is set, so cycles form one contiguous
// timeline with no gaps — every instant after the first cycle began falls
// inside exactly one cycle's [startedAt, closedAt) window. Used to derive a
// run's cycle from when the job actually finished, instead of whichever
// cycle happened to be active the first time this app noticed that job
// (which could be well before it actually completed, if it was still
// Awaiting/Planned/On Hold at the time).
export function resolveCycleForTimestamp(cycles: Cycle[], timestamp: number): string {
  const sorted = [...cycles].sort((a, b) => a.startedAt - b.startedAt)
  const match = sorted.find((c) => timestamp >= c.startedAt && (c.closedAt === null || timestamp < c.closedAt))
  // A timestamp from before the very first cycle existed (seed/import data,
  // or clock skew) has no real window to belong to — fall back to the
  // earliest cycle rather than leaving it unassigned.
  return match?.id ?? sorted[0]?.id ?? ''
}

// A template only counts as "run" this cycle once EVERY one of its scenario
// nodes has actually been reached — Finished, Failed, or On Hold (see
// mapSymphonyNodeStatus's pass/fail/hold) — not merely because some job
// record exists for this cycle. Symphony can stamp a job "Failed" overall
// while its individual nodes are still sitting at Planned/Awaiting/Approved;
// until every node gets past that, the template hasn't finished attempting
// this cycle yet, so counting it as "run" would be misleading (and a 0/N
// node-progress bar needs to agree with this, not contradict it).
export function wasExecutedInCycle(template: Template, cycleId: string): boolean {
  const scenarioNodes = getScenarioNodes(template)
  if (!scenarioNodes.length) return false
  const executedIds = getExecutedScenarioNodeIds(template, cycleId)
  return scenarioNodes.every((n) => executedIds.has(n.id))
}

// The chronologically latest run in this cycle, by the job's own finish
// timestamp — NOT just the last element of runHistory. Sync can add or
// update runs out of timestamp order (a backfilled older job synced after
// a newer one, a re-synced still-running job updated in place), so array
// position alone isn't reliable evidence of which run is actually latest.
export function getLastRun(template: Template, cycleId: string): Run | null {
  const runs = getRunsInCycle(template, cycleId)
  if (!runs.length) return null
  return runs.reduce((latest, r) => (r.timestamp > latest.timestamp ? r : latest), runs[0])
}

// Normalizes Symphony's raw per-job overallStatus text — which can be
// nearly anything ("On Hold", "Running", "Approved", a literal "Unknown",
// etc., see symphonyConnector.ts) — into the only states the UI actually
// means to distinguish. Collapsing every non-Success/Failed raw status
// into "Not Run" used to hide that a job really did run this cycle (just
// hasn't reached a terminal outcome yet); collapsing it into "Failed" used
// to invent failures that never happened. "In Progress" says neither.
export function getStatus(template: Template, cycleId: string): DisplayStatus {
  const last = getLastRun(template, cycleId)
  if (!last) return 'Not Run'
  if (last.overallStatus === 'Success') return 'Success'
  if (last.overallStatus === 'Failed') return 'Failed'
  return 'In Progress'
}

export function getFailureReason(template: Template, cycleId: string): string | null {
  const last = getLastRun(template, cycleId)
  return last?.failureReason || null
}

// Every node id the template's LATEST job this cycle actually reached —
// not a union across every job synced this cycle. Merging across jobs used
// to let a node a re-run never got back to (because it failed earlier in
// the chain, or the template changed) keep showing its pass from an older
// job — quietly hiding a real regression behind stale data. The latest job
// is the true current state of this template; an older job's results stop
// counting the moment a newer one exists, exactly the way Symphony's own
// "latest run" already works.
export function getExecutedScenarioNodeIds(template: Template, cycleId: string): Set<string> {
  // Only count ids that are actually scenario nodes — a job's results can
  // include config nodes too (e.g. "Global variables" reaching "Finished"),
  // which aren't part of node-weighted progress and would otherwise inflate
  // the count past the template's own scenario node total.
  const scenarioIds = new Set(getScenarioNodes(template).map((n) => n.id))
  const ids = new Set<string>()
  const last = getLastRun(template, cycleId)
  Object.keys(last?.results || {}).forEach((nodeId) => {
    if (scenarioIds.has(nodeId)) ids.add(nodeId)
  })
  return ids
}

// Per-node pass/fail from the latest job this cycle ONLY — see
// getExecutedScenarioNodeIds above for why this isn't a merge across every
// run in the cycle anymore.
export function getNodeResultsInCycle(template: Template, cycleId: string): Record<string, NodeResult> {
  return getLastRun(template, cycleId)?.results || {}
}

// The single most recent job for this template, regardless of cycle —
// what "latest job details" means: the one Symphony most recently ran,
// whether or not it happened in the cycle you're currently looking at.
export function getLatestRunOverall(template: Template): Run | null {
  const runs = template.runHistory || []
  if (!runs.length) return null
  return [...runs].sort((a, b) => b.timestamp - a.timestamp)[0]
}

// The most recent job's per-node results, keyed by node id — used to show
// each node's latest pass/fail (and failure log) on the canvas itself.
export function getLatestNodeResults(template: Template): Record<string, NodeResult> {
  const runs = template.runHistory || []
  return runs.length ? runs[runs.length - 1].results || {} : {}
}

// Flakiness is a property of the template's behaviour over time, not of
// one cycle, so it looks at the most recent runs regardless of cycle.
export function isFlaky(template: Template): boolean {
  const h = template.runHistory || []
  if (h.length < 2) return false
  const recent = h.slice(-3).map((r) => r.overallStatus)
  const last = recent[recent.length - 1]
  return last === 'Success' && recent.includes('Failed')
}

// ---- tickets (attached to a specific failed run, or general/backlog) ----

export function getTicketsForTemplate(template: Template): Ticket[] {
  return template.tickets || []
}

export function getTicketForRun(template: Template, runId: string | number): Ticket | null {
  return (template.tickets || []).find((t) => t.runId === runId) || null
}

// Scoped to one run AND one node — not just nodeId — so a node that fails
// again in a later run shows a fresh "Raise ticket" option instead of the
// old ticket from a run that's since been rerun.
export function getTicketForNode(template: Template, runId: string | number | null, nodeId: string): Ticket | null {
  if (runId === null) return null
  return (template.tickets || []).find((t) => t.runId === runId && t.nodeId === nodeId) || null
}

export function isTicketOpen(ticket: Ticket): boolean {
  return ticket.status === 'Open' || ticket.status === 'Fixed - Verify Pending' || ticket.status === 'Backlog'
}

// No activity on the board in a while — surfaces the follow-up action.
export function isTicketStale(ticket: Ticket): boolean {
  if (!isTicketOpen(ticket) || !ticket.lastActivityAt) return false
  return (Date.now() - ticket.lastActivityAt) / day >= STALE_DAYS
}

export function daysSinceActivity(ticket: Ticket): number | null {
  if (!ticket.lastActivityAt) return null
  return Math.floor((Date.now() - ticket.lastActivityAt) / day)
}

export function computeDashboard(
  templates: Template[],
  _cycles: Cycle[],
  activeCycleId: string,
  groups: RegressionGroup[],
  teams: Team[]
): DashboardSummary {
  const tracked = templates.filter(isRegressionTemplate)
  const teamById = new Map(teams.map((tm) => [tm.id, tm]))

  const rows: DashboardRow[] = tracked.map((t) => {
    const meta = getTemplateMeta(t)
    const lastRun = getLastRun(t, activeCycleId)
    const ticket = lastRun ? getTicketForRun(t, lastRun.id) : null
    // A ticket raised in an earlier cycle and still unresolved is still a
    // real open issue against this template — it doesn't vanish just
    // because a new cycle started. Tickets are scoped to the template they
    // were raised against, not to whichever cycle happened to be active
    // when they were logged.
    const allTicketsForTemplate = getTicketsForTemplate(t)
    const scenarioNodes = getScenarioNodes(t)
    const executedNodeIds = getExecutedScenarioNodeIds(t, activeCycleId)
    const latestResults = getNodeResultsInCycle(t, activeCycleId)
    const totalNodes = scenarioNodes.length
    const executedNodes = scenarioNodes.filter((n) => executedNodeIds.has(n.id)).length
    const passNodes = scenarioNodes.filter((n) => executedNodeIds.has(n.id) && latestResults[n.id]?.status === 'pass').length
    const failNodes = executedNodes - passNodes
    return {
      id: t.id,
      name: t.symphonyTemplateName,
      groupNames: groups.filter((g) => g.templateIds.includes(t.id)).map((g) => g.name),
      teamName: t.teamId ? teamById.get(t.teamId)?.name ?? null : null,
      owner: meta.owner,
      labels: meta.labels,
      totalNodes,
      executedNodes,
      passNodes,
      failNodes,
      nodePct: totalNodes ? Math.round((executedNodes / totalNodes) * 100) : 0,
      executedThisCycle: wasExecutedInCycle(t, activeCycleId),
      status: getStatus(t, activeCycleId),
      failureReason: getFailureReason(t, activeCycleId),
      flaky: isFlaky(t),
      ticket,
      ticketCount: allTicketsForTemplate.length,
      openTicketCount: allTicketsForTemplate.filter(isTicketOpen).length,
      staleTicketCount: allTicketsForTemplate.filter(isTicketStale).length,
      lastRun,
      // Matches the normalized `status` above — a raw overallStatus other
      // than Success/Failed (e.g. "On Hold", "Running") used to get
      // reported here as a failure it never actually was.
      comment: !lastRun
        ? 'Not executed this cycle'
        : lastRun.overallStatus === 'Success'
          ? 'All checks passed'
          : lastRun.overallStatus === 'Failed'
            ? `Failed: ${lastRun.failureReason || 'unknown reason'}${ticket ? '' : ' — no ticket logged yet'}`
            : `Still running — last status: ${lastRun.overallStatus}`,
    }
  })

  const executedRows = rows.filter((r) => r.executedThisCycle)
  const pendingRows = rows.filter((r) => !r.executedThisCycle)
  const flaky = rows.filter((r) => r.flaky)

  const totalNodesSum = rows.reduce((s, r) => s + r.totalNodes, 0) || 1
  const executedNodesSum = rows.reduce((s, r) => s + r.executedNodes, 0)
  const overallPct = Math.round((executedNodesSum / totalNodesSum) * 100)

  const allTickets: TicketWithTemplate[] = []
  tracked.forEach((t) => {
    getTicketsForTemplate(t).forEach((tk) => allTickets.push({ ...tk, templateId: t.id, templateName: t.symphonyTemplateName }))
  })
  const openTickets = allTickets.filter(isTicketOpen)
  const staleTickets = openTickets.filter(isTicketStale)

  // The "All templates" table's own group filter mirrors the app's
  // user-defined groups (same ones computeCustomGroupDashboard rolls up) —
  // every created group appears here, even an empty one, not just groups
  // that happen to have a tracked template in them right now.
  const groupNames = groups.map((g) => g.name).sort()
  // Same reasoning as groupNames — every created team appears in the
  // filter, even one with no tracked template assigned to it yet.
  const teamNames = teams.map((tm) => tm.name).sort()

  return {
    rows,
    overallPct,
    totalTemplates: rows.length,
    untrackedCount: templates.length - tracked.length,
    executedCount: executedRows.length,
    pendingCount: pendingRows.length,
    totalNodesSum,
    executedNodesSum,
    pendingNodesSum: totalNodesSum - executedNodesSum,
    flakyCount: flaky.length,
    openTicketsCount: openTickets.length,
    staleTicketsCount: staleTickets.length,
    allTickets,
    groups: groupNames,
    teams: teamNames,
  }
}

// Shared by computeCustomGroupDashboard and computeTeamDashboard below.
// `pct` is a success rate — passed nodes over ALL nodes in the group/team
// (every node in every member template, run or not), not just the ones
// tested so far. A node that hasn't run yet, or that failed, both count
// against it exactly the same as each other: neither is "passing" yet.
// That's deliberate — with only a sliver of a large group actually
// exercised, this bar should read as barely-started, not as a deceptively
// high rate computed against a tiny tested-so-far denominator.
// `budgetMs` is this group/team's own regression window, in milliseconds —
// null means no deadline is tracked here, so isOverdue is always false.
// Different teams can run on different schedules (see Team.regressionBudgetDays),
// so this is no longer one fixed constant shared app-wide.
function computeMembersRollup(id: string, name: string, members: Template[], cycle: Cycle, budgetMs: number | null): GroupDashboard {
  const cycleId = cycle.id
  let totalNodes = 0
  let passNodes = 0
  let failNodes = 0

  const templateRows = members.map((t) => {
    const scenarioNodes = getScenarioNodes(t)
    const executedIds = getExecutedScenarioNodeIds(t, cycleId)
    const latestResults = getNodeResultsInCycle(t, cycleId)
    let pass = 0
    let fail = 0
    scenarioNodes.forEach((n) => {
      if (!executedIds.has(n.id)) return
      if (latestResults[n.id]?.status === 'pass') pass++
      else fail++
    })
    totalNodes += scenarioNodes.length
    passNodes += pass
    failNodes += fail
    return {
      id: t.id,
      name: t.symphonyTemplateName,
      totalNodes: scenarioNodes.length,
      passNodes: pass,
      failNodes: fail,
      testedNodes: pass + fail,
      pct: scenarioNodes.length ? Math.round((pass / scenarioNodes.length) * 100) : 0,
      status: getStatus(t, cycleId),
      executedThisCycle: wasExecutedInCycle(t, cycleId),
    }
  })

  const testedNodes = passNodes + failNodes
  // Separate from the node-weighted pct above: whether a template ran at
  // all this cycle, regardless of what its nodes turned up. A template
  // whose every node failed still counts as "run" here — this metric
  // answers "did we cover everything," not "did everything pass."
  const templatesRunCount = members.filter((t) => wasExecutedInCycle(t, cycleId)).length
  const allRun = members.length > 0 && templatesRunCount === members.length

  // The instant this group/team actually finished: the LATEST of each
  // template's own first-run-this-cycle timestamp — it only crosses 100%
  // once the slowest template to get its first run finally gets one. Using
  // each template's *first* run (not its latest) means re-syncing an
  // already-covered template later never moves this once it's set — it's
  // genuinely frozen, not just "currently showing 100%."
  const finishedAt = allRun
    ? members.reduce((latest, t) => {
        const runs = getRunsInCycle(t, cycleId)
        if (!runs.length) return latest
        const firstRun = Math.min(...runs.map((r) => r.timestamp))
        return Math.max(latest, firstRun)
      }, 0)
    : null

  const elapsedMs = (cycle.closedAt ?? Date.now()) - cycle.startedAt
  const isOverdue = members.length > 0 && finishedAt === null && budgetMs !== null && elapsedMs > budgetMs

  return {
    id,
    name,
    templateCount: members.length,
    totalNodes,
    testedNodes,
    passNodes,
    failNodes,
    pct: totalNodes ? Math.round((passNodes / totalNodes) * 100) : 0,
    templatesRunCount,
    templatesRunPct: members.length ? Math.round((templatesRunCount / members.length) * 100) : 0,
    finishedAt,
    isOverdue,
    templates: templateRows,
  }
}

// Cumulative progress for each user-defined group (a set of tracked
// templates the operator chose to track together, e.g. "Azure rollout") —
// separate from Symphony's own group field. A template can sit in any
// number of groups. Regression Groups don't carry their own deadline (only
// Teams do — see computeTeamDashboard below), so these never show overdue.
export function computeCustomGroupDashboard(templates: Template[], groups: RegressionGroup[], cycle: Cycle): GroupDashboard[] {
  const tracked = templates.filter(isRegressionTemplate)
  const byId = new Map(tracked.map((t) => [t.id, t]))

  return groups.map((g) => {
    const members = g.templateIds.map((id) => byId.get(id)).filter((t): t is Template => Boolean(t))
    return computeMembersRollup(g.id, g.name, members, cycle, null)
  })
}

// Cumulative progress per team — unlike Regression Groups above, a
// template belongs to at most one team, so this is a straight partition of
// tracked templates by teamId rather than a many-to-many membership list.
// A team like "Cloud" that spans several Regression Groups (AWS, Azure,
// GCP) still gets ONE combined progress bar here; its own group rollup
// above still breaks those clouds out individually.
export function computeTeamDashboard(templates: Template[], teams: Team[], cycle: Cycle): GroupDashboard[] {
  const tracked = templates.filter(isRegressionTemplate)

  return teams.map((team) => {
    const members = tracked.filter((t) => t.teamId === team.id)
    const budgetMs = team.regressionBudgetDays !== null ? team.regressionBudgetDays * day : null
    return computeMembersRollup(team.id, team.name, members, cycle, budgetMs)
  })
}

// ---- top-bar notification bell ----
// Derived entirely from state already in the store — no new backend
// storage. "Seen" state is tracked client-side only (see NotificationBell),
// so this always returns the full live list, not an unread subset.

export interface NotificationItem {
  id: string
  // 'token_expiring' isn't built by buildNotifications below (it has no
  // store state to derive it from — see symphonyConnector.ts's
  // getBearerTokenExpiryWarning) — NotificationBell merges it in itself.
  kind: 'failed_node' | 'overdue_team' | 'stale_ticket' | 'ticket_sla_breach' | 'token_expiring'
  title: string
  detail: string
  at: number
  href: string
}

export function buildNotifications(
  templates: Template[],
  cycles: Cycle[],
  activeCycleId: string,
  groups: RegressionGroup[],
  teams: Team[]
): NotificationItem[] {
  const items: NotificationItem[] = []
  const dash = computeDashboard(templates, cycles, activeCycleId, groups, teams)

  dash.rows
    .filter((r) => r.status === 'Failed' && !r.ticket)
    .forEach((r) => {
      items.push({
        id: `failed-${r.id}`,
        kind: 'failed_node',
        title: `${r.name} failed — no ticket yet`,
        detail: r.failureReason || 'Unknown reason',
        at: r.lastRun?.timestamp ?? 0,
        href: `/templates/${r.id}`,
      })
    })

  const cycle = cycles.find((c) => c.id === activeCycleId)
  if (cycle) {
    computeTeamDashboard(templates, teams, cycle)
      .filter((t) => t.isOverdue)
      .forEach((t) => {
        items.push({
          id: `overdue-${t.id}`,
          kind: 'overdue_team',
          title: `${t.name} is overdue`,
          detail: `${t.templatesRunCount}/${t.templateCount} templates run this cycle`,
          at: cycle.startedAt,
          href: '/teams',
        })
      })
  }

  dash.allTickets
    .filter(isTicketStale)
    .forEach((t) => {
      items.push({
        id: `stale-${t.id}`,
        kind: 'stale_ticket',
        title: `Ticket ${t.ticketId} needs a follow-up`,
        detail: `${t.templateName} — no board activity in ${STALE_DAYS}+ days`,
        at: t.lastActivityAt,
        href: `/templates/${t.templateId}`,
      })
    })

  computeTeamTicketSla(templates, teams)
    .filter((s) => s.overdueTickets.length > 0)
    .forEach((s) => {
      items.push({
        id: `sla-${s.teamId}`,
        kind: 'ticket_sla_breach',
        title: `${s.teamName} has ${s.overdueTickets.length} ticket${s.overdueTickets.length === 1 ? '' : 's'} past its SLA`,
        detail: s.overdueTickets.map((t) => `${t.ticketId} (${t.daysOpen}d open)`).join(', '),
        at: Date.now(),
        href: '/dashboard',
      })
    })

  return items.sort((a, b) => b.at - a.at)
}

// One point per cycle (closed cycles + the live active one): the share of
// scenario NODES executed by the end of that cycle, across every tracked
// template — this is what answers "what did THIS regression period
// actually achieve," weighted by how big each template actually is.
export function computeCycleTrend(templates: Template[], cycles: Cycle[]): CycleTrendPoint[] {
  const tracked = templates.filter(isRegressionTemplate)
  const sorted = [...cycles].sort((a, b) => a.startedAt - b.startedAt)
  const totalNodes = tracked.reduce((s, t) => s + getScenarioNodes(t).length, 0) || 1
  return sorted.map((cycle) => {
    const executedNodes = tracked.reduce((s, t) => s + getExecutedScenarioNodeIds(t, cycle.id).size, 0)
    return {
      cycleId: cycle.id,
      label: cycle.label,
      open: cycle.closedAt === null,
      overallPct: Math.round((executedNodes / totalNodes) * 100),
    }
  })
}

// ---- Dashboard "Insights" section ----
// Not a new computation so much as new, more scannable views over data the
// rest of the dashboard (computeTeamDashboard, buildNotifications) already
// derives — see each function's own comment for exactly what's new.

// A human label for a combination of GroupDashboard fields the UI already
// has — no new state, just named instead of re-derived inline at every
// call site (and unit-testable on its own).
export function getRegressionStage(g: GroupDashboard): RegressionStage {
  if (g.finishedAt !== null) return 'Finished'
  if (g.isOverdue) return 'Blocked'
  if (g.templatesRunCount === 0) return 'Not started'
  return 'In progress'
}

// Which scenario nodes tend to actually break, aggregated across a
// template's ENTIRE run history (every cycle, not just the active one) —
// deliberately a different scope from the rest of this file, which is all
// cycle-scoped: this answers "which step is historically the weak link,"
// not "what's wrong right now." Ranked by fail count, highest first.
export function computeNodeFailureInsights(templates: Template[], limit = 8): NodeFailureInsight[] {
  const tracked = templates.filter(isRegressionTemplate)
  const byNode = new Map<string, NodeFailureInsight>()
  tracked.forEach((t) => {
    const scenarioIds = new Set(getScenarioNodes(t).map((n) => n.id))
    const labelById = new Map(t.nodes.map((n) => [n.id, n.data.label]))
    ;(t.runHistory || []).forEach((run) => {
      Object.entries(run.results || {}).forEach(([nodeId, result]) => {
        if (!scenarioIds.has(nodeId)) return
        const key = `${t.id}:${nodeId}`
        const existing = byNode.get(key) ?? {
          templateId: t.id,
          templateName: t.symphonyTemplateName,
          nodeId,
          nodeLabel: labelById.get(nodeId) ?? nodeId,
          failCount: 0,
          runCount: 0,
        }
        existing.runCount += 1
        if (result.status === 'fail') existing.failCount += 1
        byNode.set(key, existing)
      })
    })
  })
  return [...byNode.values()]
    .filter((n) => n.failCount > 0)
    .sort((a, b) => b.failCount - a.failCount)
    .slice(0, limit)
}

// How long a closed ticket actually took to close, and how many are
// languishing — across every ticket ever raised, not just the active
// cycle. A ticket's own lifecycle often outlives the regression cycle it
// was raised in (a 1-day-old cycle can still have tickets from last
// month's run still open against it), so scoping this to "this cycle
// only" hid real, already-closed tickets from the average. Unlike
// computeNodeFailureInsights above, that's not a difference — both are
// deliberately all-time now.
export function computeTicketResolutionStats(templates: Template[]): TicketResolutionStats {
  const allTickets = templates.flatMap((t) => getTicketsForTemplate(t))
  const closed = allTickets.filter((tk) => tk.status === 'Closed')
  const resolutionDays = closed
    .filter((tk) => tk.lastActivityAt && tk.lastActivityAt > tk.createdAt)
    .map((tk) => (tk.lastActivityAt - tk.createdAt) / day)
  const staleCount = allTickets.filter(isTicketStale).length
  return {
    closedCount: closed.length,
    avgResolutionDays: resolutionDays.length ? Math.round((resolutionDays.reduce((s, d) => s + d, 0) / resolutionDays.length) * 10) / 10 : null,
    staleCount,
  }
}

// A ticket's implicit deadline is its own team's regression window — the
// same Team.regressionBudgetDays already set on that team's dashboard
// card, reused here rather than a second, separately-configured number.
// A team with no window set (regressionBudgetDays === null) tracks no
// ticket SLA either, same as it tracks no "Overdue" flag on its card.
export function computeTeamTicketSla(templates: Template[], teams: Team[]): TeamTicketSlaInsight[] {
  return teams.map((team) => {
    if (team.regressionBudgetDays === null) {
      return { teamId: team.id, teamName: team.name, windowDays: null, overdueTickets: [] }
    }
    const windowDays = team.regressionBudgetDays
    const overdueTickets = templates
      .filter((t) => t.teamId === team.id)
      .flatMap((t) => getTicketsForTemplate(t).filter(isTicketOpen).map((tk) => ({ tk, templateName: t.symphonyTemplateName })))
      .map(({ tk, templateName }) => ({
        ticketId: tk.ticketId || tk.id,
        templateName,
        daysOpen: Math.floor((Date.now() - tk.createdAt) / day),
      }))
      .filter((x) => x.daysOpen > windowDays)
      .sort((a, b) => b.daysOpen - a.daysOpen)
    return { teamId: team.id, teamName: team.name, windowDays, overdueTickets }
  })
}

// Who's actually sitting on the most open work right now — grouped by
// assignee (an empty one buckets into "Unassigned") so it's visible at a
// glance without asking around who owns what.
export function computeTicketsByAssignee(templates: Template[]): TicketWorkloadEntry[] {
  const open = templates.flatMap((t) => getTicketsForTemplate(t).filter(isTicketOpen).map((tk) => ({ tk, templateName: t.symphonyTemplateName })))
  const byAssignee = new Map<string, TicketWorkloadEntry>()
  for (const { tk, templateName } of open) {
    const assignee = tk.assignee || 'Unassigned'
    const existing = byAssignee.get(assignee) ?? { assignee, openCount: 0, tickets: [] }
    existing.openCount += 1
    existing.tickets.push({ ticketId: tk.ticketId || tk.id, templateName })
    byAssignee.set(assignee, existing)
  }
  return [...byAssignee.values()].sort((a, b) => b.openCount - a.openCount)
}

// How long a ticket sits with no owner before someone actually picks it up
// — a separate clock from "time to close" (computeTicketResolutionStats
// above), since a ticket that's fast to fix once assigned but slow to even
// get looked at needs a different conversation than a slow fix.
export function computeTicketPickupStats(templates: Template[]): TicketPickupStats {
  const allTickets = templates.flatMap((t) => getTicketsForTemplate(t))
  const pickedUp = allTickets.filter((tk) => tk.assignedAt && tk.assignedAt > tk.createdAt)
  const pickupDays = pickedUp.map((tk) => (tk.assignedAt! - tk.createdAt) / day)
  const unpickedCount = allTickets.filter((tk) => isTicketOpen(tk) && !tk.assignee).length
  return {
    avgPickupDays: pickupDays.length ? Math.round((pickupDays.reduce((s, d) => s + d, 0) / pickupDays.length) * 10) / 10 : null,
    unpickedCount,
  }
}

// ---- Cycle Insights page ----
// Everything below answers "how did past cycles actually go, and what
// does that say to do differently" — a different lens from the rest of
// this file, which is mostly "what's the state of the active cycle right
// now." Built entirely from cycles/templates/teams already in the store;
// no new state, no AI call — generateCycleRecommendations at the bottom
// is template-generated text from real thresholds, not an LLM.

// One row per (team × cycle), most recent cycle first — the cycle-over-
// cycle comparison table. computeTeamDashboard already takes a single
// Cycle and correctly scopes isOverdue/finishedAt to THAT cycle's own
// startedAt/closedAt (not "now"), so calling it once per cycle is exactly
// right for historical cycles, not just the active one.
export function computeCycleComparison(templates: Template[], teams: Team[], cycles: Cycle[]): CycleComparisonRow[] {
  const sortedCycles = [...cycles].sort((a, b) => b.startedAt - a.startedAt)
  const rows: CycleComparisonRow[] = []
  for (const cycle of sortedCycles) {
    const dash = computeTeamDashboard(templates, teams, cycle)
    for (const g of dash) {
      const team = teams.find((t) => t.id === g.id)
      const budgetDays = team?.regressionBudgetDays ?? null
      const dayNumber = Math.floor(((g.finishedAt ?? cycle.closedAt ?? Date.now()) - cycle.startedAt) / day) + 1
      const teamTemplates = templates.filter((t) => t.teamId === g.id)
      const cycleTickets = teamTemplates.flatMap((t) => getTicketsForTemplate(t)).filter((tk) => tk.cycleId === cycle.id)
      rows.push({
        cycleId: cycle.id,
        cycleLabel: cycle.label,
        cycleOpen: cycle.closedAt === null,
        teamId: g.id,
        teamName: g.name,
        stage: getRegressionStage(g),
        day: dayNumber,
        templatesRun: g.templatesRunCount,
        templateCount: g.templateCount,
        passRate: g.pct,
        budgetDays,
        metBudget: budgetDays === null ? null : g.finishedAt !== null && dayNumber <= budgetDays,
        ticketsRaised: cycleTickets.length,
        ticketsClosed: cycleTickets.filter((tk) => tk.status === 'Closed').length,
      })
    }
  }
  return rows
}

// Per closed cycle, the templates that took longest to get their first run
// — "which part caused the delay." Open cycles are excluded: a template
// that just hasn't run YET in the still-running active cycle isn't a lag,
// it's simply not due yet.
export function computeCycleLagAnalysis(templates: Template[], teams: Team[], cycles: Cycle[], limit = 8): CycleLagEntry[] {
  const tracked = templates.filter(isRegressionTemplate)
  const entries: CycleLagEntry[] = []
  for (const cycle of cycles.filter((c) => c.closedAt !== null)) {
    for (const t of tracked) {
      const runs = getRunsInCycle(t, cycle.id)
      if (!runs.length) continue
      const firstRun = Math.min(...runs.map((r) => r.timestamp))
      const team = teams.find((tm) => tm.id === t.teamId)
      entries.push({
        cycleId: cycle.id,
        cycleLabel: cycle.label,
        templateId: t.id,
        templateName: t.symphonyTemplateName,
        teamName: team?.name ?? null,
        lagDays: Math.round(((firstRun - cycle.startedAt) / day) * 10) / 10,
      })
    }
  }
  return entries.sort((a, b) => b.lagDays - a.lagDays).slice(0, limit)
}

// Templates that reliably start early AND pass clean across more than one
// closed cycle — the inverse of computeCycleLagAnalysis above. Requires at
// least 2 closed cycles of history for a template before calling it
// "reliable" — one good cycle could just be luck.
export function computeCycleBrightSpots(templates: Template[], teams: Team[], cycles: Cycle[], limit = 8): CycleBrightSpotEntry[] {
  const closedCycles = cycles.filter((c) => c.closedAt !== null)
  const tracked = templates.filter(isRegressionTemplate)
  const entries: CycleBrightSpotEntry[] = []
  for (const t of tracked) {
    const team = teams.find((tm) => tm.id === t.teamId)
    const lagDaysList: number[] = []
    const passRateList: number[] = []
    for (const cycle of closedCycles) {
      const runs = getRunsInCycle(t, cycle.id)
      if (!runs.length) continue
      const firstRun = Math.min(...runs.map((r) => r.timestamp))
      lagDaysList.push((firstRun - cycle.startedAt) / day)
      const scenarioNodes = getScenarioNodes(t)
      const results = getNodeResultsInCycle(t, cycle.id)
      const passCount = scenarioNodes.filter((n) => results[n.id]?.status === 'pass').length
      passRateList.push(scenarioNodes.length ? (passCount / scenarioNodes.length) * 100 : 0)
    }
    if (lagDaysList.length < 2) continue
    const avgLagDays = lagDaysList.reduce((s, d) => s + d, 0) / lagDaysList.length
    const avgPassRate = passRateList.reduce((s, d) => s + d, 0) / passRateList.length
    entries.push({
      templateId: t.id,
      templateName: t.symphonyTemplateName,
      teamName: team?.name ?? null,
      avgLagDays: Math.round(avgLagDays * 10) / 10,
      avgPassRate: Math.round(avgPassRate),
      cyclesCounted: lagDaysList.length,
    })
  }
  return entries
    .filter((e) => e.avgPassRate >= 80)
    .sort((a, b) => a.avgLagDays - b.avgLagDays)
    .slice(0, limit)
}

// Turns the numbers above into plain-English bullets — deterministic,
// templated sentences from real thresholds (NOT an LLM call; this app has
// no AI integration). This is the Cycle Insights page's headline content.
export function generateCycleRecommendations(
  comparisonRows: CycleComparisonRow[],
  nodeInsights: NodeFailureInsight[],
  brightSpots: CycleBrightSpotEntry[]
): CycleRecommendation[] {
  const recs: CycleRecommendation[] = []

  const byTeam = new Map<string, CycleComparisonRow[]>()
  comparisonRows
    .filter((r) => !r.cycleOpen)
    .forEach((r) => {
      const list = byTeam.get(r.teamId) ?? []
      list.push(r)
      byTeam.set(r.teamId, list)
    })

  for (const rows of byTeam.values()) {
    if (!rows.length) continue
    // rows are already most-recent-cycle-first (see computeCycleComparison)
    const recent = rows.slice(0, 3)
    const withBudget = recent.filter((r) => r.budgetDays !== null)
    if (withBudget.length < 2) continue
    const missed = withBudget.filter((r) => r.metBudget === false).length
    if (missed >= 2) {
      recs.push({
        severity: 'critical',
        text: `${rows[0].teamName} has missed its ${rows[0].budgetDays}-day regression window in ${missed} of its last ${withBudget.length} cycles — worth reviewing its window or what's blocking it.`,
      })
    } else if (missed === 0 && withBudget.length >= 3) {
      recs.push({
        severity: 'positive',
        text: `${rows[0].teamName} has finished within its ${rows[0].budgetDays}-day window in every one of its last ${withBudget.length} cycles.`,
      })
    }
  }

  nodeInsights
    .filter((n) => n.runCount >= 3 && n.failCount / n.runCount > 0.5)
    .slice(0, 3)
    .forEach((n) => {
      recs.push({
        severity: 'warning',
        text: `"${n.nodeLabel}" in ${n.templateName} has failed in ${Math.round((n.failCount / n.runCount) * 100)}% of its runs (${n.failCount}/${n.runCount}) — likely worth fixing or reviewing before the next cycle.`,
      })
    })

  brightSpots.slice(0, 2).forEach((b) => {
    recs.push({
      severity: 'positive',
      text: `${b.templateName}${b.teamName ? ` (${b.teamName})` : ''} consistently starts early and runs clean — avg ${b.avgPassRate}% pass rate, first run around day ${Math.round(b.avgLagDays) + 1}, across its last ${b.cyclesCounted} cycles.`,
    })
  })

  return recs
}
