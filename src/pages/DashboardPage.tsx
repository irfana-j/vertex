import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../store/useStore'
import { useAuthStore } from '../store/useAuthStore'
import {
  computeDashboard,
  computeCustomGroupDashboard,
  computeTeamDashboard,
  computeCycleTrend,
  computeNodeFailureInsights,
  computeTeamTicketSla,
  computeTicketPickupStats,
  computeTicketResolutionStats,
  computeTicketsByAssignee,
  getRegressionStage,
  getTicketsForTemplate,
  isTicketOpen,
  isTicketStale,
  daysSinceActivity,
} from '../lib/selectors'
import { getGroupColor, TICKET_STATUSES } from '../data/constants'
import { canSyncFromBoard } from '../lib/devopsConnector'
import { canWriteTeam, hasAnyWriteAccess, isGlobalAdmin } from '../lib/permissions'
import Donut from '../components/dashboard/Donut'
import RollupCard from '../components/dashboard/RollupCard'
import type { CycleTrendPoint, DisplayStatus, TicketStatus } from '../types'

interface TrendChartProps {
  log: CycleTrendPoint[]
  selectedCycleId: string | null
  onSelectCycle?: (cycleId: string) => void
}

function TrendChart({ log, selectedCycleId, onSelectCycle }: TrendChartProps) {
  if (log.length < 2) {
    return (
      <div style={{ color: 'var(--text-faint)', fontSize: 13, padding: '30px 0' }}>
        Start a second regression cycle to see a trend — each point is one full cycle's result.
      </div>
    )
  }
  const w = 560
  const left = 40
  const right = 20
  const top = 10
  const bottom = 170
  const innerW = w - left - right
  const step = innerW / (log.length - 1)
  const yFor = (v: number) => bottom - (v / 100) * (bottom - top)
  const points: [number, number][] = log.map((p, i) => [left + i * step, yFor(p.overallPct)])
  const linePoints = points.map((p) => p.join(',')).join(' ')
  const areaPoints = `${left},${bottom} ${linePoints} ${left + (log.length - 1) * step},${bottom}`
  const last = points[points.length - 1]
  const selected = log.find((p) => p.cycleId === selectedCycleId)
  const selectedPoint = selected ? points[log.indexOf(selected)] : null

  return (
    <svg viewBox={`0 0 ${w} 200`} width="100%" style={{ marginTop: 8, overflow: 'visible' }}>
      <line x1={left} y1={top} x2={left} y2={bottom} stroke="var(--border)" strokeWidth="1" />
      <line x1={left} y1={bottom} x2={w - right} y2={bottom} stroke="var(--border)" strokeWidth="1" />
      <g fontSize="10.5">
        {[0, 20, 40, 60, 80, 100].map((v) => (
          <text key={v} x={left - 8} y={yFor(v) + 3} textAnchor="end">
            {v}
          </text>
        ))}
      </g>
      <g stroke="var(--border)" strokeWidth="1" strokeDasharray="3 4">
        {[20, 40, 60, 80, 100].map((v) => (
          <line key={v} x1={left} y1={yFor(v)} x2={w - right} y2={yFor(v)} />
        ))}
      </g>
      <polygon points={areaPoints} fill="var(--primary)" opacity="0.1" />
      <polyline points={linePoints} fill="none" stroke="var(--primary)" strokeWidth="2.5" />
      {points.map(([x, y], i) => (
        <circle
          key={log[i].cycleId}
          cx={x}
          cy={y}
          r={i === points.length - 1 ? 5.5 : 3.5}
          fill={i === points.length - 1 ? 'var(--surface)' : 'var(--primary)'}
          stroke={i === points.length - 1 ? 'var(--primary)' : 'none'}
          strokeWidth={i === points.length - 1 ? 2.5 : 0}
          style={{ cursor: onSelectCycle ? 'pointer' : 'default' }}
          onClick={() => onSelectCycle?.(log[i].cycleId)}
        />
      ))}
      {selectedPoint && (
        <circle cx={selectedPoint[0]} cy={selectedPoint[1]} r="9" fill="none" stroke="var(--primary)" strokeWidth="1.5" opacity="0.5" />
      )}
      <text x={last[0]} y={last[1] - 12} textAnchor="end" fontSize="12.5" fontWeight="700" fill="var(--primary-dark)">
        {log[log.length - 1].overallPct}%{log[log.length - 1].open ? ' (in progress)' : ''}
      </text>
      <g fontSize="10.5">
        {log.map((p, i) => (
          <text
            key={p.cycleId}
            x={left + i * step}
            y={188}
            textAnchor="middle"
            fontWeight={p.cycleId === selectedCycleId ? 700 : 400}
            fill={p.cycleId === selectedCycleId ? 'var(--primary-dark)' : 'var(--text-muted)'}
            style={{ cursor: onSelectCycle ? 'pointer' : 'default' }}
            onClick={() => onSelectCycle?.(p.cycleId)}
          >
            {p.label}
          </text>
        ))}
      </g>
    </svg>
  )
}

function statusClass(status: DisplayStatus): string {
  if (status === 'Success') return 'ok'
  if (status === 'Failed') return 'fail'
  if (status === 'In Progress') return 'progress'
  return 'none'
}
function ticketStatusClass(status: string): string {
  return status.replace(/[^a-z]/gi, '').toLowerCase()
}
function sevClass(sev: string): string {
  return sev.toLowerCase()
}

const DAY_MS = 86400000
const fmtDate = (ts: number) => new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

export default function DashboardPage() {
  const templates = useStore((s) => s.templates)
  const cycles = useStore((s) => s.cycles)
  const activeCycleId = useStore((s) => s.activeCycleId)
  const groups = useStore((s) => s.groups)
  const teams = useStore((s) => s.teams)
  const setTeamRegressionBudget = useStore((s) => s.setTeamRegressionBudget)
  const exportState = useStore((s) => s.exportState)
  const importState = useStore((s) => s.importState)
  const updateTicket = useStore((s) => s.updateTicket)
  const syncTicketFromBoard = useStore((s) => s.syncTicketFromBoard)
  const syncAllTicketsFromBoard = useStore((s) => s.syncAllTicketsFromBoard)
  const followUpOnTicket = useStore((s) => s.followUpOnTicket)
  const role = useAuthStore((s) => s.role)
  const teamIds = useAuthStore((s) => s.teamIds)
  const auth = { role, teamIds }
  // "isAdmin" below means global admin specifically — import/export-replace,
  // deleting a Regression Group, starting/closing cycles. Team/ticket
  // actions use the more specific canWriteTeam/canManageTeam/hasAnyWriteAccess
  // checks instead, since a team_admin or team_editor should get those
  // without being a global admin.
  const isAdmin = isGlobalAdmin(auth)
  const canWriteAny = hasAnyWriteAccess(auth)

  const [selectedCycleId, setSelectedCycleId] = useState(activeCycleId)
  // If a new cycle starts elsewhere (sidebar), follow it back to "current"
  // rather than leaving the dashboard stuck looking at what's now history.
  useEffect(() => setSelectedCycleId(activeCycleId), [activeCycleId])

  const selectedCycle = cycles.find((c) => c.id === selectedCycleId)
  // Only hit before any cycle has ever loaded — computeCustomGroupDashboard
  // and computeTeamDashboard need a real Cycle (not just an id) to work out
  // a group/team's finish day and overdue flag.
  const rollupCycle = selectedCycle ?? { id: selectedCycleId || '', label: '', startedAt: Date.now(), closedAt: null }

  const dash = computeDashboard(templates, cycles, selectedCycleId || '', groups, teams)
  const groupDash = computeCustomGroupDashboard(templates, groups, rollupCycle)
  const teamDash = computeTeamDashboard(templates, teams, rollupCycle)
  const nodeInsights = computeNodeFailureInsights(templates)
  const ticketStats = computeTicketResolutionStats(templates)
  const teamTicketSla = computeTeamTicketSla(templates, teams)
  const ticketWorkload = computeTicketsByAssignee(templates)
  const pickupStats = computeTicketPickupStats(templates)
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(null)
  const [expandedTeamId, setExpandedTeamId] = useState<string | null>(null)
  const cycleTrend = computeCycleTrend(templates, cycles)
  const trendStats = useMemo(() => {
    if (cycleTrend.length < 2) return null
    const current = cycleTrend[cycleTrend.length - 1]
    const prev = cycleTrend[cycleTrend.length - 2]
    const closed = cycleTrend.filter((p) => !p.open)
    const best = closed.length ? closed.reduce((a, b) => (b.overallPct > a.overallPct ? b : a)) : null
    return { current, prev, delta: current.overallPct - prev.overallPct, best }
  }, [cycleTrend])
  const isViewingHistory = selectedCycleId !== activeCycleId
  const cyclesNewestFirst = useMemo(() => [...cycles].sort((a, b) => b.startedAt - a.startedAt), [cycles])

  // A closed cycle's full span (start, end, and how many days it ran) — the
  // live/open cycle's day count lives in the sidebar's cycle widget instead,
  // since that's visible everywhere, not just on this page.
  const cycleTimeline = useMemo(() => {
    if (!selectedCycle || selectedCycle.closedAt === null) return null
    const days = Math.max(1, Math.round((selectedCycle.closedAt - selectedCycle.startedAt) / DAY_MS))
    return { startedAt: selectedCycle.startedAt, closedAt: selectedCycle.closedAt, days }
  }, [selectedCycle])

  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState('All')
  const [teamFilter, setTeamFilter] = useState('All')
  const [statusFilter, setStatusFilter] = useState('All')
  const [syncingAllTickets, setSyncingAllTickets] = useState(false)
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null)
  const [ticketActionError, setTicketActionError] = useState<string | null>(null)

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return dash.rows.filter((r) => {
      if (q && !r.name.toLowerCase().includes(q)) return false
      if (groupFilter !== 'All' && !r.groupNames.includes(groupFilter)) return false
      if (teamFilter !== 'All' && r.teamName !== teamFilter) return false
      if (statusFilter !== 'All' && r.status !== statusFilter) return false
      return true
    })
  }, [dash.rows, search, groupFilter, teamFilter, statusFilter])

  const handleSyncAllTickets = async () => {
    setSyncingAllTickets(true)
    await syncAllTicketsFromBoard()
    setSyncingAllTickets(false)
  }
  const handleSyncTicket = async (templateId: string, ticketId: string) => {
    setBusyTicketId(ticketId)
    try {
      await syncTicketFromBoard(templateId, ticketId)
    } catch (err) {
      setTicketActionError(err instanceof Error ? err.message : String(err))
      setTimeout(() => setTicketActionError(null), 5000)
    } finally {
      setBusyTicketId(null)
    }
  }
  const handleFollowUp = async (templateId: string, ticketId: string) => {
    setBusyTicketId(ticketId)
    try {
      await followUpOnTicket(templateId, ticketId)
    } catch (err) {
      setTicketActionError(err instanceof Error ? err.message : String(err))
      setTimeout(() => setTicketActionError(null), 5000)
    } finally {
      setBusyTicketId(null)
    }
  }

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importMsg, setImportMsg] = useState<string | null>(null)

  const downloadJson = (obj: unknown, filename: string) => {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }
  const dateStamp = () => new Date().toISOString().slice(0, 10)
  const handleExportAll = () => downloadJson(exportState(), `vertex-backup-${dateStamp()}.json`)
  const handleExportCycle = () => {
    const safeLabel = (selectedCycle?.label || 'cycle').replace(/\s+/g, '-')
    downloadJson(exportState(selectedCycleId || undefined), `vertex-${safeLabel}-${dateStamp()}.json`)
  }
  // A one-page-per-team PDF meant to replace a status meeting — see
  // lib/statusReport.ts. Built from the exact same numbers this page
  // already shows (stage, SLA, failing nodes, resolution/pickup stats).
  const handleExportStatusReport = async () => {
    const { buildStatusReportPdf } = await import('../lib/statusReport')
    const teamSections = teamDash.map((t) => {
      const sla = teamTicketSla.find((s) => s.teamId === t.id)
      const teamTemplates = templates.filter((tpl) => tpl.teamId === t.id)
      const dayNum = Math.floor(((t.finishedAt ?? rollupCycle.closedAt ?? Date.now()) - rollupCycle.startedAt) / DAY_MS) + 1
      return {
        teamName: t.name,
        stage: getRegressionStage(t),
        day: dayNum,
        templatesRun: t.templatesRunCount,
        templateCount: t.templateCount,
        passRate: t.pct,
        slaWindowDays: sla?.windowDays ?? null,
        overdueTicketCount: sla?.overdueTickets.length ?? 0,
        openTicketCount: teamTemplates.flatMap(getTicketsForTemplate).filter(isTicketOpen).length,
        topFailingNodes: computeNodeFailureInsights(teamTemplates, 3),
      }
    })
    const pdf = buildStatusReportPdf({
      cycleLabel: selectedCycle?.label || 'Current',
      generatedAt: Date.now(),
      avgResolutionDays: ticketStats.avgResolutionDays,
      closedCount: ticketStats.closedCount,
      avgPickupDays: pickupStats.avgPickupDays,
      unpickedCount: pickupStats.unpickedCount,
      staleCount: ticketStats.staleCount,
      teams: teamSections,
    })
    const url = URL.createObjectURL(pdf)
    const a = document.createElement('a')
    a.href = url
    a.download = `vertex-status-report-${dateStamp()}.pdf`
    a.click()
    URL.revokeObjectURL(url)
  }
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const payload = JSON.parse(await file.text())
      if (payload.kind === 'full' && !confirm('This replaces ALL current data (every cycle, template, group) with the imported file. Continue?')) {
        return
      }
      const result = importState(payload)
      setImportMsg(
        result.mode === 'replace'
          ? 'Imported — all data replaced.'
          : `Imported — ${result.addedTemplates} new template(s), ${result.addedRuns} new run(s) merged in.`
      )
    } catch (err) {
      setImportMsg(`Import failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    setTimeout(() => setImportMsg(null), 6000)
  }

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Regression Dashboard</h1>
          <p>
            Showing the <b>{selectedCycle?.label}</b> cycle{isViewingHistory ? '' : ' — current'}, across{' '}
            <b>{dash.totalTemplates}</b> template
            {dash.totalTemplates === 1 ? '' : 's'} with a Template Info node, "Enabled for regression" on, and a{' '}
            <span className="uc-tag" style={{ verticalAlign: 1 }}>
              Regression
            </span>{' '}
            label. Progress is counted by scenario node — a template with 40 nodes carries 40x the weight of one with 1 —
            not by template.
          </p>
          {cycleTimeline && (
            <p className="untracked-note">
              Ran from <b>{fmtDate(cycleTimeline.startedAt)}</b> to <b>{fmtDate(cycleTimeline.closedAt)}</b> —{' '}
              <b>{cycleTimeline.days}</b> day{cycleTimeline.days === 1 ? '' : 's'}.
            </p>
          )}
          {dash.untrackedCount > 0 && (
            <p className="untracked-note">
              {dash.untrackedCount} more template{dash.untrackedCount === 1 ? '' : 's'} exist{dash.untrackedCount === 1 ? 's' : ''} but{' '}
              {dash.untrackedCount === 1 ? "isn't" : "aren't"} counted here.
            </p>
          )}
        </div>
        <div className="actions">
          <select className="ctrl" value={selectedCycleId ?? ''} onChange={(e) => setSelectedCycleId(e.target.value)}>
            {cyclesNewestFirst.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
                {c.id === activeCycleId ? ' (current)' : ''}
              </option>
            ))}
          </select>
          <button className="btn small" title="Export just this cycle's templates, runs and tickets" onClick={handleExportCycle}>
            ⬇ Export cycle
          </button>
          <button className="btn small" title="Export everything — every cycle, template, group" onClick={handleExportAll}>
            ⬇ Export all
          </button>
          {isAdmin && (
            <>
              <button className="btn small" onClick={() => fileInputRef.current?.click()}>
                ⬆ Import
              </button>
              <input ref={fileInputRef} type="file" accept="application/json" style={{ display: 'none' }} onChange={handleImportFile} />
            </>
          )}
        </div>
      </div>
      {importMsg && (
        <p style={{ marginTop: -6, marginBottom: 12, fontSize: 12.5, color: 'var(--primary-dark)', fontWeight: 600 }}>{importMsg}</p>
      )}

      {isViewingHistory && (
        <div className="history-banner">
          Viewing a past cycle — read-only history. Templates only run, and tickets only get logged, against the current
          cycle.
          <button className="btn small" onClick={() => setSelectedCycleId(activeCycleId)}>
            Back to current cycle
          </button>
        </div>
      )}

      <div className="overview-row">
        <div className="card overview-donut">
          <Donut percent={dash.overallPct} size={132} strokeWidth={14} />
          <div className="overview-donut-legend">
            <div className="ov-title">Overall Progress</div>
            <div className="ov-row">
              <span className="ov-dot" style={{ background: 'var(--primary)' }} />
              Nodes executed <b>{dash.executedNodesSum}</b>
            </div>
            <div className="ov-row">
              <span className="ov-dot" style={{ background: 'var(--border-strong)' }} />
              Nodes pending <b>{dash.pendingNodesSum}</b>
            </div>
            <div className="ov-row">
              <span className="ov-dot" style={{ background: 'transparent' }} />
              Across <b>{dash.totalTemplates}</b> templates, <b>{dash.totalNodesSum}</b> nodes total
            </div>
          </div>
        </div>
        <div className="overview-kpis">
          <div
            className="card kpi accent-warning"
            data-tooltip={
              dash.staleTicketsCount > 0
                ? `${dash.staleTicketsCount} stale (5+ days with no board activity): ${dash.allTickets
                    .filter(isTicketStale)
                    .map((t) => t.ticketId || t.templateName)
                    .join(', ')}`
                : `${dash.openTicketsCount} open of ${dash.allTickets.length} total tickets. None stale right now.`
            }
          >
            <div className="label">Open tickets</div>
            <div className="value warn">{dash.openTicketsCount}</div>
            <div className="foot">
              {dash.allTickets.length} total
              {dash.staleTicketsCount > 0 ? ` · ${dash.staleTicketsCount} stale, needing follow-up` : ''}
            </div>
          </div>
          <div
            className="card kpi accent-critical"
            data-tooltip={
              dash.flakyCount
                ? `Mixed pass/fail in recent runs: ${dash.rows
                    .filter((r) => r.flaky)
                    .map((r) => r.name)
                    .join(', ')}`
                : 'No flaky templates right now.'
            }
          >
            <div className="label">Flaky templates</div>
            <div className="value warn">{dash.flakyCount}</div>
            <div className="foot">mixed pass/fail recently</div>
          </div>
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <div>
            <span className="eyebrow">Team rollup</span>
            <h2>Teams</h2>
            <p>
              Each team's combined progress across every template assigned to it — e.g. a "Cloud" team spanning its
              AWS, Azure and GCP groups gets one progress bar here; a "Dev" team with its own templates gets its own.
              Assign a template's team from its own page. Set each team's own regression window right on its card below
              — teams don't all have to run on the same schedule.
            </p>
          </div>
        </div>
        {teamDash.length === 0 ? (
          <div className="card empty-state">No teams yet — open a tracked template and use its "Team" panel to create one.</div>
        ) : (
          <div className="cloud-row" style={{ gridTemplateColumns: `repeat(${Math.max(teamDash.length, 1)}, 1fr)` }}>
            {teamDash.map((tm) => (
              <RollupCard
                key={tm.id}
                rollup={tm}
                cycleStartedAt={rollupCycle.startedAt}
                cycleClosedAt={rollupCycle.closedAt}
                expanded={expandedTeamId === tm.id}
                onToggleExpand={() => setExpandedTeamId(expandedTeamId === tm.id ? null : tm.id)}
                emptyTemplatesLabel="No templates assigned to this team yet."
                budgetDays={teams.find((t) => t.id === tm.id)?.regressionBudgetDays ?? null}
                onChangeBudgetDays={canWriteTeam(auth, tm.id) ? (days) => setTeamRegressionBudget(tm.id, days) : undefined}
                ticketSla={teamTicketSla.find((s) => s.teamId === tm.id)}
              />
            ))}
          </div>
        )}
      </div>

      <div className="section">
        <div className="section-head">
          <div>
            <span className="eyebrow">Group rollup</span>
            <h2>Regression groups</h2>
            <p>
              Your own sets of tracked templates — add a template to a group from its own page. Pass rate is successful
              nodes over every node in the group; Templates run counts anything that's been run at all, pass or fail.
            </p>
          </div>
        </div>
        {groupDash.length === 0 ? (
          <div className="card empty-state">No groups yet — open a tracked template and use its "Groups" panel to create one.</div>
        ) : (
          <div className="cloud-row" style={{ gridTemplateColumns: `repeat(${Math.max(groupDash.length, 1)}, 1fr)` }}>
            {groupDash.map((g) => (
              <RollupCard
                key={g.id}
                rollup={g}
                cycleStartedAt={rollupCycle.startedAt}
                cycleClosedAt={rollupCycle.closedAt}
                expanded={expandedGroupId === g.id}
                onToggleExpand={() => setExpandedGroupId(expandedGroupId === g.id ? null : g.id)}
                emptyTemplatesLabel="No templates in this group yet."
              />
            ))}
          </div>
        )}
      </div>

      <div className="section">
        <div className="section-head">
          <div>
            <span className="eyebrow">Trend</span>
            <h2>Progress over time</h2>
          </div>
        </div>
        <div className="card panel">
          <h3>Completion trend</h3>
          <div className="p-sub">Share of scenario nodes executed by the end of each regression cycle — click a point to view that cycle</div>
          <div className="trend-panel-body">
            <div className="trend-chart-col">
              <TrendChart log={cycleTrend} selectedCycleId={selectedCycleId} onSelectCycle={setSelectedCycleId} />
            </div>
            {trendStats && (
              <div className="trend-stats-col">
                <div className="trend-stat">
                  <div className="label">Current cycle</div>
                  <div className="trend-stat-donut">
                    <Donut percent={trendStats.current.overallPct} size={86} strokeWidth={9} />
                  </div>
                  <div className="foot">
                    {trendStats.current.label}
                    {trendStats.current.open ? ' · in progress' : ''}
                  </div>
                </div>

                <div className="trend-stat">
                  <div className="label">Vs previous cycle</div>
                  <div className="mini-bars">
                    <div className="mini-bar-row">
                      <span className="mini-bar-tag" title={trendStats.prev.label}>
                        Prev
                      </span>
                      <span className="bar-track">
                        <span className="bar-fill dim" style={{ width: `${trendStats.prev.overallPct}%` }} />
                      </span>
                      <span className="mini-bar-val">{trendStats.prev.overallPct}%</span>
                    </div>
                    <div className="mini-bar-row">
                      <span className="mini-bar-tag" title={trendStats.current.label}>
                        Now
                      </span>
                      <span className="bar-track">
                        <span className="bar-fill" style={{ width: `${trendStats.current.overallPct}%` }} />
                      </span>
                      <span className="mini-bar-val">{trendStats.current.overallPct}%</span>
                    </div>
                  </div>
                  <div className={`foot delta ${trendStats.delta > 0 ? 'ok' : trendStats.delta < 0 ? 'warn' : ''}`}>
                    {trendStats.delta > 0 ? `▲ +${trendStats.delta}%` : trendStats.delta < 0 ? `▼ ${trendStats.delta}%` : '– no change'}
                  </div>
                </div>

                {trendStats.best && (
                  <div className="trend-stat">
                    <div className="label">
                      Best cycle <b>{trendStats.best.overallPct}%</b>
                    </div>
                    <span className="bar-track">
                      <span className="bar-fill" style={{ width: `${trendStats.best.overallPct}%` }} />
                    </span>
                    <div className="foot">{trendStats.best.label}</div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="section">
        <div className="section-head" style={{ alignItems: 'center' }}>
          <div>
            <h2>Insights</h2>
            <p>Where every team stands at a glance, which steps break most often across this template's whole history, and how fast tickets actually get closed.</p>
          </div>
          <button className="btn small" title="A one-page-per-team PDF summary to forward instead of calling a status meeting" onClick={handleExportStatusReport}>
            ⬇ Export status report
          </button>
        </div>
        <div className="overview-row">
          <div className="card panel">
            <h3>Regression stage, per team</h3>
            {teamDash.length === 0 ? (
              <div className="empty-state">No teams yet.</div>
            ) : (
              <div className="card table-wrap" style={{ marginTop: 10 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Team</th>
                      <th>Stage</th>
                      <th>Day</th>
                      <th>Templates run</th>
                      <th>Pass rate</th>
                      <th>Tickets SLA</th>
                    </tr>
                  </thead>
                  <tbody>
                    {teamDash.map((t) => {
                      const stage = getRegressionStage(t)
                      const dayNum = Math.floor(((t.finishedAt ?? rollupCycle.closedAt ?? Date.now()) - rollupCycle.startedAt) / DAY_MS) + 1
                      const stageClass = stage === 'Finished' ? 'finished' : stage === 'Blocked' ? 'overdue' : stage === 'In progress' ? 'progress' : 'notstarted'
                      const sla = teamTicketSla.find((s) => s.teamId === t.id)
                      return (
                        <tr key={t.id}>
                          <td style={{ fontWeight: 700 }}>{t.name}</td>
                          <td>
                            <span className={`rollup-badge ${stageClass}`}>{stage}</span>
                          </td>
                          <td>Day {dayNum}</td>
                          <td>
                            {t.templatesRunCount}/{t.templateCount}
                          </td>
                          <td>{t.pct}%</td>
                          <td>
                            {sla?.windowDays == null ? (
                              <span className="rollup-badge notstarted">No window set</span>
                            ) : sla.overdueTickets.length > 0 ? (
                              <span
                                className="rollup-badge overdue"
                                data-tooltip={`Past this team's ${sla.windowDays}-day window: ${sla.overdueTickets
                                  .map((x) => `${x.ticketId} (${x.templateName}, ${x.daysOpen}d open)`)
                                  .join(', ')}`}
                              >
                                ⚠ {sla.overdueTickets.length} over SLA
                              </span>
                            ) : (
                              <span className="rollup-badge finished" data-tooltip={`No open ticket has outlived this team's ${sla.windowDays}-day window.`}>
                                ✓ Within SLA
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="card panel">
            <h3>Tickets: time to close</h3>
            <p className="p-sub">Across every cycle — raised against a template's own run, resolved on the board.</p>
            <div className="overview-kpis" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginTop: 10 }}>
              <div
                className="card kpi accent-info"
                data-tooltip={
                  pickupStats.avgPickupDays !== null
                    ? `Averaging ${pickupStats.avgPickupDays} day${pickupStats.avgPickupDays === 1 ? '' : 's'} from raised to someone picking it up.${pickupStats.unpickedCount ? ` ${pickupStats.unpickedCount} open ticket${pickupStats.unpickedCount === 1 ? '' : 's'} still unassigned.` : ''}`
                    : `No ticket has been picked up yet.${pickupStats.unpickedCount ? ` ${pickupStats.unpickedCount} open ticket${pickupStats.unpickedCount === 1 ? '' : 's'} still unassigned.` : ''}`
                }
              >
                <div className="label">Avg. days to pick up</div>
                <div className="value">{pickupStats.avgPickupDays ?? '—'}</div>
                <div className="foot">{pickupStats.unpickedCount} unassigned right now</div>
              </div>
              <div
                className="card kpi accent-success"
                data-tooltip={
                  ticketStats.closedCount
                    ? `${ticketStats.closedCount} ticket${ticketStats.closedCount === 1 ? '' : 's'} closed so far, averaging ${ticketStats.avgResolutionDays ?? '—'} day${ticketStats.avgResolutionDays === 1 ? '' : 's'} from raised to resolved.`
                    : 'No tickets closed yet.'
                }
              >
                <div className="label">Avg. days to close</div>
                <div className="value">{ticketStats.avgResolutionDays ?? '—'}</div>
                <div className="foot">{ticketStats.closedCount} closed so far</div>
              </div>
              <div
                className="card kpi accent-warning"
                data-tooltip={
                  ticketStats.staleCount
                    ? `${ticketStats.staleCount} open ticket${ticketStats.staleCount === 1 ? '' : 's'} with no board activity in 5+ days — needs a follow-up.`
                    : 'No stale tickets right now.'
                }
              >
                <div className="label">Stale right now</div>
                <div className={`value${ticketStats.staleCount ? ' warn' : ''}`}>{ticketStats.staleCount}</div>
                <div className="foot">no board activity in 5+ days</div>
              </div>
            </div>
          </div>
        </div>
        <div className="card panel" style={{ marginTop: 16 }}>
          <h3>Open tickets by assignee</h3>
          <p className="p-sub">Who's actually sitting on the most unresolved work right now — across every team.</p>
          {ticketWorkload.length === 0 ? (
            <div className="empty-state">No open tickets right now.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
              {ticketWorkload.map((w) => (
                <div
                  key={w.assignee}
                  data-tooltip={w.tickets.map((t) => `${t.ticketId} (${t.templateName})`).join(', ')}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 12.5, padding: '6px 0', borderBottom: '1px solid var(--border)' }}
                >
                  <span>
                    <b>{w.assignee}</b>
                  </span>
                  <span style={{ color: w.assignee === 'Unassigned' ? 'var(--critical)' : 'var(--text-muted)', fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {w.openCount} open
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card panel" style={{ marginTop: 16 }}>
          <h3>Most frequently failing nodes</h3>
          <p className="p-sub">Across every run this template has ever had, not just this cycle — the step that's historically the weak link.</p>
          {nodeInsights.length === 0 ? (
            <div className="empty-state">No node failures recorded yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
              {nodeInsights.map((n) => (
                <Link
                  key={`${n.templateId}:${n.nodeId}`}
                  to={`/templates/${n.templateId}`}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 12.5, padding: '6px 0', borderBottom: '1px solid var(--border)', textDecoration: 'none', color: 'inherit' }}
                >
                  <span>
                    <b>{n.nodeLabel}</b> <span style={{ color: 'var(--text-faint)' }}>— {n.templateName}</span>
                  </span>
                  <span style={{ color: 'var(--critical)', fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {n.failCount}/{n.runCount} fails
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="section">
        <div className="section-head" style={{ alignItems: 'center' }}>
          <div>
            <span className="eyebrow">Template rollup</span>
            <h2>All templates</h2>
          </div>
          <div className="table-toolbar">
            <input
              className="ctrl"
              style={{ width: 200 }}
              placeholder="Search templates…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select className="ctrl" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
              <option>All</option>
              {dash.groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <select className="ctrl" value={teamFilter} onChange={(e) => setTeamFilter(e.target.value)}>
              <option>All</option>
              {dash.teams.map((tm) => (
                <option key={tm}>{tm}</option>
              ))}
            </select>
            <select className="ctrl" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option>All</option>
              <option>Success</option>
              <option>Failed</option>
              <option>In Progress</option>
              <option>Not Run</option>
            </select>
          </div>
        </div>
        <div className="card table-wrap">
          <table>
            <thead>
              <tr>
                <th>Template</th>
                <th>Group</th>
                <th>Team</th>
                <th>Labels</th>
                <th>Status</th>
                <th>Nodes</th>
                <th>Tickets</th>
                <th>Comment</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 && (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '24px 0' }}>
                    No templates match your filters.
                  </td>
                </tr>
              )}
              {filteredRows.map((r) => (
                <tr key={r.id}>
                  <td className="tname">
                    <Link to={`/templates/${r.id}`} style={{ textDecoration: 'none', color: 'inherit' }}>
                      {r.name}
                    </Link>
                    {r.flaky && <span className="flaky-tag">⚠ flaky</span>}
                  </td>
                  <td>
                    <div className="uc-tags">
                      {r.groupNames.length ? (
                        r.groupNames.map((name) => (
                          <span className="cloud-chip" key={name}>
                            <span className="cloud-dot" style={{ background: getGroupColor(name) }} />
                            {name}
                          </span>
                        ))
                      ) : (
                        <span className="uc-tag">Ungrouped</span>
                      )}
                    </div>
                  </td>
                  <td>
                    {r.teamName ? (
                      <span className="cloud-chip">
                        <span className="cloud-dot" style={{ background: getGroupColor(r.teamName) }} />
                        {r.teamName}
                      </span>
                    ) : (
                      <span className="uc-tag">Unassigned</span>
                    )}
                  </td>
                  <td>
                    <div className="uc-tags">
                      {r.labels.length ? (
                        r.labels.map((l) => (
                          <span className="uc-tag" key={l}>
                            {l}
                          </span>
                        ))
                      ) : (
                        <span className="uc-tag">—</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <span className={`status ${statusClass(r.status)}`}>
                      {r.status === 'Success'
                        ? '● Success'
                        : r.status === 'Failed'
                          ? '● Failed'
                          : r.status === 'In Progress'
                            ? '◐ In progress'
                            : '○ Not run'}
                    </span>
                  </td>
                  <td>
                    <div className="prog-cell">
                      <span className="bar-track">
                        <span className="bar-fill" style={{ width: `${r.nodePct}%` }} />
                      </span>
                      <span className="pct">
                        {r.executedNodes}/{r.totalNodes}
                      </span>
                    </div>
                  </td>
                  <td>
                    {r.ticketCount > 0 ? (
                      <Link
                        to={`/templates/${r.id}`}
                        className="ticket-count-badge"
                        style={r.openTicketCount > 0 ? { color: 'var(--critical)', background: 'var(--critical-soft)' } : undefined}
                      >
                        {r.ticketCount} total{r.openTicketCount > 0 ? ` · ${r.openTicketCount} open` : ''}
                      </Link>
                    ) : r.status === 'Failed' ? (
                      <Link
                        to={`/templates/${r.id}`}
                        className="ticket-link"
                        style={{ background: 'var(--critical-soft)', color: 'var(--critical)' }}
                        title="Raise a ticket from the failed node's log"
                      >
                        Raise ticket
                      </Link>
                    ) : (
                      <span className="reason none">—</span>
                    )}
                  </td>
                  <td className="comment-cell">{r.comment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="section">
        <div className="section-head" style={{ alignItems: 'center' }}>
          <div>
            <span className="eyebrow">Ticket rollup</span>
            <h2>Tickets across templates ({dash.allTickets.length})</h2>
            <p>
              {dash.openTicketsCount} open
              {dash.allTickets.length - dash.openTicketsCount > 0 ? `, ${dash.allTickets.length - dash.openTicketsCount} closed` : ''} —
              status syncs live from the board; closed tickets stay listed here instead of disappearing.
            </p>
          </div>
          {canWriteAny && (
            <button className="btn small" onClick={handleSyncAllTickets} disabled={syncingAllTickets}>
              <span className={`sync-icon${syncingAllTickets ? ' spinning' : ''}`}>⟳</span> {syncingAllTickets ? 'Syncing…' : 'Sync all from board'}
            </button>
          )}
        </div>
        {ticketActionError && (
          <p style={{ fontSize: 12.5, color: 'var(--critical)', marginBottom: 10 }}>{ticketActionError}</p>
        )}
        {dash.allTickets.length === 0 ? (
          <div className="card empty-state">No tickets yet.</div>
        ) : (
          <div className="ticket-grid">
            {[...dash.allTickets]
              .sort((a, b) => Number(isTicketOpen(b)) - Number(isTicketOpen(a)) || b.lastActivityAt - a.lastActivityAt)
              .map((t) => {
              const stale = isTicketStale(t)
              const days = daysSinceActivity(t)
              const busy = busyTicketId === t.id
              return (
                <div className="tcard" key={t.id}>
                  <div className="tcard-top">
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <a className="tcard-id" href={t.url} target="_blank" rel="noreferrer">
                        {t.ticketId || 'Unlinked'} ↗
                      </a>
                      <span className="tcard-assignee" data-tooltip={t.assignee ? `Picked up by ${t.assignee}` : 'No one has picked this up yet'}>
                        👤 {t.assignee || 'Unassigned'}
                      </span>
                    </span>
                    <span className={`sev ${sevClass(t.severity)}`}>{t.severity}</span>
                  </div>
                  <div className="ttitle">
                    <Link to={`/templates/${t.templateId}`} style={{ textDecoration: 'none', color: 'inherit' }}>
                      {t.templateName}
                    </Link>
                    <span style={{ fontWeight: 400, color: 'var(--text-faint)', fontSize: 11.5 }}> · {t.scenario || 'whole template'}</span>
                  </div>
                  <div className="tmeta">
                    {t.summary || 'No summary yet'}
                    <br />
                    {t.system} · {days === null ? 'no activity yet' : `updated ${days}d ago`}
                  </div>
                  <div className="tcard-bottom">
                    {canSyncFromBoard(t) ? (
                      <span
                        className={`tstatus ${ticketStatusClass(t.status)}`}
                        title={`Synced from the board — use Sync to refresh it, not editable here${t.boardState ? ` (board state: ${t.boardState})` : ''}`}
                      >
                        {t.boardState || t.status}
                      </span>
                    ) : (
                      <select
                        className={`tstatus-select ${ticketStatusClass(t.status)}`}
                        value={t.status}
                        disabled={!canWriteAny}
                        title="No linked board for this ticket — set its status by hand"
                        onChange={(e) => updateTicket(t.templateId, t.id, { status: e.target.value as TicketStatus })}
                      >
                        {TICKET_STATUSES.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    )}
                    {canWriteAny && canSyncFromBoard(t) && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="icon-btn" title="Sync status from board" disabled={busy} onClick={() => handleSyncTicket(t.templateId, t.id)}>
                          <span className={busy ? 'spinning' : undefined}>⟳</span>
                        </button>
                        <button
                          className={`btn small followup${stale ? ' stale' : ''}`}
                          title={stale ? 'No board activity in 5+ days' : 'Post a status-check comment on the board'}
                          disabled={busy}
                          onClick={() => handleFollowUp(t.templateId, t.id)}
                        >
                          {busy ? '…' : stale ? '! Follow up' : 'Follow up'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
