import type { CreatedWorkItem, EquoraIntegrationStatus, FollowUpResult, TicketBoardStatus, TicketStatus, TicketSystem } from '../types'

// Stands in for the ticket board's REST API (Equora Work-Bot / Jira —
// whichever `system` a ticket names).
//
// Equora calls go through this app's own backend (server/, see equora.ts)
// — same reasoning as the old Azure DevOps proxy and the Symphony proxy:
// the signing secret lives server-side only and is never sent to the
// browser. Unlike the old multi-organization Azure DevOps setup, there's
// only ever one Equora integration per deployment (Equora's own intake API
// fixes routing — department/team/ticket type — when the integration is
// created there, not per request), so no org/organization concept exists
// here at all. Jira isn't wired up that way — it still calls Jira directly
// from the browser using VITE_JIRA_* env vars, same as before, and falls
// back to mock data when unconfigured.
//
// The board is the source of truth for ticket status once a ticket is
// synced — this app's own `status` field is a cached copy that "Sync from
// board" (or bulk sync) refreshes, not something meant to drift forever.
const JIRA_BASE_URL = import.meta.env.VITE_JIRA_BASE_URL
const JIRA_EMAIL = import.meta.env.VITE_JIRA_EMAIL
const JIRA_API_TOKEN = import.meta.env.VITE_JIRA_API_TOKEN

const JIRA_CONFIGURED = Boolean(JIRA_BASE_URL)

function jiraAuthHeader(): string {
  return `Basic ${btoa(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`)}`
}

const LATENCY_MS = 300
const day = 86400000
const now = Date.now()

function delay<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), LATENCY_MS))
}

function boardUrl(system: TicketSystem, ticketId: string): string {
  if (system === 'Jira') return `https://your-org.atlassian.net/browse/${ticketId}`
  return equoraBaseUrl || 'https://equora.example.com'
}

let equoraBaseUrl: string | null = null

export async function getEquoraIntegrationStatus(): Promise<EquoraIntegrationStatus> {
  const res = await fetch('/api/integrations/equora', { credentials: 'include' })
  if (!res.ok) throw new Error(`Failed to load Equora integration status (${res.status})`)
  const data = (await res.json()) as EquoraIntegrationStatus
  equoraBaseUrl = data.baseUrl
  return data
}

export async function saveEquoraIntegration(input: { baseUrl: string; name: string; secret?: string }): Promise<void> {
  const res = await fetch('/api/integrations/equora', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error || `Save failed (${res.status})`)
  }
}

export async function clearEquoraIntegration(): Promise<void> {
  await fetch('/api/integrations/equora', { method: 'DELETE', credentials: 'include' })
}

export async function testEquoraIntegration(input: { baseUrl: string; name: string; secret?: string }): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch('/api/integrations/equora/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(input),
  })
  return res.json()
}

// Once a board reaches a terminal state, this app's own ticket is
// considered Closed — reopening it on the board flips it back to Open.
// Anything else leaves the current status alone rather than guessing at a
// mapping that doesn't exist. Shared by Jira (statusCategory.key) below —
// Equora's own state→status mapping happens server-side (equora.ts), since
// Equora's workflow is fixed, unlike a board project that can name its
// columns anything.
function nextStatusFromBoard(isTerminal: boolean, currentStatus: TicketStatus): TicketStatus {
  if (isTerminal) return 'Closed'
  if (currentStatus === 'Closed') return 'Open'
  return currentStatus
}

async function getEquoraTicketStatus(externalId: string): Promise<TicketBoardStatus> {
  const res = await fetch('/api/equora/tickets/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ externalId }),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error || `Equora sync failed (${res.status})`)
  }
  const data = (await res.json()) as { status: TicketStatus; boardState: string; assignee: string; url: string | null; boardPending: boolean }
  return {
    status: data.status,
    boardState: data.boardState,
    assignee: data.assignee,
    url: data.url || boardUrl('Equora', externalId),
  }
}

// Equora's own numeric task id — the human-facing "ticket id" once a
// ticket exists, distinct from `externalId` (this app's own dedupe key,
// meaningless to a person reading the board).
function displayTicketId(taskId: number | null, externalId: string): string {
  return taskId !== null ? String(taskId) : externalId
}

// Creates a brand-new ticket on the board — the "Raise ticket" button next
// to a failed node's log calls this (never against Jira, which this app
// only reads from — see the module comment above). New tickets start
// 'Open' since a ticket has just been created on the board, not resolved
// there.
export async function createEquoraTicket(
  title: string,
  description: string,
  // Team/Group/Requestor — Equora's intake body has no structured "meta"
  // field (and renders plain text, not HTML like Azure DevOps did), so
  // these fold into a header line above the raw log instead of their own
  // fields.
  meta: { team: string; group: string; requestor: string },
  externalId: string,
  severity: 'low' | 'medium' | 'high' = 'medium'
): Promise<CreatedWorkItem> {
  const fullDescription = `Team: ${meta.team} | Group: ${meta.group} | Requestor: ${meta.requestor}\n---\n${description}`
  const res = await fetch('/api/equora/tickets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ title, description: fullDescription, severity, externalId }),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error || `Failed to raise Equora ticket (${res.status})`)
  }
  const data = (await res.json()) as { taskId: number | null; boardState: string; url: string | null }
  return {
    ticketId: displayTicketId(data.taskId, externalId),
    status: 'Open',
    boardState: data.boardState,
    url: data.url || boardUrl('Equora', externalId),
  }
}

async function postEquoraEvent(externalId: string, action: 'comment' | 'reopen' | 'resolve', text: string): Promise<FollowUpResult> {
  const res = await fetch('/api/equora/tickets/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ externalId, action, text }),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error || `Equora ${action} failed (${res.status})`)
  }
  const data = (await res.json()) as { url: string | null; warning?: string | null }
  return { ok: true, postedAt: Date.now(), text, url: data.url || boardUrl('Equora', externalId), warning: data.warning }
}

// The board's live state for tickets seeded in this app — only used when
// neither Equora nor Jira is configured, so "Sync from board" still has
// something real to demonstrate pulling in.
const BOARD_STATE: Record<string, { status: TicketStatus; assignee: string; summary: string; lastActivityAt: number }> = {
  'TCKT-4821': { status: 'Fixed - Verify Pending', assignee: 'R. Menon', summary: 'Quota exceeded provisioning managed disk in westus2', lastActivityAt: now - 2 * day },
  'TCKT-4756': { status: 'Backlog', assignee: 'A. Krishnan', summary: 'Template not yet automated', lastActivityAt: now - 9 * day },
  'TCKT-5001': { status: 'Open', assignee: 'Cloud DevOps', summary: 'Retention policy conflict on existing prod-backup vault', lastActivityAt: now - 11 * day },
}

// Whether a ticket actually has a real board behind it to sync status
// from — an Equora ticket needs an externalId (one logged before this
// migration existed has none), and a Jira one needs this deployment's Jira
// env vars configured. Anything else is a purely local/manual ticket with
// nothing to sync against, so its status has to stay hand-editable instead
// of presenting a "live from the board" status that isn't backed by one.
export function canSyncFromBoard(ticket: { system: TicketSystem; externalId: string }): boolean {
  if (ticket.system === 'Equora') return Boolean(ticket.externalId)
  if (ticket.system === 'Jira') return JIRA_CONFIGURED
  return false
}

export async function getTicketStatus({
  system,
  ticketId,
  externalId,
  currentStatus,
}: {
  system: TicketSystem
  ticketId: string
  externalId: string
  currentStatus: TicketStatus
}): Promise<TicketBoardStatus> {
  if (system === 'Equora') {
    if (!externalId) throw new Error('This ticket has no linked Equora id to sync against.')
    return getEquoraTicketStatus(externalId)
  }
  if (system === 'Jira' && JIRA_CONFIGURED) {
    const res = await fetch(`${JIRA_BASE_URL}/rest/api/3/issue/${ticketId}`, {
      headers: { Authorization: jiraAuthHeader(), Accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`Jira getIssue failed: ${res.status}`)
    const data = await res.json()
    // Jira's status category is a fixed three-value field ('new' / 'indeterminate'
    // / 'done') every workflow maps onto regardless of what its own custom
    // states are called. Previously this put Jira's raw status name
    // straight into `status`, which isn't one of this app's four values at
    // all (it only ever matched by accident, if a project happened to name
    // a state "Open" or "Closed").
    const isTerminal = data.fields.status?.statusCategory?.key === 'done'
    return {
      status: nextStatusFromBoard(isTerminal, currentStatus),
      boardState: data.fields.status?.name || '',
      assignee: data.fields.assignee?.displayName || '',
      summary: data.fields.summary || '',
      lastActivityAt: new Date(data.fields.updated).getTime(),
      url: `${JIRA_BASE_URL}/browse/${ticketId}`,
    }
  }
  const state = BOARD_STATE[ticketId] || { status: 'Open' as TicketStatus, assignee: '', summary: '', lastActivityAt: now }
  return delay({ ...state, boardState: state.status, url: boardUrl(system, ticketId) })
}

// Posts a comment on the board asking for a status update — this is what
// the "Follow up" button calls. Signed with a fixed label rather than
// @mentioning the ticket's assignee: that name is free text this app
// never verified against a real board identity, and the signing
// integration's own name shows as the comment's author regardless — a
// plain signature is honest about where the comment actually came from
// instead of looking like a person DMing themselves.
const FOLLOW_UP_SIGNATURE = 'Regression_Admin'

export async function postFollowUpComment({
  system,
  ticketId,
  externalId,
}: {
  system: TicketSystem
  ticketId: string
  externalId: string
}): Promise<FollowUpResult> {
  const text = `${FOLLOW_UP_SIGNATURE}: Following up — any update on this one? It's been open a while and is blocking regression sign-off.`

  if (system === 'Equora') {
    if (!externalId) throw new Error('This ticket has no linked Equora id to post to.')
    return postEquoraEvent(externalId, 'comment', text)
  }
  if (system === 'Jira' && JIRA_CONFIGURED) {
    const res = await fetch(`${JIRA_BASE_URL}/rest/api/3/issue/${ticketId}/comment`, {
      method: 'POST',
      headers: { Authorization: jiraAuthHeader(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } }),
    })
    if (!res.ok) throw new Error(`Jira postComment failed: ${res.status}`)
    return { ok: true, postedAt: Date.now(), text, url: `${JIRA_BASE_URL}/browse/${ticketId}` }
  }

  const state = BOARD_STATE[ticketId]
  if (state) state.lastActivityAt = now
  return delay({ ok: true, postedAt: now, text, url: boardUrl(system, ticketId) })
}

export function ticketUrl(system: TicketSystem, ticketId: string): string {
  return boardUrl(system, ticketId)
}
