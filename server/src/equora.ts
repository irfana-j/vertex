import crypto from 'node:crypto'
import type { Request, Response } from 'express'
import { getEquoraIntegration, insertAuditLog, setEquoraIntegration, type EquoraIntegration } from './db.js'

// Best-effort, same reasoning as every other insertAuditLog call in this
// app — a failed audit write should never surface as a failure of the real
// action it's recording.
function logAudit(entry: Parameters<typeof insertAuditLog>[0]): void {
  insertAuditLog(entry).catch((err) => console.error('Failed to write audit log entry:', err))
}

// Equora's machine-intake API (docs/INTEGRATIONS.md in the equora-workbot
// repo): a signed HTTPS call, no login cookie. The signature covers the
// exact raw request body, so it has to be computed from the same string
// that's actually sent — never re-serialized JSON, which can reorder keys
// or change whitespace and silently invalidate the signature.
function equoraSign(secret: string, timestamp: number, rawBody: string): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
}

async function equoraFetch(
  config: EquoraIntegration,
  path: string,
  rawBody: string
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = equoraSign(config.secret, timestamp, rawBody)
  const res = await fetch(`${config.baseUrl.replace(/\/+$/, '')}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Integration': config.name,
      'X-Timestamp': String(timestamp),
      'X-Signature': signature,
    },
    body: rawBody,
  })
  const json = await res.json().catch(() => null)
  return { ok: res.ok, status: res.status, json }
}

export async function configured(): Promise<EquoraIntegration | null> {
  const config = await getEquoraIntegration()
  return config && config.baseUrl && config.name && config.secret ? config : null
}

export async function getIntegrationStatus(): Promise<{ configured: boolean; baseUrl: string | null }> {
  const config = await configured()
  return { configured: Boolean(config), baseUrl: config?.baseUrl ?? null }
}

// A secret left blank on save means "keep the one already stored" — so
// fixing a typo in the base URL or integration name doesn't force
// re-entering it.
export async function saveIntegration(input: { baseUrl: string; name: string; secret?: string }): Promise<void> {
  const existing = await getEquoraIntegration()
  const next: EquoraIntegration = {
    baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
    name: input.name.trim(),
    secret: input.secret?.trim() || existing?.secret || '',
  }
  await setEquoraIntegration(next)
}

export async function clearIntegration(): Promise<void> {
  await setEquoraIntegration(null)
}

// A harmless signed call to prove the base URL/name/secret actually work —
// an empty status-batch query (valid per Equora's own `IntakeStatusIn`
// needing 1-100 ids, so this sends one id that can never exist, which
// Equora answers with found:false rather than a real ticket) costs nothing
// on Equora's side and needs no ticket to already exist.
export async function testIntegration(input: { baseUrl: string; name: string; secret?: string }): Promise<{ ok: boolean; error?: string }> {
  const existing = await getEquoraIntegration()
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  const name = input.name.trim()
  const secret = input.secret?.trim() || existing?.secret || ''
  if (!baseUrl || !name || !secret) return { ok: false, error: 'Base URL, integration name and secret are all required.' }
  try {
    const rawBody = JSON.stringify({ external_ids: ['vertex-connection-test'] })
    const { ok, status, json } = await equoraFetch({ baseUrl, name, secret }, '/api/intake/status', rawBody)
    if (ok) return { ok: true }
    if (status === 401) return { ok: false, error: 'Equora rejected the request (401) — check the integration name and secret.' }
    return { ok: false, error: `Equora returned ${status}${json && typeof json === 'object' && 'detail' in json ? ` — ${String((json as { detail: unknown }).detail)}` : ''}.` }
  } catch (err) {
    return { ok: false, error: `Could not reach Equora: ${String(err)}` }
  }
}

// Maps Equora's poller-facing `state` onto this app's own four-value
// ticket status, the same role nextStatusFromBoard plays client-side for
// Azure DevOps/Jira's own free-text states: Equora's workflow is fixed
// (unlike a board project that can name its columns anything), so this is
// a plain lookup rather than a terminal/reopen heuristic.
const STATE_TO_STATUS: Record<string, 'Open' | 'Fixed - Verify Pending' | 'Backlog' | 'Closed'> = {
  todo: 'Open',
  in_progress: 'Open',
  done: 'Closed',
  awaiting_approval: 'Backlog',
  rejected: 'Backlog',
}

function ticketView(ticket: {
  task_id?: number
  external_id: string
  state?: string
  assigned?: boolean
  assignee?: string | null
  closed_at?: number | null
  ticket_url?: string | null
  board_pending?: boolean
}) {
  return {
    taskId: ticket.task_id ?? null,
    externalId: ticket.external_id,
    status: STATE_TO_STATUS[ticket.state || ''] || 'Open',
    boardState: ticket.state || '',
    assignee: ticket.assignee || '',
    closedAt: ticket.closed_at ?? null,
    url: ticket.ticket_url || null,
    boardPending: Boolean(ticket.board_pending),
  }
}

export async function forwardCreateTicket(req: Request, res: Response): Promise<void> {
  const config = await configured()
  if (!config) {
    res.status(400).json({ error: 'Equora is not configured.' })
    return
  }
  const title = String(req.body?.title ?? '').trim()
  const description = String(req.body?.description ?? '')
  const externalId = String(req.body?.externalId ?? '').trim()
  const severity = String(req.body?.severity ?? 'medium')
  const link = typeof req.body?.link === 'string' ? req.body.link : ''
  if (!title || !externalId) {
    res.status(400).json({ error: 'A title and externalId are required to raise a ticket.' })
    return
  }
  try {
    const rawBody = JSON.stringify({ external_id: externalId, title, description, severity, ...(link ? { link } : {}) })
    const { ok, status, json } = await equoraFetch(config, '/api/intake', rawBody)
    if (!ok) {
      const detail = json && typeof json === 'object' && 'detail' in json ? String((json as { detail: unknown }).detail) : ''
      res.status(status).json({ error: `Equora create ticket failed: ${status}${detail ? ` — ${detail}` : ''}` })
      return
    }
    const data = json as { task_id: number; external_id: string; state?: string; assignee?: string | null; ticket_url?: string | null; board_pending?: boolean; duplicate?: boolean }
    if (req.user) {
      logAudit({
        actorId: req.user.id,
        actorUsername: req.user.username,
        role: req.user.role,
        action: 'ticket_raise',
        targetType: 'ticket',
        targetId: String(data.task_id),
        targetLabel: title,
        teamIds: [],
        details: config.name,
        env: null,
      })
    }
    res.json(ticketView({ task_id: data.task_id, external_id: data.external_id, state: data.state, assignee: data.assignee, ticket_url: data.ticket_url, board_pending: data.board_pending }))
  } catch (err) {
    res.status(502).json({ error: `Equora upstream request failed: ${String(err)}` })
  }
}

export async function forwardGetStatus(req: Request, res: Response): Promise<void> {
  const config = await configured()
  if (!config) {
    res.status(400).json({ error: 'Equora is not configured.' })
    return
  }
  const externalId = String(req.body?.externalId ?? '').trim()
  if (!externalId) {
    res.status(400).json({ error: 'externalId is required.' })
    return
  }
  try {
    const rawBody = JSON.stringify({ external_ids: [externalId] })
    const { ok, status, json } = await equoraFetch(config, '/api/intake/status', rawBody)
    if (!ok) {
      res.status(status).json({ error: `Equora status check failed: ${status}` })
      return
    }
    const data = json as { tickets: Array<{ task_id?: number; external_id: string; found: boolean; state?: string; assignee?: string | null; ticket_url?: string | null; board_pending?: boolean }> }
    const ticket = data.tickets?.[0]
    if (!ticket || !ticket.found) {
      res.status(404).json({ error: `Equora has no ticket with external id "${externalId}".` })
      return
    }
    res.json(ticketView(ticket))
  } catch (err) {
    res.status(502).json({ error: `Equora upstream request failed: ${String(err)}` })
  }
}

export async function forwardPostEvent(req: Request, res: Response): Promise<void> {
  const config = await configured()
  if (!config) {
    res.status(400).json({ error: 'Equora is not configured.' })
    return
  }
  const externalId = String(req.body?.externalId ?? '').trim()
  const action = String(req.body?.action ?? 'comment')
  const text = String(req.body?.text ?? '')
  if (!externalId) {
    res.status(400).json({ error: 'externalId is required.' })
    return
  }
  try {
    const rawBody = JSON.stringify({ external_id: externalId, action, text })
    const { ok, status, json } = await equoraFetch(config, '/api/intake/event', rawBody)
    if (!ok) {
      const detail = json && typeof json === 'object' && 'detail' in json ? String((json as { detail: unknown }).detail) : ''
      res.status(status).json({ error: `Equora ${action} failed: ${status}${detail ? ` — ${detail}` : ''}` })
      return
    }
    const data = json as { task_id?: number; external_id: string; state?: string; assignee?: string | null; ticket_url?: string | null; board_pending?: boolean; warning?: string | null }
    if (req.user && action === 'comment') {
      logAudit({
        actorId: req.user.id,
        actorUsername: req.user.username,
        role: req.user.role,
        action: 'ticket_comment',
        targetType: 'ticket',
        targetId: externalId,
        targetLabel: externalId,
        teamIds: [],
        details: text.slice(0, 200),
        env: null,
      })
    }
    res.json({ ...ticketView(data), warning: data.warning || null })
  } catch (err) {
    res.status(502).json({ error: `Equora upstream request failed: ${String(err)}` })
  }
}
