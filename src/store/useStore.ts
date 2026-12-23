import { create } from 'zustand'
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware'
import { uid } from '../lib/id'
import { createNode, createEdge } from '../lib/nodeFactory'
import { autoLayout } from '../lib/layout'
import { getSymphonyTemplate, listJobsForTemplate, getJobDetail } from '../lib/symphonyConnector'
import { envHeader } from '../lib/env'
import { resolveCycleForTimestamp, getTemplateRegressionGroups } from '../lib/selectors'
import { useAuthStore } from './useAuthStore'
import { createAzureDevOpsWorkItem, getTicketStatus, postFollowUpComment, ticketUrl, uploadAzureDevOpsAttachment } from '../lib/devopsConnector'
import { createSeedData } from './seed'
import type {
  Cycle,
  ExportPayload,
  FlowEdge,
  FlowNode,
  NewTicketInput,
  RaiseTicketInput,
  RegressionGroup,
  Run,
  SymphonyTemplateDetail,
  Team,
  Template,
  Ticket,
  TicketStatus,
} from '../types'

const seed = createSeedData()

// Runs at most `concurrency` of `fn` at once instead of either waiting for
// each one in turn (slow once a template has dozens of historical jobs) or
// firing all of them at once (confirmed live: 31 simultaneous requests
// through the Symphony proxy triggered "Failed to fetch" — a connection
// limit on the real upstream, not this app). A small worker pool is the
// middle ground.
async function mapWithConcurrency<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results
}

// Persisted to this app's own backend (server/) instead of localStorage, so
// both the admin and the read-only viewer see the same shared data even
// from different machines. The backend itself is "dumb" — just a JSON blob
// behind session auth — so this is the only place that talks to it; every
// action above keeps mutating local state via `set()` exactly as before,
// and persist's own setItem call (triggered by that `set()`) is what pushes
// the result to the backend. A viewer's PUT gets rejected (403, admin-only)
// server-side — enforced there, not just by hiding buttons in the UI.
const STORE_VERSION = 8

interface PersistedState {
  templates: Template[]
  cycles: Cycle[]
  activeCycleId: string | null
  groups: RegressionGroup[]
  teams: Team[]
}

// Tracks in-flight writes to /api/state so a tab refresh/close right after a
// change can warn before discarding it instead of silently losing it — see
// the beforeunload listener and backendStorage.setItem below.
let pendingWriteCount = 0
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (pendingWriteCount <= 0) return
    e.preventDefault()
    e.returnValue = ''
  })
}

const STATE_LOAD_RETRY_DELAYS_MS = [400, 900, 1800]

const backendStorage: StateStorage = {
  getItem: async () => {
    // A 401 right here, immediately after login, is usually a race rather
    // than a real auth failure: the login response's Set-Cookie has reached
    // the browser, but (behind a load balancer fronting more than one
    // backend instance without session affinity) this very next request can
    // land on an instance whose in-memory session map hasn't seen that
    // token yet. A 502/503/504 during a brief backend restart is the same
    // shape of problem — transient, not "you're not logged in." Retrying a
    // few times here means the "Loading regression data…" screen just takes
    // a beat longer instead of flashing a scary error the user has to
    // manually retry past. Only exhausting every attempt is a real failure.
    let lastStatus = 0
    for (let attempt = 0; attempt <= STATE_LOAD_RETRY_DELAYS_MS.length; attempt++) {
      const res = await fetch('/api/state', { credentials: 'include', headers: envHeader() })
      if (res.ok) {
        const data = await res.json()
        return JSON.stringify({ state: data, version: STORE_VERSION })
      }
      lastStatus = res.status
      if (attempt < STATE_LOAD_RETRY_DELAYS_MS.length) {
        await new Promise((resolve) => setTimeout(resolve, STATE_LOAD_RETRY_DELAYS_MS[attempt]))
      }
    }
    // The server always returns a valid body on success (DEFAULT_STATE at
    // worst) — it never legitimately has "no state" — so getting here means
    // every retry also failed. Throwing instead of returning null matters:
    // zustand's persist treats a null getItem as "no data, keep whatever's
    // already in memory" and still marks hydration as finished successfully
    // — which used to mean a transient failure here silently left the
    // seed/mock demo data on screen with no error shown at all.
    throw new Error(`Failed to load state (${lastStatus})`)
  },
  setItem: async (_name, value) => {
    const { state } = JSON.parse(value) as { state: unknown }
    const body = JSON.stringify(state)
    pendingWriteCount++
    try {
      await fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...envHeader() },
        credentials: 'include',
        // Every set() in this store fires this PUT in the background —
        // nothing awaits it — so a tab refresh right after making a change
        // can cancel it mid-flight before the server ever sees it; logging
        // back in then correctly shows the last state the server DID
        // receive, which looks like "my latest change disappeared." keepalive
        // tells the browser to finish sending this even if the page is
        // being unloaded, same mechanism as a beforeunload analytics ping.
        // It has a hard ~64KB combined-body limit in Chromium (the request
        // throws synchronously over that), so it's skipped for a large state
        // blob rather than risk a write silently failing instead of racing.
        keepalive: body.length < 60_000,
        body,
      })
    } finally {
      pendingWriteCount--
    }
  },
  removeItem: async () => {},
}

// zustand's persist has no error-aware hook other than the `onRehydrateStorage`
// factory below (fixed at persist() setup time), so App.tsx can't just pass a
// callback into `rehydrate()` itself — this tiny pub/sub bridges that gap.
type HydrationErrorListener = (message: string | null) => void
const hydrationErrorListeners = new Set<HydrationErrorListener>()
export function onHydrationError(cb: HydrationErrorListener): () => void {
  hydrationErrorListeners.add(cb)
  return () => hydrationErrorListeners.delete(cb)
}

function defaultCycleLabel(): string {
  return new Date().toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
}

function mirroredNodesAndEdges(
  symphonyTemplate: SymphonyTemplateDetail,
  existingInfoNode?: FlowNode
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const infoNode = existingInfoNode || createNode('regressionInfo', symphonyTemplate.nodes.length)
  infoNode.id = 'info'
  const nodes = autoLayout([...symphonyTemplate.nodes, infoNode])
  const edges = [
    ...symphonyTemplate.edges.map(([s, t]) => createEdge(s, t)),
    createEdge(symphonyTemplate.nodes[symphonyTemplate.nodes.length - 1].id, infoNode.id),
  ]
  return { nodes, edges }
}

interface SyncResult {
  added: number
  updated: number
}

interface ImportResult {
  mode: 'replace' | 'merge'
  addedTemplates?: number
  addedRuns?: number
}

export interface StoreState {
  templates: Template[]
  cycles: Cycle[]
  activeCycleId: string | null
  // Set by the 10-minute background auto-sync (and manual "Sync all")
  // so the sidebar can show it's actually running, not just assumed to be.
  lastAutoSyncAt: number | null
  // User-defined sets of tracked templates (e.g. "Azure rollout") for
  // cumulative progress tracking — separate from Symphony's own group
  // field, which is this app's call, not Symphony's.
  groups: RegressionGroup[]
  // Which team owns each template — a separate, single-pick dimension from
  // Regression Groups above. Purely organizational: a filter, not an
  // access boundary — every team's templates stay visible to everyone.
  teams: Team[]

  createGroup: (name: string) => string
  renameGroup: (groupId: string, name: string) => void
  deleteGroup: (groupId: string) => void
  toggleTemplateInGroup: (groupId: string, templateId: string) => void

  createTeam: (name: string) => string
  renameTeam: (teamId: string, name: string) => void
  deleteTeam: (teamId: string) => void
  setTemplateTeam: (templateId: string, teamId: string | null) => void
  setTeamRegressionBudget: (teamId: string, days: number | null) => void

  exportState: (cycleId?: string) => ExportPayload
  importState: (payload: unknown) => ImportResult

  trackSymphonyTemplate: (symphonyTemplateId: string, teamId?: string | null) => Promise<string | null>
  refreshTemplateStructure: (id: string) => Promise<void>
  updateTemplateFlow: (id: string, nodes: FlowNode[], edges: FlowEdge[]) => void
  deleteTemplate: (id: string) => void
  syncJobResults: (id: string, options?: { limit?: number }) => Promise<SyncResult>
  syncAllTemplates: () => Promise<SyncResult>

  logTicket: (templateId: string, ticketData: NewTicketInput) => Promise<void>
  raiseTicketForNode: (templateId: string, input: RaiseTicketInput, organization: string) => Promise<void>
  updateTicket: (templateId: string, ticketId: string, patch: Partial<{ status: TicketStatus }>) => void
  syncTicketFromBoard: (templateId: string, ticketId: string) => Promise<void>
  syncAllTicketsFromBoard: () => Promise<void>
  followUpOnTicket: (templateId: string, ticketId: string) => Promise<{ ok: boolean; postedAt: number; text: string; url: string } | undefined>

  startNewCycle: (label?: string) => void
}

export const useStore = create<StoreState>()(
  persist(
    (set, get) => ({
      templates: seed.templates,
      cycles: seed.cycles,
      activeCycleId: seed.activeCycleId,
      lastAutoSyncAt: null,
      groups: [],
      teams: [],

      createGroup: (name) => {
        const newGroup: RegressionGroup = { id: uid('group'), name: name.trim() || 'Untitled group', templateIds: [] }
        set((s) => ({ groups: [...s.groups, newGroup] }))
        return newGroup.id
      },
      renameGroup: (groupId, name) => {
        const trimmed = name.trim()
        if (!trimmed) return
        set((s) => ({ groups: s.groups.map((g) => (g.id === groupId ? { ...g, name: trimmed } : g)) }))
      },
      deleteGroup: (groupId) => {
        set((s) => ({ groups: s.groups.filter((g) => g.id !== groupId) }))
      },
      toggleTemplateInGroup: (groupId, templateId) => {
        set((s) => ({
          groups: s.groups.map((g) => {
            if (g.id !== groupId) return g
            const has = g.templateIds.includes(templateId)
            return { ...g, templateIds: has ? g.templateIds.filter((id) => id !== templateId) : [...g.templateIds, templateId] }
          }),
        }))
      },

      createTeam: (name) => {
        const newTeam: Team = { id: uid('team'), name: name.trim() || 'Untitled team', regressionBudgetDays: null }
        set((s) => ({ teams: [...s.teams, newTeam] }))
        return newTeam.id
      },
      renameTeam: (teamId, name) => {
        const trimmed = name.trim()
        if (!trimmed) return
        set((s) => ({ teams: s.teams.map((tm) => (tm.id === teamId ? { ...tm, name: trimmed } : tm)) }))
      },
      // null clears the deadline entirely — that team's tile then only ever
      // shows progress, never "Overdue". Each team runs this independently,
      // so there's no shared app-wide value to fall back to.
      setTeamRegressionBudget: (teamId, days) => {
        set((s) => ({
          teams: s.teams.map((tm) => (tm.id === teamId ? { ...tm, regressionBudgetDays: days !== null && days > 0 ? Math.round(days) : null } : tm)),
        }))
      },
      // Deleting a team doesn't untrack its templates — same reasoning as
      // deleteGroup — it just clears their team assignment back to none.
      deleteTeam: (teamId) => {
        set((s) => ({
          teams: s.teams.filter((tm) => tm.id !== teamId),
          templates: s.templates.map((t) => (t.teamId === teamId ? { ...t, teamId: null } : t)),
        }))
      },
      setTemplateTeam: (templateId, teamId) => {
        set((s) => ({ templates: s.templates.map((t) => (t.id === templateId ? { ...t, teamId } : t)) }))
      },

      // Backup/restore (and the eventual migration path onto a real
      // backend). With no cycleId, this is a full snapshot — every cycle,
      // every tracked template (nodes, run history, tickets), every group —
      // round-tripping through export then import on an empty app
      // reproduces the exact same state. With a cycleId, it's a lighter,
      // shareable slice: every template kept in full (structure), but each
      // one's run history/tickets trimmed to just that cycle.
      exportState: (cycleId) => {
        const { templates, cycles, activeCycleId, groups, teams } = get()
        if (!cycleId) {
          return { kind: 'full', schemaVersion: 1, exportedAt: Date.now(), data: { templates, cycles, activeCycleId, groups, teams } }
        }
        const cycle = cycles.find((c) => c.id === cycleId)
        const scopedTemplates = templates.map((t) => ({
          ...t,
          runHistory: t.runHistory.filter((r) => r.cycleId === cycleId),
          tickets: t.tickets.filter((tk) => tk.cycleId === cycleId),
        }))
        return { kind: 'cycle', schemaVersion: 1, exportedAt: Date.now(), cycleId, data: { cycle, templates: scopedTemplates, groups, teams } }
      },

      // A "full" export replaces everything outright — the guaranteed-exact
      // round trip. A "cycle" export merges instead: existing templates
      // (matched by symphonyTemplateId, since local ids are random per
      // track) gain whatever runs/tickets they're missing; templates not
      // already tracked get added whole. Group membership is remapped
      // through the same match so it still points at the right template
      // even when its local id differs between the two app instances.
      //
      // `payload` is untrusted — it's whatever JSON a person picked from
      // disk — so this is deliberately defensive rather than trusting it
      // matches ExportPayload.
      importState: (payload) => {
        const parsed = payload as Partial<ExportPayload> | null | undefined
        if (!parsed?.data) throw new Error('Not a recognized export file')

        if (parsed.kind === 'full') {
          const { templates, cycles, activeCycleId, groups, teams } = parsed.data as Extract<ExportPayload, { kind: 'full' }>['data']
          set({
            templates: templates || [],
            cycles: cycles || [],
            activeCycleId: activeCycleId || cycles?.[0]?.id || null,
            groups: groups || [],
            teams: teams || [],
          })
          return { mode: 'replace' }
        }

        const cycleData = parsed.data as Extract<ExportPayload, { kind: 'cycle' }>['data']
        let addedTemplates = 0
        let addedRuns = 0
        set((s) => {
          const cycles = cycleData.cycle && !s.cycles.some((c) => c.id === cycleData.cycle!.id) ? [...s.cycles, cycleData.cycle] : s.cycles

          // Teams are remapped by name (same reasoning as groups below) before
          // templates are merged, since each incoming template's teamId needs
          // to land on the right local team id, not the exporting instance's.
          const teamByName = new Map(s.teams.map((tm) => [tm.name, tm]))
          const mergedTeams = [...s.teams]
          const teamIdRemap = new Map<string, string>()
          ;(cycleData.teams || []).forEach((incoming) => {
            const existing = teamByName.get(incoming.name)
            if (existing) {
              teamIdRemap.set(incoming.id, existing.id)
              return
            }
            mergedTeams.push({ ...incoming, regressionBudgetDays: incoming.regressionBudgetDays ?? null })
            teamIdRemap.set(incoming.id, incoming.id)
          })
          const remapTeamId = (teamId: string | null) => (teamId ? (teamIdRemap.get(teamId) ?? null) : null)

          const bySymId = new Map(s.templates.map((t) => [t.symphonyTemplateId, t]))
          const idRemap = new Map<string, string>()
          const mergedTemplates = [...s.templates]

          ;(cycleData.templates || []).forEach((incoming) => {
            const existing = bySymId.get(incoming.symphonyTemplateId)
            if (!existing) {
              mergedTemplates.push({ ...incoming, teamId: remapTeamId(incoming.teamId) })
              idRemap.set(incoming.id, incoming.id)
              addedTemplates++
              addedRuns += incoming.runHistory.length
              return
            }
            idRemap.set(incoming.id, existing.id)
            const runIds = new Set(existing.runHistory.map((r) => r.id))
            const newRuns = incoming.runHistory.filter((r) => !runIds.has(r.id))
            const ticketIds = new Set(existing.tickets.map((tk) => tk.id))
            const newTickets = incoming.tickets.filter((tk) => !ticketIds.has(tk.id))
            addedRuns += newRuns.length
            const idx = mergedTemplates.findIndex((t) => t.id === existing.id)
            mergedTemplates[idx] = {
              ...existing,
              runHistory: [...existing.runHistory, ...newRuns],
              tickets: [...existing.tickets, ...newTickets],
            }
          })

          const byName = new Map(s.groups.map((g) => [g.name, g]))
          const mergedGroups = [...s.groups]
          ;(cycleData.groups || []).forEach((incoming) => {
            const remappedIds = incoming.templateIds.map((id) => idRemap.get(id) ?? id)
            const existing = byName.get(incoming.name)
            if (!existing) {
              mergedGroups.push({ ...incoming, templateIds: remappedIds })
              return
            }
            const idx = mergedGroups.findIndex((g) => g.id === existing.id)
            mergedGroups[idx] = { ...existing, templateIds: [...new Set([...existing.templateIds, ...remappedIds])] }
          })

          return { cycles, templates: mergedTemplates, groups: mergedGroups, teams: mergedTeams }
        })
        return { mode: 'merge', addedTemplates, addedRuns }
      },

      // Pulls a template's real structure from Symphony and starts
      // tracking it here — this is how a template enters the regression
      // dashboard; nothing gets hand-built on a blank canvas anymore.
      // Which GROUP (cloud, or a project) it belongs to comes from
      // Symphony too — this app never infers it from the nodes.
      trackSymphonyTemplate: async (symphonyTemplateId, teamId) => {
        const symphonyTemplate = await getSymphonyTemplate(symphonyTemplateId)
        if (!symphonyTemplate) return null
        const infoNode = createNode('regressionInfo', symphonyTemplate.nodes.length)
        const { nodes, edges } = mirroredNodesAndEdges(symphonyTemplate, infoNode)
        const template: Template = {
          id: uid('tpl'),
          symphonyTemplateId: symphonyTemplate.id,
          symphonyTemplateName: symphonyTemplate.name,
          symphonyGroup: symphonyTemplate.group,
          symphonyOwner: symphonyTemplate.owner,
          symphonyStatus: symphonyTemplate.status,
          symphonyEverRun: symphonyTemplate.everRun,
          description: symphonyTemplate.description,
          nodes,
          edges,
          runHistory: [],
          tickets: [],
          lastSyncedAt: Date.now(),
          createdAt: Date.now(),
          updatedAt: Date.now(),
          teamId: teamId ?? null,
        }
        set((s) => ({ templates: [...s.templates, template] }))
        // Pull in just the latest job right away, instead of showing an
        // empty "Not run" state until the user manually clicks Sync — capped
        // to one job so tracking stays fast; "Sync job results" afterwards
        // does the full history.
        await get().syncJobResults(template.id, { limit: 1 })
        return template.id
      },

      // Re-pulls a template's structure (and group) from Symphony without
      // touching the regression metadata, run history or tickets this app
      // owns — for when the real flow changes on Symphony's side.
      refreshTemplateStructure: async (id) => {
        const template = get().templates.find((t) => t.id === id)
        if (!template) return
        const symphonyTemplate = await getSymphonyTemplate(template.symphonyTemplateId)
        if (!symphonyTemplate) return
        const infoNode = template.nodes.find((n) => n.type === 'regressionInfo')
        const { nodes, edges } = mirroredNodesAndEdges(symphonyTemplate, infoNode)
        set((s) => ({
          templates: s.templates.map((t) =>
            t.id === id
              ? {
                  ...t,
                  nodes,
                  edges,
                  symphonyTemplateName: symphonyTemplate.name,
                  symphonyGroup: symphonyTemplate.group,
                  symphonyOwner: symphonyTemplate.owner,
                  symphonyStatus: symphonyTemplate.status,
                  symphonyEverRun: symphonyTemplate.everRun,
                  description: symphonyTemplate.description,
                  lastSyncedAt: Date.now(),
                }
              : t
          ),
        }))
      },

      // Persists local canvas edits — in practice just node position drags
      // and the Template Info node's own data, since everything else is a
      // read-only mirror of Symphony's structure.
      updateTemplateFlow: (id, nodes, edges) => {
        set((s) => ({
          templates: s.templates.map((t) => (t.id === id ? { ...t, nodes, edges, updatedAt: Date.now() } : t)),
        }))
      },

      deleteTemplate: (id) => {
        set((s) => ({ templates: s.templates.filter((t) => t.id !== id) }))
      },

      // Syncs by job id: lists which jobs exist for this template, then —
      // only for ones not already ingested — fetches that job's full
      // per-node detail (pass/fail, and a log for anything that failed).
      // This is what "Run regression" used to fake with a random
      // pass/fail; now it's just reflecting what Symphony actually ran.
      // `limit` caps how many of the latest jobs get pulled in — used right
      // after tracking to show the latest job fast (one round trip) instead
      // of the full history; the manual Sync button omits it for a full sync.
      syncJobResults: async (id, options) => {
        const limit = options?.limit
        const template = get().templates.find((t) => t.id === id)
        if (!template) return { added: 0, updated: 0 }
        let jobs = await listJobsForTemplate(template.symphonyTemplateId)
        if (limit) jobs = jobs.slice(0, limit)
        const existingById = new Map(template.runHistory.map((r) => [r.id, r]))
        const cycles = get().cycles

        // A run already captured mid-execution (overallStatus not yet
        // Success/Failed) is NOT done — Symphony keeps going after that
        // snapshot, so re-fetch it on every sync until it reaches a
        // terminal state, instead of freezing it at whatever it looked
        // like the first time it was seen.
        //
        // overallStatus alone isn't trustworthy for this, though — confirmed
        // live: a Terraform-style run paused awaiting manual approval can
        // report an overall status of "Failed" while every node is still
        // sitting at "Planned"/"Awaiting", nothing actually executed yet.
        // Trusting overallStatus alone would freeze that run as done forever
        // once approved and actually run. So a run only counts as genuinely
        // finished if its own last-seen per-node status text doesn't still
        // show something non-terminal.
        const PENDING_NODE_STATUS = /planned|awaiting|pending|queued/i
        const isGenuinelyDone = (run: Run | undefined): boolean => {
          if (!run) return false
          if (run.overallStatus !== 'Success' && run.overallStatus !== 'Failed') return false
          return !Object.values(run.liveStatus || {}).some((s) => PENDING_NODE_STATUS.test(s))
        }
        //
        // Detail fetches run a few at a time (mapWithConcurrency) —
        // listJobsForTemplate no longer has the real API narrow the job
        // list server-side (see its own comment), so a template with a
        // long history can mean dozens of these in one sync. Fully
        // sequential made a first sync take over a minute against ~30
        // historical jobs; firing all of them at once instead got
        // "Failed to fetch" from the real Symphony host partway through —
        // a connection limit on its side, confirmed live.
        const jobsNeedingDetail = jobs.filter((job) => !isGenuinelyDone(existingById.get(job.jobId)))
        const details = await mapWithConcurrency(jobsNeedingDetail, 4, (job) => getJobDetail(job.jobId))
        const newRuns: Run[] = []
        const updatedRuns = new Map<string | number, Run>()
        jobsNeedingDetail.forEach((job, i) => {
          const detail = details[i]
          const existing = existingById.get(job.jobId)
          const failedStep = Object.values(detail.steps || {}).find((s) => s.status === 'fail')
          const run: Run = {
            id: job.jobId,
            timestamp: job.finishedAt,
            overallStatus: job.status,
            // Driven by when the job actually finished, not frozen at
            // whichever cycle was active the first time this app noticed
            // it — a job still Awaiting/On Hold when first synced used to
            // stay pinned to that stale cycle forever even once it
            // completed well into a later one. Recomputed on every sync a
            // non-terminal run goes through (see isGenuinelyDone below), so
            // it naturally lands in the right cycle once it's actually done.
            cycleId: resolveCycleForTimestamp(cycles, job.finishedAt),
            results: detail.steps || {},
            // Real Symphony status text per node (e.g. "Running", "Planned")
            // for nodes that aren't pass/fail yet — lets the UI show what's
            // actually happening instead of a generic "not reached".
            liveStatus: detail.nodeStatusText || {},
            failureReason: failedStep?.reason || null,
          }
          if (existing) updatedRuns.set(job.jobId, run)
          else newRuns.push(run)
        })

        set((s) => ({
          templates: s.templates.map((t) =>
            t.id === id
              ? {
                  ...t,
                  runHistory: [...t.runHistory.map((r) => updatedRuns.get(r.id) ?? r), ...newRuns],
                  lastSyncedAt: Date.now(),
                  updatedAt: Date.now(),
                }
              : t
          ),
        }))
        return { added: newRuns.length, updated: updatedRuns.size }
      },

      // Syncs every tracked template, one at a time — what the 10-minute
      // background auto-sync calls, and reusable for a manual "sync
      // everything" action later. Errors on one template (e.g. a transient
      // network hiccup) don't stop the rest from syncing.
      syncAllTemplates: async () => {
        const ids = get().templates.map((t) => t.id)
        let added = 0
        let updated = 0
        for (const id of ids) {
          try {
            const result = await get().syncJobResults(id)
            added += result.added
            updated += result.updated
          } catch {
            // Leave this template as-is and keep going — a real sync error
            // for it will surface next time its own page is opened.
          }
        }
        set({ lastAutoSyncAt: Date.now() })
        return { added, updated }
      },

      // A ticket is logged AFTER you know the result — either against a
      // specific failed job (runId set) or as a general/backlog item
      // (runId: null). Its cycle is inherited from that job's run, or
      // defaults to whichever cycle is currently active. The board link
      // is derived from system + ticket id so it's clickable immediately.
      logTicket: async (templateId, ticketData) => {
        const newId = uid('ticket')
        set((s) => ({
          templates: s.templates.map((t) => {
            if (t.id !== templateId) return t
            const run = ticketData.runId ? t.runHistory.find((r) => r.id === ticketData.runId) : null
            const cycleId = run ? run.cycleId : s.activeCycleId || ''
            const now = Date.now()
            const entry = {
              id: newId,
              ...ticketData,
              nodeId: null,
              cycleId,
              boardState: null,
              url: ticketUrl(ticketData.system, ticketData.ticketId, ticketData.organization),
              lastActivityAt: now,
              createdAt: now,
            }
            return { ...t, tickets: [...(t.tickets || []), entry] }
          }),
        }))
        // Linked to a real org — pull its assignee/status/summary in right
        // away instead of waiting for the next manual or 15-minute sync.
        if (ticketData.system === 'Azure DevOps' && ticketData.organization) {
          try {
            await get().syncTicketFromBoard(templateId, newId)
          } catch {
            // Leave it as freshly logged — the ticket's own Sync button
            // can retry, same as any other failed board sync.
          }
        }
      },

      // Raises a brand-new work item on the board — the "Raise ticket"
      // button next to a failed node's log. Unlike logTicket (which links
      // an id that already exists), this creates the ticket on the board
      // first and only adds it locally once that's confirmed, so a failed
      // create never leaves a fake, unlinked ticket behind.
      raiseTicketForNode: async (templateId, input, organization) => {
        const template = get().templates.find((t) => t.id === templateId)
        const raisedFromRun = input.runId !== null ? (template?.runHistory.find((r) => r.id === input.runId) ?? null) : null
        const node = template?.nodes.find((n) => n.id === input.nodeId) ?? null
        const nodeResult = raisedFromRun && input.nodeId ? raisedFromRun.results[input.nodeId] : undefined
        const team = template?.teamId ? (get().teams.find((tm) => tm.id === template.teamId) ?? null) : null
        const groupName = template ? getTemplateRegressionGroups(get().groups, template.id) : 'Ungrouped'
        // Whoever has the "Raise ticket" button clicked — for an SSO login
        // this is already the real email (see server/src/auth.ts's
        // loginViaSso); a local account's username may not be, there's no
        // separate email field for those today.
        const requestor = useAuthStore.getState().username || 'Unknown'

        // Every ticket raised from a node failure carries which team owns
        // the template it came from, right in the title — "[Cloud] ..." —
        // so triage doesn't need this app open just to route the ticket to
        // the right team. Team/Group/Requestor themselves are sent as their
        // own fields (see meta below), not folded into the description
        // text, so the board can render them distinctly from the raw log.
        const title = team ? `[${team.name}] ${input.title}` : input.title
        const meta = { team: team?.name ?? 'Unassigned', group: groupName, requestor }

        // Best-effort: a failed PDF build or upload shouldn't block raising
        // the ticket itself — the node's log is already in the description
        // either way, the PDF is a bonus attachment.
        let attachment: { url: string; name: string } | undefined
        try {
          // Dynamically imported: jsPDF pulls in html2canvas transitively,
          // ~230kB that every page was otherwise loading eagerly just to
          // have this ready for the rare "raise ticket" click.
          const { buildFailureReportPdf } = await import('../lib/ticketReport')
          const pdf = buildFailureReportPdf({
            teamName: team?.name ?? null,
            groupName,
            requestor,
            templateName: template?.symphonyTemplateName ?? '',
            symphonyTemplateId: template?.symphonyTemplateId ?? '',
            jobId: input.runId,
            runTimestamp: raisedFromRun?.timestamp ?? null,
            nodeLabel: node?.data.label ?? input.scenario ?? '',
            nodeService: node?.data.service ?? null,
            nodeOperation: node?.data.operation ?? null,
            scenario: input.scenario || node?.data.label || '',
            reason: nodeResult?.reason ?? null,
            log: nodeResult?.log ?? input.description,
          })
          const fileName = `regression-failure-${templateId}-${input.nodeId || 'node'}.pdf`
          const uploaded = await uploadAzureDevOpsAttachment(organization, fileName, pdf)
          attachment = { url: uploaded.url, name: fileName }
        } catch {
          // Raise the ticket without the attachment — see comment above.
        }

        const created = await createAzureDevOpsWorkItem(organization, title, input.description, meta, attachment)
        const newId = uid('ticket')
        set((s) => ({
          templates: s.templates.map((t) => {
            if (t.id !== templateId) return t
            const run = input.runId ? t.runHistory.find((r) => r.id === input.runId) : null
            const cycleId = run ? run.cycleId : s.activeCycleId || ''
            const now = Date.now()
            const entry: Ticket = {
              id: newId,
              runId: input.runId,
              nodeId: input.nodeId,
              cycleId,
              ticketId: created.ticketId,
              system: 'Azure DevOps',
              organization,
              severity: 'Medium',
              status: created.status,
              boardState: created.boardState,
              assignee: '',
              scenario: input.scenario,
              summary: title,
              url: created.url,
              lastActivityAt: now,
              createdAt: now,
            }
            return { ...t, tickets: [...(t.tickets || []), entry] }
          }),
        }))
      },

      updateTicket: (templateId, ticketId, patch) => {
        // A hand-set status change is itself activity on the ticket — stamp
        // lastActivityAt so "closed just now" actually counts toward
        // resolution-time stats instead of looking like it closed the
        // instant it was raised (or never closed at all, if createdAt and
        // lastActivityAt were still equal from creation).
        set((s) => ({
          templates: s.templates.map((t) =>
            t.id === templateId
              ? { ...t, tickets: t.tickets.map((tk) => (tk.id === ticketId ? { ...tk, ...patch, lastActivityAt: Date.now() } : tk)) }
              : t
          ),
        }))
      },

      // Pulls the ticket's live state from the board — this is how a
      // status change made directly on the board (not through this app)
      // shows up here.
      syncTicketFromBoard: async (templateId, ticketId) => {
        const template = get().templates.find((t) => t.id === templateId)
        const ticket = template?.tickets.find((tk) => tk.id === ticketId)
        if (!ticket) return
        const board = await getTicketStatus({
          system: ticket.system,
          ticketId: ticket.ticketId,
          organization: ticket.organization,
          currentStatus: ticket.status,
        })
        set((s) => ({
          templates: s.templates.map((t) =>
            t.id === templateId
              ? {
                  ...t,
                  tickets: t.tickets.map((tk) => {
                    if (tk.id !== ticketId) return tk
                    const assignee = board.assignee || tk.assignee
                    return {
                      ...tk,
                      status: board.status,
                      boardState: board.boardState,
                      assignee,
                      // First moment this ticket had a real assignee — stamped
                      // once, on whichever sync first sees one, so "time to
                      // pick up" has a real start point without needing a
                      // dedicated endpoint for board-side assignment.
                      assignedAt: !tk.assignedAt && assignee ? Date.now() : tk.assignedAt,
                      summary: board.summary || tk.summary,
                      lastActivityAt: board.lastActivityAt,
                      url: board.url,
                    }
                  }),
                }
              : t
          ),
        }))
      },

      // Same, for every ticket across every template — the dashboard's
      // "Sync all tickets" action.
      syncAllTicketsFromBoard: async () => {
        const pairs: [string, string][] = []
        get().templates.forEach((t) => t.tickets.forEach((tk) => pairs.push([t.id, tk.id])))
        for (const [templateId, ticketId] of pairs) {
          try {
            await get().syncTicketFromBoard(templateId, ticketId)
          } catch {
            // One bad/renamed/deleted work item shouldn't stop the rest of
            // the board from syncing — same reasoning as syncAllTemplates.
          }
        }
      },

      // Posts a comment on the board tagging the assignee and asking for
      // a status update — the "Follow up" button. Resets the staleness
      // clock the same way a real new comment would.
      followUpOnTicket: async (templateId, ticketId) => {
        const template = get().templates.find((t) => t.id === templateId)
        const ticket = template?.tickets.find((tk) => tk.id === ticketId)
        if (!ticket) return undefined
        const result = await postFollowUpComment({ system: ticket.system, ticketId: ticket.ticketId, organization: ticket.organization })
        set((s) => ({
          templates: s.templates.map((t) =>
            t.id === templateId
              ? {
                  ...t,
                  tickets: t.tickets.map((tk) =>
                    tk.id === ticketId ? { ...tk, lastActivityAt: result.postedAt, lastFollowUpAt: result.postedAt } : tk
                  ),
                }
              : t
          ),
        }))
        return result
      },

      // Closes the current cycle and opens a new one. All future syncs
      // stamp against the new cycle; past runs keep pointing at the one
      // they actually happened in, so history and trend stay intact.
      startNewCycle: (label) => {
        const now = Date.now()
        const newCycle: Cycle = { id: uid('cycle'), label: label?.trim() || defaultCycleLabel(), startedAt: now, closedAt: null }
        set((s) => ({
          cycles: [...s.cycles.map((c) => (c.id === s.activeCycleId ? { ...c, closedAt: now } : c)), newCycle],
          activeCycleId: newCycle.id,
        }))
      },
    }),
    {
      name: 'vertex-regression-studio',
      storage: createJSONStorage<PersistedState>(() => backendStorage),
      version: STORE_VERSION,
      // Hydration now depends on being logged in (the backend 401s an
      // unauthenticated GET) — App.tsx calls `useStore.persist.rehydrate()`
      // itself right after login succeeds, instead of this running
      // automatically at module load.
      skipHydration: true,
      // Fires on every rehydrate() call (initial post-login load AND the
      // viewer's 60s background refresh), with `error` set only when
      // getItem threw. Note zustand's own hydrate() swallows that rejection
      // internally (its promise chain always resolves), so this is the only
      // way to learn a rehydrate attempt actually failed.
      onRehydrateStorage: () => (_state, error) => {
        const message = error ? (error instanceof Error ? error.message : String(error)) : null
        hydrationErrorListeners.forEach((cb) => cb(message))
      },
      // lastAutoSyncAt is this browser's own observation of when ITS
      // auto-sync last ran, not shared app data — excluded so a viewer's
      // tab doesn't overwrite it with its own (never-running) null.
      partialize: (s): PersistedState => ({
        templates: s.templates,
        cycles: s.cycles,
        activeCycleId: s.activeCycleId,
        groups: s.groups,
        teams: s.teams,
      }),
      migrate: (persisted, version): PersistedState => {
        // Pre-v5 templates had no per-node/group model and tickets had no
        // board url or activity timestamp — that shape doesn't reconcile
        // with this one, so start clean rather than trying to reshape it.
        let state: PersistedState =
          version < 5
            ? { templates: seed.templates, cycles: seed.cycles, activeCycleId: seed.activeCycleId, groups: [], teams: [] }
            : (persisted as PersistedState)
        // v6: every run's cycleId used to get locked in the first time this
        // app ever saw that job id, even if the job was still
        // Awaiting/Planned/On Hold back then — a job that only finished
        // after a new cycle had already started stayed stuck counting
        // toward the old, closed cycle forever. Re-derive every run's
        // cycleId from its own finish timestamp against each cycle's real
        // time window instead, once, so existing history lines up too
        // (going forward, syncJobResults does this on every sync already).
        if (version < 6) {
          state = {
            ...state,
            templates: state.templates.map((t) => ({
              ...t,
              runHistory: (t.runHistory || []).map((r) => ({
                ...r,
                cycleId: resolveCycleForTimestamp(state.cycles, r.timestamp),
              })),
            })),
          }
        }
        // v7: Teams — a new, separate grouping dimension from Regression
        // Groups. Nothing to reshape, just backfill what didn't exist yet.
        if (version < 7) {
          state = {
            ...state,
            teams: state.teams || [],
            templates: state.templates.map((t) => ({ ...t, teamId: t.teamId ?? null })),
          }
        }
        // v8: each team now carries its own regression budget (replacing
        // the one fixed, app-wide 2-week constant) — backfill as "no
        // deadline tracked" rather than guessing a number for existing teams.
        if (version < 8) {
          state = {
            ...state,
            teams: (state.teams || []).map((tm) => ({ ...tm, regressionBudgetDays: tm.regressionBudgetDays ?? null })),
          }
        }
        return state
      },
    }
  )
)
