import { useStore } from '../store/useStore'
import { Link } from 'react-router-dom'
import {
  computeCycleBrightSpots,
  computeCycleComparison,
  computeCycleLagAnalysis,
  computeNodeFailureInsights,
  generateCycleRecommendations,
} from '../lib/selectors'

const stageClass = (stage: string): string =>
  stage === 'Finished' ? 'finished' : stage === 'Blocked' ? 'overdue' : stage === 'In progress' ? 'progress' : 'notstarted'

// How past cycles actually went, cycle over cycle, and what that says to
// do differently — a different lens from the Dashboard, which is mostly
// "what's the state of the active cycle right now." Everything here is
// computed from cycles/templates/teams already in the store (see the
// "Cycle Insights page" section at the bottom of lib/selectors.ts); the
// recommendations list is deterministic, templated text generated from
// real thresholds, not an AI call — this app has no LLM integration.
export default function CycleInsightsPage() {
  const templates = useStore((s) => s.templates)
  const teams = useStore((s) => s.teams)
  const cycles = useStore((s) => s.cycles)

  const closedCycleCount = cycles.filter((c) => c.closedAt !== null).length
  const comparisonRows = computeCycleComparison(templates, teams, cycles)
  const lagEntries = computeCycleLagAnalysis(templates, teams, cycles)
  const brightSpots = computeCycleBrightSpots(templates, teams, cycles)
  const nodeInsights = computeNodeFailureInsights(templates)
  const recommendations = generateCycleRecommendations(comparisonRows, nodeInsights, brightSpots)

  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Cycle Insights</h1>
          <p>
            How past regression cycles actually went, compared side by side — which teams keep missing their window,
            which templates are the slowest to even get started, and what's running smoothly. Builds up as more cycles
            close; closed so far: <b>{closedCycleCount}</b>.
          </p>
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <div>
            <h2>Recommendations</h2>
            <p>Generated from the numbers below — not an AI summary, just thresholds already used elsewhere in this app turned into sentences.</p>
          </div>
        </div>
        {recommendations.length === 0 ? (
          <div className="card empty-state">
            Not enough cycle history yet — recommendations build up once a few more cycles have closed, or once teams
            have a regression window set.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {recommendations.map((r, i) => (
              <div
                key={i}
                className="card"
                style={{
                  padding: '12px 16px',
                  borderLeft: `4px solid var(--${r.severity === 'critical' ? 'critical' : r.severity === 'warning' ? 'warning' : 'success'})`,
                  background: `var(--${r.severity === 'critical' ? 'critical' : r.severity === 'warning' ? 'warning' : 'success'}-soft)`,
                  fontSize: 13,
                }}
              >
                {r.text}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="section">
        <div className="section-head">
          <div>
            <h2>Cycle-over-cycle comparison</h2>
            <p>Every team's result in every cycle, most recent first — pass rate, SLA, and tickets raised/closed in that window.</p>
          </div>
        </div>
        {comparisonRows.length === 0 ? (
          <div className="card empty-state">No teams yet — add one from the Dashboard or Teams &amp; Groups page to see cycle comparisons.</div>
        ) : (
          <div className="card table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Cycle</th>
                  <th>Team</th>
                  <th>Stage</th>
                  <th>Day</th>
                  <th>Templates run</th>
                  <th>Pass rate</th>
                  <th>SLA</th>
                  <th>Tickets raised</th>
                  <th>Tickets closed</th>
                </tr>
              </thead>
              <tbody>
                {comparisonRows.map((r) => (
                  <tr key={`${r.cycleId}:${r.teamId}`}>
                    <td>
                      {r.cycleLabel}
                      {r.cycleOpen && <span style={{ color: 'var(--text-faint)' }}> (current)</span>}
                    </td>
                    <td style={{ fontWeight: 700 }}>{r.teamName}</td>
                    <td>
                      <span className={`rollup-badge ${stageClass(r.stage)}`}>{r.stage}</span>
                    </td>
                    <td>Day {r.day}</td>
                    <td>
                      {r.templatesRun}/{r.templateCount}
                    </td>
                    <td>{r.passRate}%</td>
                    <td>
                      {r.budgetDays === null ? (
                        <span style={{ color: 'var(--text-faint)' }}>No window</span>
                      ) : r.metBudget ? (
                        <span style={{ color: 'var(--success)', fontWeight: 700 }}>✓ Met</span>
                      ) : (
                        <span style={{ color: 'var(--critical)', fontWeight: 700 }}>✗ Missed</span>
                      )}
                    </td>
                    <td>{r.ticketsRaised}</td>
                    <td>{r.ticketsClosed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="overview-row">
        <div className="card panel">
          <h3>Slowest to start</h3>
          <p className="p-sub">Templates with the longest gap between a closed cycle starting and their first run in it.</p>
          {lagEntries.length === 0 ? (
            <div className="empty-state">No closed cycles yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
              {lagEntries.map((e) => (
                <Link
                  key={`${e.cycleId}:${e.templateId}`}
                  to={`/templates/${e.templateId}`}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 12.5, padding: '6px 0', borderBottom: '1px solid var(--border)', textDecoration: 'none', color: 'inherit' }}
                >
                  <span>
                    <b>{e.templateName}</b>{' '}
                    <span style={{ color: 'var(--text-faint)' }}>
                      — {e.teamName ?? 'No team'} · {e.cycleLabel}
                    </span>
                  </span>
                  <span style={{ color: 'var(--critical)', fontWeight: 700, whiteSpace: 'nowrap' }}>{e.lagDays}d to first run</span>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="card panel">
          <h3>Running smoothly</h3>
          <p className="p-sub">Templates that reliably start early and pass clean across more than one closed cycle.</p>
          {brightSpots.length === 0 ? (
            <div className="empty-state">Not enough closed-cycle history yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
              {brightSpots.map((b) => (
                <Link
                  key={b.templateId}
                  to={`/templates/${b.templateId}`}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 12.5, padding: '6px 0', borderBottom: '1px solid var(--border)', textDecoration: 'none', color: 'inherit' }}
                >
                  <span>
                    <b>{b.templateName}</b>{' '}
                    <span style={{ color: 'var(--text-faint)' }}>
                      — {b.teamName ?? 'No team'} · {b.cyclesCounted} cycles
                    </span>
                  </span>
                  <span style={{ color: 'var(--success)', fontWeight: 700, whiteSpace: 'nowrap' }}>{b.avgPassRate}% pass</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
