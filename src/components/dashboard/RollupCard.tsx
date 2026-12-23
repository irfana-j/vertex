import { Link } from 'react-router-dom'
import Donut from './Donut'
import { getGroupColor } from '../../data/constants'
import type { DisplayStatus, GroupDashboard, TeamTicketSlaInsight } from '../../types'

const DAY_MS = 86400000

function statusClass(status: DisplayStatus): string {
  if (status === 'Success') return 'ok'
  if (status === 'Failed') return 'fail'
  if (status === 'In Progress') return 'progress'
  return 'none'
}

interface RollupCardProps {
  rollup: GroupDashboard
  cycleStartedAt: number
  cycleClosedAt: number | null
  expanded: boolean
  onToggleExpand: () => void
  emptyTemplatesLabel: string
  // Only Team cards carry a regression window — each team runs its own
  // schedule, so this isn't one fixed app-wide value anymore (see
  // Team.regressionBudgetDays). Leave both undefined for a Group card,
  // which never tracks a deadline of its own. onChangeBudgetDays present
  // (vs. absent) is what gates the editable control to admins.
  budgetDays?: number | null
  onChangeBudgetDays?: (days: number | null) => void
  // Only Team cards get this — a team's open tickets that have outlived
  // that same team's regressionBudgetDays window (see
  // computeTeamTicketSla). Absent for a Group card, same as budgetDays.
  ticketSla?: TeamTicketSlaInsight
}

// Shared by the Group rollup and Team rollup sections — a card with TWO
// separate progress bars, not one, since they answer different questions:
// "Node progress" is pass/fail of tested scenario nodes (a failure here is
// a real dev-side/input-error signal), while "Templates run" is just
// coverage — did every template in this group/team get run at all this
// cycle, regardless of what it turned up. A team's regression is "done"
// once every template has run, independent of how many passed.
export default function RollupCard({
  rollup: g,
  cycleStartedAt,
  cycleClosedAt,
  expanded,
  onToggleExpand,
  emptyTemplatesLabel,
  budgetDays,
  onChangeBudgetDays,
  ticketSla,
}: RollupCardProps) {
  const color = getGroupColor(g.name)
  // Finished → frozen on the day it actually finished. Still going → the
  // day it's on right now (or, for a closed past cycle being viewed as
  // history, the day the cycle itself closed — never later than that).
  const dayReferenceMs = g.finishedAt ?? cycleClosedAt ?? Date.now()
  const dayNumber = Math.floor((dayReferenceMs - cycleStartedAt) / DAY_MS) + 1

  // How many templates still haven't run even once this cycle — the number
  // the overdue banner below calls out by name, same as "Needs 8 done" would.
  const notRunYet = g.templateCount - g.templatesRunCount
  // dayNumber above is already "which day of the cycle is this" — overdue
  // is just that minus the team's own allotted window, so no separate
  // elapsed-time computation is needed here.
  const daysOverdue = g.isOverdue && budgetDays ? Math.max(1, dayNumber - budgetDays) : 0
  const notRunNames = g.templates.filter((t) => !t.executedThisCycle).map((t) => t.name)
  const NAMES_SHOWN = 3
  const notRunNamesLabel =
    notRunNames.length > NAMES_SHOWN
      ? `${notRunNames.slice(0, NAMES_SHOWN).join(', ')}, +${notRunNames.length - NAMES_SHOWN} more`
      : notRunNames.join(', ')

  // A mild tint of the card's own identity color (same one as its dot) so a
  // row of cards reads as visually distinct at a glance — skipped while
  // overdue, since .cc-overdue's own critical-tinted background and glow
  // take over as the more urgent signal.
  const cardStyle = !g.isOverdue ? { background: `color-mix(in srgb, ${color} 7%, var(--surface))`, borderLeft: `4px solid ${color}` } : undefined

  return (
    <div className={`card cloud-card${g.isOverdue ? ' cc-overdue' : ''}`} style={cardStyle}>
      <div className="cc-top" style={{ justifyContent: 'space-between' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="cloud-dot" style={{ background: color, width: 10, height: 10 }} />
          {g.name}
        </span>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {g.finishedAt !== null ? (
            <span className="rollup-badge finished" title={`Every template ran by day ${dayNumber} of this cycle`}>
              ✓ Finished · Day {dayNumber}
            </span>
          ) : g.isOverdue ? (
            <span className="rollup-badge overdue" title="Past the regression's time budget and still not fully run">
              ⚠ Behind
            </span>
          ) : (
            g.templateCount > 0 && <span className="rollup-badge progress">Day {dayNumber}</span>
          )}
        </span>
      </div>

      {g.isOverdue && (
        <div className="cc-overdue-banner">
          {daysOverdue > 0 && (
            <>
              Regression window passed by <b>{daysOverdue}</b> day{daysOverdue === 1 ? '' : 's'} ·{' '}
            </>
          )}
          needs {notRunYet} more template{notRunYet === 1 ? '' : 's'} run
          {notRunNamesLabel && <>: {notRunNamesLabel}</>}
        </div>
      )}

      {budgetDays !== undefined && (
        <div className="cc-window-row">
          <span className="cc-subhead" style={{ marginBottom: 0 }}>
            Regression window
          </span>
          {onChangeBudgetDays ? (
            <div className="cc-window-pill editable" title="Days this team gets for a full regression pass before it's flagged Overdue">
              <input
                key={`${g.id}:${budgetDays ?? 'none'}`}
                type="number"
                min={1}
                className="cc-window-input"
                placeholder="—"
                defaultValue={budgetDays ?? ''}
                onBlur={(e) => {
                  const raw = e.target.value.trim()
                  onChangeBudgetDays(raw === '' ? null : Number(raw))
                }}
              />
              <span className="cc-window-unit">{budgetDays === 1 ? 'day' : 'days'}</span>
            </div>
          ) : (
            <div className="cc-window-pill">
              {budgetDays !== null ? (
                <>
                  {budgetDays} <span className="cc-window-unit">{budgetDays === 1 ? 'day' : 'days'}</span>
                </>
              ) : (
                <span className="cc-window-empty">No deadline</span>
              )}
            </div>
          )}
        </div>
      )}

      {ticketSla && ticketSla.windowDays !== null && (
        <div
          className={ticketSla.overdueTickets.length > 0 ? 'cc-overdue-banner' : 'cc-sla-ok'}
          data-tooltip={
            ticketSla.overdueTickets.length > 0
              ? `Open past this team's ${ticketSla.windowDays}-day window: ${ticketSla.overdueTickets
                  .map((x) => `${x.ticketId} (${x.templateName}, ${x.daysOpen}d open)`)
                  .join(', ')}`
              : `No open ticket has outlived this team's ${ticketSla.windowDays}-day window.`
          }
        >
          {ticketSla.overdueTickets.length > 0
            ? `⚠ ${ticketSla.overdueTickets.length} ticket${ticketSla.overdueTickets.length === 1 ? '' : 's'} past the ${ticketSla.windowDays}-day window`
            : `✓ Tickets within the ${ticketSla.windowDays}-day window`}
        </div>
      )}

      <div className="cc-progress-block">
        <div className="cc-subhead">Pass rate</div>
        <div className="cc-body">
          <Donut percent={g.pct} size={76} strokeWidth={8} color={color} />
          <div className="cc-stats">
            <div>
              <b>{g.templateCount}</b>
              <span>Templates</span>
            </div>
            <div>
              <b style={{ color: 'var(--success)' }}>{g.passNodes}</b>
              <span>Passed</span>
            </div>
            <div>
              <b style={{ color: 'var(--critical)' }}>{g.failNodes}</b>
              <span>Failed</span>
            </div>
          </div>
        </div>
      </div>

      <div className="cc-progress-block">
        <div className="cc-subhead">Templates run</div>
        <div className="cc-body">
          <Donut percent={g.templatesRunPct} size={76} strokeWidth={8} color={color} />
          <div className="cc-stats">
            <div>
              <b>{g.templatesRunCount}</b>
              <span>Run</span>
            </div>
            <div>
              <b>{g.templateCount - g.templatesRunCount}</b>
              <span>Not run yet</span>
            </div>
          </div>
        </div>
      </div>

      <button className="btn small" style={{ width: '100%' }} onClick={onToggleExpand}>
        {expanded ? 'Hide templates' : `View ${g.templateCount} template${g.templateCount === 1 ? '' : 's'}`}
      </button>
      {expanded && (
        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {g.templates.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>{emptyTemplatesLabel}</div>
          ) : (
            g.templates.map((t) => (
              <Link key={t.id} to={`/templates/${t.id}`} style={{ textDecoration: 'none', color: 'inherit' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                  <span className={`status ${statusClass(t.status)}`} style={{ fontSize: 11 }}>
                    {t.status === 'Success' || t.status === 'Failed' ? '●' : t.status === 'In Progress' ? '◐' : '○'}
                  </span>
                  <span style={{ flex: 1, fontWeight: 600 }}>{t.name}</span>
                  <span style={{ color: 'var(--success)' }}>{t.passNodes}✓</span>
                  <span style={{ color: 'var(--critical)' }}>{t.failNodes}✗</span>
                  <span style={{ color: 'var(--text-faint)' }}>
                    {t.testedNodes}/{t.totalNodes}
                  </span>
                </div>
              </Link>
            ))
          )}
        </div>
      )}
    </div>
  )
}
