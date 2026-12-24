// Core domain model, shared across connectors, selectors, the store, and
// every component. Symphony's own API shapes are intentionally looser
// (`unknown`/defensive optional chaining) where this app is parsing a real
// external response whose exact fields aren't all confirmed — see the
// comments in symphonyConnector.ts for which ones are guesses.

// Two global roles (see/act on everything) and three team-scoped ones
// (restricted to whichever team(s) the account is assigned — see
// lib/permissions.ts for what each can actually do). 'user' from before
// multi-account RBAC is now 'reader' — same meaning, global read-only.
export type Role = 'admin' | 'reader' | 'team_admin' | 'team_editor' | 'team_reader'

export interface NodeData {
  label: string
  isScenario?: boolean
  service?: string
  operation?: string
  text?: string
  // regressionInfo node only
  enabled?: boolean
  labels?: string[]
}

export interface FlowNode {
  id: string
  type: string
  position?: { x: number; y: number }
  data: NodeData
}

export interface FlowEdge {
  id: string
  source: string
  target: string
  type?: string
  animated?: boolean
}

// 'hold' is a node Symphony has parked on "On Hold" — it has genuinely
// been reached (counts toward executed/total progress and toward a
// template counting as "run" this cycle) but didn't pass or fail, so it's
// kept distinct from 'fail' rather than silently inflating failure counts
// or triggering a "raise ticket" prompt meant for actual failures.
export type NodeResultStatus = 'pass' | 'fail' | 'hold'

export interface NodeResult {
  status: NodeResultStatus
  reason?: string | null
  log?: string
}

export interface Run {
  id: string | number
  timestamp: number
  // 'Success' | 'Failed' are this app's own terminal states; any other
  // string is a real Symphony status (e.g. "Running") shown as-is.
  overallStatus: string
  cycleId: string
  results: Record<string, NodeResult>
  liveStatus?: Record<string, string>
  failureReason?: string | null
}

export type TicketStatus = 'Open' | 'Fixed - Verify Pending' | 'Backlog' | 'Closed'
export type TicketSeverity = 'Low' | 'Medium' | 'High'
export type TicketSystem = 'Jira' | 'Equora'

export interface Ticket {
  id: string
  runId: string | number | null
  // Which scenario node this ticket was raised against (from the "Raise
  // ticket" button next to a failed node's log), or null for a ticket
  // logged without one — a general/backlog item, or one from before this
  // existed. Paired with runId (not stored alone) so a node that fails
  // again in a later run isn't mistaken for still having the old ticket.
  nodeId: string | null
  cycleId: string
  ticketId: string
  system: TicketSystem
  // This app's own stable id for an Equora ticket — Equora's intake API
  // dedupes and looks tickets back up by this, not by `ticketId` (Equora's
  // own numeric task id, only known once the ticket exists). Empty for a
  // Jira ticket, which has no equivalent concept.
  externalId: string
  severity: TicketSeverity
  status: TicketStatus
  // The board's own literal state text (e.g. "To Do", "Doing", "Done" —
  // whatever that specific project's workflow calls its columns), kept
  // alongside `status` rather than instead of it: `status` is this app's
  // own small open/closed-ish bucket that dashboards, filters and colors
  // are built around, which can't represent an arbitrary per-project
  // workflow. null until the first successful board sync, or for a ticket
  // with no board to sync from.
  boardState: string | null
  assignee: string
  scenario: string | null
  summary: string
  url: string
  lastActivityAt: number
  createdAt: number
  lastFollowUpAt?: number
  // First time this ticket's assignee went from empty to a real name, per
  // syncTicketFromBoard — undefined until a board sync actually sees one.
  // Powers "time to pick up" (computeTicketPickupStats), separate from
  // "time to close" since a ticket can sit unassigned for a while before
  // anyone even starts looking at it.
  assignedAt?: number
}

// What the "Raise ticket" button next to a failed node hands the store's
// raiseTicketForNode action — this creates a brand-new ticket on the board
// itself, so there's no ticketId yet; the board assigns one.
export interface RaiseTicketInput {
  runId: string | number | null
  nodeId: string | null
  scenario: string | null
  title: string
  description: string
}

export interface CreatedWorkItem {
  ticketId: string
  status: TicketStatus
  boardState: string
  url: string
}

export interface Template {
  id: string
  symphonyTemplateId: string
  symphonyTemplateName: string
  symphonyGroup?: string
  symphonyOwner?: string
  symphonyStatus?: string | null
  symphonyEverRun?: boolean
  description: string
  nodes: FlowNode[]
  edges: FlowEdge[]
  runHistory: Run[]
  tickets: Ticket[]
  lastSyncedAt: number
  createdAt: number
  updatedAt: number
  // Which team owns this template — this app's own high-level grouping,
  // separate from Regression Groups (which are ad hoc, many-to-many sets
  // like "Azure rollout"). A template belongs to at most one team, and
  // this is purely organizational: it's a filter, not an access boundary —
  // every team's templates stay visible to everyone.
  teamId: string | null
}

// A real named account — admin manages these in Settings. Password never
// comes back from the server past creation/reset.
export interface AppUser {
  id: string
  username: string
  role: Role
  teamIds: string[]
  createdAt: number
  // 'local' (username/password) or 'azure_ad' (provisioned on first SSO
  // sign-in — see server/src/db.ts's upsertSsoUser). An azure_ad account
  // has no usable password; Settings hides "Reset password" for it.
  authProvider: 'local' | 'azure_ad'
}

// One row of the Activity Log — who did what, when. Returned already
// scoped to the viewer (see server/src/rbac.ts's scopeAuditForUser): a
// team-scoped account only ever gets entries tagged with its own team(s),
// plus its own login/logout. See server/src/auditDiff.ts for exactly what
// does and doesn't generate one of these.
export interface AuditLogEntry {
  id: string
  at: number
  actorUsername: string
  role: string
  action: string
  targetType: string
  targetId: string | null
  targetLabel: string | null
  teamIds: string[]
  details: string | null
  // Which Symphony environment (QA-V1/QA-V2) this entry's change happened
  // in — null for entries that aren't environment-specific (sign-in,
  // user management).
  env: 'v1' | 'v2' | null
}

export interface Team {
  id: string
  name: string
  // How many days this team gets for a full regression pass before its
  // tile flags "Overdue" — set per team (admin-only, from the team's own
  // card on the dashboard) since different teams run on different
  // schedules; there's no one shared window across the whole app anymore.
  // null means no deadline is tracked for this team — its tile just shows
  // progress, never overdue.
  regressionBudgetDays: number | null
}

export interface Cycle {
  id: string
  label: string
  startedAt: number
  closedAt: number | null
}

export interface RegressionGroup {
  id: string
  name: string
  templateIds: string[]
}

// What getSymphonyTemplate() resolves to — not yet wrapped in this app's
// own Template fields (symphonyTemplateId etc.), just what Symphony itself
// returns, mapped to this app's node/edge shape.
export interface SymphonyTemplateDetail {
  id: string
  name: string
  description: string
  group: string
  owner: string
  status: string | null
  everRun: boolean
  nodes: FlowNode[]
  edges: [string, string][]
}

// A row from listSymphonyTemplates() — summary only, no node list.
export interface SymphonyTemplateSummary {
  id: string
  name: string
  description: string
  group: string
  owner: string
  createdAt: number
  nodeCount: number
  status: string | null
}

export interface SymphonyJobSummary {
  jobId: string | number
  finishedAt: number
  status: string
}

export interface SymphonyJobDetail {
  steps: Record<string, NodeResult>
  nodeStatusText?: Record<string, string>
}

export interface SymphonyConnectionStatus {
  connected: boolean
  mode: 'mock' | 'live'
  baseUrl: string
  error?: string
}

export interface TicketBoardStatus {
  status: TicketStatus
  boardState: string
  assignee: string
  // Equora's intake API doesn't echo a title/summary or a last-activity
  // timestamp back on status checks (Jira's does) — both are left
  // undefined rather than guessed, so the caller keeps what it already has.
  summary?: string
  lastActivityAt?: number
  // Falls back to Equora's own base app URL when Equora hasn't pushed the
  // ticket onward to a board yet (no per-task link exists in Equora's own
  // frontend) — never null, so callers don't need to guard against one.
  url: string
}

export interface EquoraIntegrationStatus {
  configured: boolean
  baseUrl: string | null
}

export interface FollowUpResult {
  ok: boolean
  postedAt: number
  text: string
  url: string
  // Equora can report a non-fatal problem alongside an otherwise-successful
  // event (e.g. "Reopened here, but the ticket board was not updated") —
  // surfaced to the user rather than silently dropped.
  warning?: string | null
}

// ---- computed/derived shapes returned by selectors.ts ----

export interface TemplateMeta {
  owner: string
  enabled: boolean
  labels: string[]
}

// What the UI actually distinguishes for a template's latest job this
// cycle — Symphony's own raw overallStatus text can be nearly anything
// ("On Hold", "Running", "Approved", ...), so every display spot normalizes
// to one of these four instead of showing (or misreading) that raw text.
// See getStatus in lib/selectors.ts.
export type DisplayStatus = 'Success' | 'Failed' | 'In Progress' | 'Not Run'

export interface DashboardRow {
  id: string
  name: string
  groupNames: string[]
  teamName: string | null
  owner: string
  labels: string[]
  totalNodes: number
  executedNodes: number
  passNodes: number
  failNodes: number
  nodePct: number
  executedThisCycle: boolean
  status: DisplayStatus
  failureReason: string | null
  flaky: boolean
  ticket: Ticket | null
  ticketCount: number
  openTicketCount: number
  staleTicketCount: number
  lastRun: Run | null
  comment: string
}

export interface TicketWithTemplate extends Ticket {
  templateId: string
  templateName: string
}

export interface DashboardSummary {
  rows: DashboardRow[]
  overallPct: number
  totalTemplates: number
  untrackedCount: number
  executedCount: number
  pendingCount: number
  totalNodesSum: number
  executedNodesSum: number
  pendingNodesSum: number
  flakyCount: number
  openTicketsCount: number
  staleTicketsCount: number
  allTickets: TicketWithTemplate[]
  groups: string[]
  teams: string[]
}

export interface GroupDashboardTemplateRow {
  id: string
  name: string
  totalNodes: number
  passNodes: number
  failNodes: number
  testedNodes: number
  pct: number
  status: DisplayStatus
  // Same wasExecutedInCycle() check that feeds the parent GroupDashboard's
  // own templatesRunCount — kept per-template here so the UI can name which
  // specific templates are the reason a team is overdue, not just a count.
  executedThisCycle: boolean
}

export interface GroupDashboard {
  id: string
  name: string
  templateCount: number
  totalNodes: number
  testedNodes: number
  passNodes: number
  failNodes: number
  // Success rate: passed nodes over ALL nodes (every node in every member
  // template, run or not) — an untested node counts the same as a failed
  // one here, neither is "passing" yet. Coverage (has everything even been
  // run) is a separate question — see templatesRunPct below.
  pct: number
  // How many of this group/team's templates have been run at all this
  // cycle — regardless of whether every node in them passed or failed.
  // Regression for a team like "Cloud" is "done" once every template has
  // run, independent of how many of those runs turned up failures.
  templatesRunCount: number
  templatesRunPct: number
  // The moment every template in this group/team had its first run this
  // cycle — i.e. when templatesRunPct actually reached 100%. Derived from
  // the templates' own run timestamps, so it's naturally "frozen": it
  // never moves once set, and re-syncing an already-covered template's
  // job again doesn't change it. null while anything is still unrun (or
  // the group/team has no templates at all).
  finishedAt: number | null
  // True once the cycle has run past this team's own regression budget
  // (Team.regressionBudgetDays — Regression Groups don't carry one, so
  // theirs is always false) AND it still hasn't finished — the "overdue"
  // flag. Always false once finishedAt is set, or when no budget is set.
  isOverdue: boolean
  templates: GroupDashboardTemplateRow[]
}

// ---- "stage by stage insights" (Dashboard's Insights section) ----

// Derived purely from a GroupDashboard's own fields (see
// getRegressionStage in lib/selectors.ts) — not a new computation, just a
// human-facing label for an already-known combination of them.
export type RegressionStage = 'Not started' | 'In progress' | 'Blocked' | 'Finished'

// One scenario node, aggregated across a template's ENTIRE run history (not
// just the active cycle) — a historical "which step tends to break" lens,
// deliberately a different scope from the rest of the cycle-scoped
// dashboard. See computeNodeFailureInsights in lib/selectors.ts.
export interface NodeFailureInsight {
  templateId: string
  templateName: string
  nodeId: string
  nodeLabel: string
  failCount: number
  runCount: number
}

// See computeTicketResolutionStats in lib/selectors.ts.
export interface TicketResolutionStats {
  closedCount: number
  // null when no closed ticket has both a createdAt and a real
  // lastActivityAt to measure a resolution time from.
  avgResolutionDays: number | null
  staleCount: number
}

// A team's open tickets that have outlived that team's own regression
// window (Team.regressionBudgetDays) — the ticket SLA is implicit, tied
// to whatever window that team already set for its regression pass,
// rather than a separately-configured number. See computeTeamTicketSla
// in lib/selectors.ts.
export interface TeamTicketSlaInsight {
  teamId: string
  teamName: string
  // null when the team has no regression window set — no SLA tracked.
  windowDays: number | null
  overdueTickets: { ticketId: string; templateName: string; daysOpen: number }[]
}

// One assignee's current open-ticket workload. See computeTicketsByAssignee
// in lib/selectors.ts.
export interface TicketWorkloadEntry {
  assignee: string
  openCount: number
  tickets: { ticketId: string; templateName: string }[]
}

// See computeTicketPickupStats in lib/selectors.ts.
export interface TicketPickupStats {
  // null when no ticket has a real assignedAt yet to measure from.
  avgPickupDays: number | null
  // Open tickets with no assignee at all right now.
  unpickedCount: number
}

// ---- Cycle Insights page (cycle-over-cycle comparison and analysis) ----

// One team's result in one cycle — the cycle-over-cycle comparison table's
// row shape. See computeCycleComparison in lib/selectors.ts.
export interface CycleComparisonRow {
  cycleId: string
  cycleLabel: string
  // Still the active/open cycle — included so the UI can grey it out or
  // footnote it as "in progress," since it hasn't had its full run yet.
  cycleOpen: boolean
  teamId: string
  teamName: string
  stage: RegressionStage
  day: number
  templatesRun: number
  templateCount: number
  passRate: number
  // null when the team has no regression window set.
  budgetDays: number | null
  // null when budgetDays is null (no SLA tracked for this team/cycle).
  metBudget: boolean | null
  ticketsRaised: number
  ticketsClosed: number
}

// One template's slowest-to-start showing in one closed cycle — "which
// part caused the delay." See computeCycleLagAnalysis in lib/selectors.ts.
export interface CycleLagEntry {
  cycleId: string
  cycleLabel: string
  templateId: string
  templateName: string
  teamName: string | null
  // Days between the cycle starting and this template's first run in it.
  lagDays: number
}

// A template that reliably starts early and passes clean across multiple
// closed cycles — "what's going smoothly." See computeCycleBrightSpots in
// lib/selectors.ts.
export interface CycleBrightSpotEntry {
  templateId: string
  templateName: string
  teamName: string | null
  avgLagDays: number
  avgPassRate: number
  cyclesCounted: number
}

// A deterministic, templated sentence generated from the numbers above —
// NOT an LLM call, this app has no AI integration. See
// generateCycleRecommendations in lib/selectors.ts.
export interface CycleRecommendation {
  severity: 'critical' | 'warning' | 'positive'
  text: string
}

export interface CycleTrendPoint {
  cycleId: string
  label: string
  open: boolean
  overallPct: number
}

// ---- backup/restore (export/import) payload shapes ----

export interface FullExportPayload {
  kind: 'full'
  schemaVersion: number
  exportedAt: number
  data: {
    templates: Template[]
    cycles: Cycle[]
    activeCycleId: string | null
    groups: RegressionGroup[]
    teams: Team[]
  }
}

export interface CycleExportPayload {
  kind: 'cycle'
  schemaVersion: number
  exportedAt: number
  cycleId: string
  data: {
    cycle?: Cycle
    templates: Template[]
    groups: RegressionGroup[]
    teams: Team[]
  }
}

export type ExportPayload = FullExportPayload | CycleExportPayload
