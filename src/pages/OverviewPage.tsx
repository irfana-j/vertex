import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../store/useStore'
import { useAuthStore } from '../store/useAuthStore'
import { computeDashboard, computeTeamDashboard, computeCycleTrend } from '../lib/selectors'
import { fetchAuditLog } from '../lib/api'
import { actionLabel, envLabel } from '../lib/activityLabels'
import { formatDateTime } from '../lib/format'
import { isGlobalAdmin, isTeamScopedRole } from '../lib/permissions'
import Donut from '../components/dashboard/Donut'
import type { AuditLogEntry, CycleTrendPoint } from '../types'

// A compact version of DashboardPage's own trend chart — same data
// (computeCycleTrend), a smaller read since this is a landing-page summary,
// not the full analysis view (that's what the "Open Dashboard" link is for).
function TrendSparkline({ points }: { points: CycleTrendPoint[] }) {
  const w = 480
  const left = 8
  const right = 8
  const top = 8
  const bottom = 96
  const innerW = w - left - right
  const step = points.length > 1 ? innerW / (points.length - 1) : 0
  const yFor = (v: number) => bottom - (v / 100) * (bottom - top)
  const coords = points.map((p, i) => [left + i * step, yFor(p.overallPct)] as const)
  const line = coords.map((p) => p.join(',')).join(' ')
  const area = `${left},${bottom} ${line} ${left + (points.length - 1) * step},${bottom}`
  const last = points[points.length - 1]

  return (
    <svg viewBox={`0 0 ${w} 110`} width="100%" style={{ overflow: 'visible' }}>
      <line x1={left} y1={bottom} x2={w - right} y2={bottom} stroke="var(--border)" strokeWidth="1" />
      <polygon points={area} fill="var(--primary)" opacity="0.1" />
      <polyline points={line} fill="none" stroke="var(--primary)" strokeWidth="2.5" />
      {coords.map(([x, y], i) => (
        <circle key={points[i].cycleId} cx={x} cy={y} r={i === coords.length - 1 ? 5 : 3} fill={i === coords.length - 1 ? 'var(--surface)' : 'var(--primary)'} stroke="var(--primary)" strokeWidth={i === coords.length - 1 ? 2 : 0} />
      ))}
      <text x={coords[coords.length - 1][0]} y={coords[coords.length - 1][1] - 10} textAnchor="end" fontSize="12" fontWeight="700" fill="var(--primary-dark)">
        {last.overallPct}%{last.open ? ' (in progress)' : ''}
      </text>
      <g fontSize="10">
        {points.map((p, i) => (
          <text key={p.cycleId} x={left + i * step} y={106} textAnchor="middle" fill="var(--text-faint)">
            {p.label}
          </text>
        ))}
      </g>
    </svg>
  )
}

export default function OverviewPage() {
  const templates = useStore((s) => s.templates)
  const cycles = useStore((s) => s.cycles)
  const activeCycleId = useStore((s) => s.activeCycleId)
  const groups = useStore((s) => s.groups)
  const teams = useStore((s) => s.teams)
  const role = useAuthStore((s) => s.role)
  const teamIds = useAuthStore((s) => s.teamIds)
  const auth = { role, teamIds }

  const [recent, setRecent] = useState<AuditLogEntry[] | null>(null)
  useEffect(() => {
    fetchAuditLog()
      .then((entries) => setRecent(entries.slice(0, 8)))
      .catch(() => setRecent([]))
  }, [])

  const dash = computeDashboard(templates, cycles, activeCycleId || '', groups, teams)
  const activeCycle = cycles.find((c) => c.id === activeCycleId)
  const teamDash = activeCycle ? computeTeamDashboard(templates, teams, activeCycle) : []
  const trend = computeCycleTrend(templates, cycles).slice(-6)
  const needsAttention = dash.rows.filter((r) => r.status === 'Failed' || r.flaky).slice(0, 6)
  const overdueTeams = teamDash.filter((t) => t.isOverdue).length

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p>
            Where {activeCycle?.label ?? 'this cycle'} stands across every tracked template, team, and environment.
            {isTeamScopedRole(role) && " Showing your own team's templates."}
          </p>
        </div>
        <div className="actions">
          <Link to="/dashboard" className="btn small">
            Open Dashboard
          </Link>
          {isGlobalAdmin(auth) && (
            <Link to="/templates" className="btn small primary">
              + Track template
            </Link>
          )}
        </div>
      </div>

      <div className="overview-kpis" style={{ gridTemplateColumns: 'repeat(4, minmax(160px, 1fr))' }}>
        <div
          className="card kpi accent-primary"
          data-tooltip={`${dash.totalTemplates} template${dash.totalTemplates === 1 ? '' : 's'} enabled for regression this cycle. ${dash.untrackedCount} more exist in Symphony but ${dash.untrackedCount === 1 ? "isn't" : "aren't"} tracked here yet (missing a Template Info node, disabled, or no Regression label).`}
        >
          <div className="label">Templates tracked</div>
          <div className="value">{dash.totalTemplates}</div>
          <div className="foot">{dash.untrackedCount} not yet tracked</div>
        </div>
        <div
          className="card kpi accent-success"
          data-tooltip={`${dash.executedNodesSum}/${dash.totalNodesSum} scenario nodes executed across every tracked template. ${dash.executedCount}/${dash.totalTemplates} templates have run at least once this cycle; ${dash.pendingCount} haven't run yet.`}
        >
          <div className="label">Pass rate</div>
          <div className="value">{dash.overallPct}%</div>
          <div className="foot">
            {dash.executedCount}/{dash.totalTemplates} run this cycle
          </div>
        </div>
        <div
          className="card kpi accent-critical"
          data-tooltip={
            needsAttention.length
              ? `Failing or flaky: ${needsAttention.map((r) => r.name).join(', ')}${dash.openTicketsCount ? ` — ${dash.openTicketsCount} open ticket${dash.openTicketsCount === 1 ? '' : 's'} against these` : ''}`
              : 'Nothing failing or flaky this cycle.'
          }
        >
          <div className="label">Needs attention</div>
          <div className={`value${needsAttention.length ? ' crit' : ''}`}>{needsAttention.length}</div>
          <div className="foot">{dash.openTicketsCount} open tickets</div>
        </div>
        <div
          className="card kpi accent-info"
          data-tooltip={
            overdueTeams
              ? `${overdueTeams}/${teams.length} team${teams.length === 1 ? '' : 's'} past their regression window: ${teamDash
                  .filter((t) => t.isOverdue)
                  .map((t) => t.name)
                  .join(', ')}`
              : `${teams.length} team${teams.length === 1 ? '' : 's'} tracked, none overdue right now.`
          }
        >
          <div className="label">Active teams</div>
          <div className={`value${overdueTeams ? ' warn' : ''}`}>{teams.length}</div>
          <div className="foot">{overdueTeams} overdue</div>
        </div>
      </div>

      <div className="section overview-row">
        <div className="card panel">
          <h3>Needs attention</h3>
          <p className="p-sub">Failing or flaky templates this cycle.</p>
          {needsAttention.length === 0 && <div className="empty-state">Nothing failing right now.</div>}
          {needsAttention.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', marginTop: 10 }}>
              {needsAttention.map((r) => (
                <Link
                  key={r.id}
                  to={`/templates/${r.id}`}
                  className="tpl-card-title-link"
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 13, padding: '8px 0', borderBottom: '1px solid var(--border)' }}
                >
                  <span>
                    {r.name}
                    {r.flaky && (
                      <span className="status flaky" style={{ marginLeft: 8 }}>
                        Flaky
                      </span>
                    )}
                  </span>
                  <span className={`status ${r.status === 'Failed' ? 'fail' : 'none'}`}>{r.status}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="card panel">
          <h3>Templates by team</h3>
          <p className="p-sub">Node pass rate per team this cycle.</p>
          {teamDash.length === 0 && <div className="empty-state">No teams yet.</div>}
          {teamDash.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 10 }}>
              {teamDash.map((t) => (
                <div key={t.id}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
                    <span style={{ fontWeight: 700 }}>{t.name}</span>
                    <span className="pct">{t.pct}%</span>
                  </div>
                  <div className="bar-track">
                    <div className="bar-fill" style={{ width: `${t.pct}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="section overview-row">
        <div className="card panel">
          <h3>Pass rate by cycle</h3>
          {trend.length < 2 ? (
            <p className="p-sub">Start a second regression cycle to see a trend.</p>
          ) : (
            <TrendSparkline points={trend} />
          )}
        </div>
        <div className="card overview-donut">
          <Donut percent={dash.overallPct} />
          <div className="overview-donut-legend">
            <div className="ov-title">This cycle</div>
            <div className="ov-row">
              <span className="ov-dot" style={{ background: 'var(--success)' }} /> Executed <b>{dash.executedNodesSum}</b> nodes
            </div>
            <div className="ov-row">
              <span className="ov-dot" style={{ background: 'var(--border-strong)' }} /> Pending <b>{dash.pendingNodesSum}</b> nodes
            </div>
            <div className="ov-row">
              <span className="ov-dot" style={{ background: 'var(--warning)' }} /> Flaky <b>{dash.flakyCount}</b> templates
            </div>
          </div>
        </div>
      </div>

      <div className="section card panel">
        <h3>Recent activity</h3>
        {recent === null && <div className="empty-state">Loading…</div>}
        {recent && recent.length === 0 && <div className="empty-state">Nothing yet.</div>}
        {recent && recent.length > 0 && (
          <div>
            {recent.map((e) => (
              <div
                key={e.id}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--border)', fontSize: 12.5 }}
              >
                <span>
                  <b>{e.actorUsername}</b> {actionLabel(e.action).toLowerCase()}
                  {e.targetLabel ? ` — ${e.targetLabel}` : ''}
                </span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                  {e.env && <span className={`env-tag ${e.env}`}>{envLabel(e.env)}</span>}
                  {formatDateTime(e.at)}
                </span>
              </div>
            ))}
          </div>
        )}
        <div style={{ marginTop: 14 }}>
          <Link to="/activity" className="btn small">
            View full activity log
          </Link>
        </div>
      </div>
    </div>
  )
}
