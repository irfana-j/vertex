import { describe, expect, it } from 'vitest'
import {
  buildNotifications,
  computeCycleBrightSpots,
  computeCycleComparison,
  computeCycleLagAnalysis,
  computeNodeFailureInsights,
  computeTeamTicketSla,
  computeTicketPickupStats,
  computeTicketResolutionStats,
  computeTicketsByAssignee,
  generateCycleRecommendations,
  getExecutedScenarioNodeIds,
  getRegressionStage,
  getStatus,
  isFlaky,
  resolveCycleForTimestamp,
  wasExecutedInCycle,
} from './selectors'
import type { Cycle, FlowNode, GroupDashboard, Run, Team, Template, Ticket } from '../types'

function cycle(id: string, startedAt: number, closedAt: number | null): Cycle {
  return { id, label: id, startedAt, closedAt }
}

function scenarioNode(id: string): FlowNode {
  return { id, type: 'operation', data: { label: id, isScenario: true } }
}

function configNode(id: string): FlowNode {
  return { id, type: 'config', data: { label: id, isScenario: false } }
}

function regressionInfoNode(): FlowNode {
  return { id: 'info', type: 'regressionInfo', data: { label: 'Info', enabled: true, labels: ['Regression'] } }
}

function run(overrides: Partial<Run> & Pick<Run, 'id' | 'timestamp' | 'cycleId'>): Run {
  return { overallStatus: 'Success', results: {}, ...overrides }
}

function template(overrides: Partial<Template> = {}): Template {
  return {
    id: 't1',
    symphonyTemplateId: 'sym-1',
    symphonyTemplateName: 'Template 1',
    description: '',
    nodes: [],
    edges: [],
    runHistory: [],
    tickets: [],
    lastSyncedAt: 0,
    createdAt: 0,
    updatedAt: 0,
    teamId: null,
    ...overrides,
  }
}

describe('resolveCycleForTimestamp', () => {
  const cycles = [cycle('c1', 1000, 2000), cycle('c2', 2000, 3000), cycle('c3', 3000, null)]

  it('matches the cycle whose [startedAt, closedAt) window contains the timestamp', () => {
    expect(resolveCycleForTimestamp(cycles, 1500)).toBe('c1')
    expect(resolveCycleForTimestamp(cycles, 2000)).toBe('c2') // boundary belongs to the cycle that starts there
    expect(resolveCycleForTimestamp(cycles, 2999)).toBe('c2')
  })

  it('falls into the open-ended current cycle', () => {
    expect(resolveCycleForTimestamp(cycles, 5000)).toBe('c3')
  })

  it('falls back to the earliest cycle for a timestamp before any cycle existed', () => {
    expect(resolveCycleForTimestamp(cycles, 0)).toBe('c1')
  })

  it('is independent of array order', () => {
    const shuffled = [cycles[2], cycles[0], cycles[1]]
    expect(resolveCycleForTimestamp(shuffled, 1500)).toBe('c1')
  })
})

describe('getExecutedScenarioNodeIds', () => {
  it('only counts scenario nodes from the latest run in the cycle, not config nodes or older runs', () => {
    const t = template({
      nodes: [scenarioNode('s1'), scenarioNode('s2'), configNode('cfg')],
      runHistory: [
        run({ id: 'r1', timestamp: 100, cycleId: 'c1', results: { s1: { status: 'pass' }, cfg: { status: 'pass' } } }),
        run({ id: 'r2', timestamp: 200, cycleId: 'c1', results: { s2: { status: 'fail' } } }),
      ],
    })
    // Only r2 is "latest" — s1 (from the older r1) must NOT still count.
    const ids = getExecutedScenarioNodeIds(t, 'c1')
    expect(ids.has('s1')).toBe(false)
    expect(ids.has('s2')).toBe(true)
    expect(ids.has('cfg')).toBe(false)
  })

  it('counts a hold-status node as reached, same as pass/fail', () => {
    const t = template({
      nodes: [scenarioNode('s1')],
      runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', results: { s1: { status: 'hold' } } })],
    })
    expect(getExecutedScenarioNodeIds(t, 'c1').has('s1')).toBe(true)
  })

  it('does not count a node missing from results (still Planned/Awaiting)', () => {
    const t = template({
      nodes: [scenarioNode('s1'), scenarioNode('s2')],
      runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', results: { s1: { status: 'pass' } } })],
    })
    expect(getExecutedScenarioNodeIds(t, 'c1').has('s2')).toBe(false)
  })
})

describe('wasExecutedInCycle', () => {
  it('is false when the template has no scenario nodes at all', () => {
    const t = template({ nodes: [configNode('cfg')] })
    expect(wasExecutedInCycle(t, 'c1')).toBe(false)
  })

  it('is false when no run exists for the cycle', () => {
    const t = template({ nodes: [scenarioNode('s1')] })
    expect(wasExecutedInCycle(t, 'c1')).toBe(false)
  })

  it('is false when some scenario nodes are still pending (not pass/fail/hold)', () => {
    const t = template({
      nodes: [scenarioNode('s1'), scenarioNode('s2')],
      runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: 'Failed', results: { s1: { status: 'fail' } } })],
    })
    // A job marked "Failed" overall with s2 still Planned/Awaiting must NOT
    // count as run yet — this was the exact bug this logic fixes.
    expect(wasExecutedInCycle(t, 'c1')).toBe(false)
  })

  it('is true once every scenario node reaches pass/fail/hold, regardless of overall job status', () => {
    const t = template({
      nodes: [scenarioNode('s1'), scenarioNode('s2')],
      runHistory: [
        run({
          id: 'r1',
          timestamp: 100,
          cycleId: 'c1',
          overallStatus: 'Failed',
          results: { s1: { status: 'fail' }, s2: { status: 'hold' } },
        }),
      ],
    })
    expect(wasExecutedInCycle(t, 'c1')).toBe(true)
  })
})

describe('getStatus', () => {
  const nodes = [scenarioNode('s1')]

  it('returns "Not Run" when no run exists for the cycle', () => {
    expect(getStatus(template({ nodes }), 'c1')).toBe('Not Run')
  })

  it('returns "Success" / "Failed" as-is', () => {
    const success = template({ nodes, runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: 'Success' })] })
    const failed = template({ nodes, runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: 'Failed' })] })
    expect(getStatus(success, 'c1')).toBe('Success')
    expect(getStatus(failed, 'c1')).toBe('Failed')
  })

  it('normalizes any other raw Symphony status to "In Progress" instead of collapsing it to Not Run or Failed', () => {
    for (const raw of ['On Hold', 'Running', 'Approved', 'Awaiting', 'Unknown']) {
      const t = template({ nodes, runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: raw })] })
      expect(getStatus(t, 'c1')).toBe('In Progress')
    }
  })
})

describe('isFlaky', () => {
  it('is false with fewer than 2 runs', () => {
    expect(isFlaky(template({ runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: 'Success' })] }))).toBe(false)
  })

  it('is true when the latest run passed but a recent prior run failed', () => {
    const t = template({
      runHistory: [
        run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: 'Failed' }),
        run({ id: 'r2', timestamp: 200, cycleId: 'c1', overallStatus: 'Success' }),
      ],
    })
    expect(isFlaky(t)).toBe(true)
  })

  it('is false when the latest run failed (not flaky, just currently broken)', () => {
    const t = template({
      runHistory: [
        run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: 'Success' }),
        run({ id: 'r2', timestamp: 200, cycleId: 'c1', overallStatus: 'Failed' }),
      ],
    })
    expect(isFlaky(t)).toBe(false)
  })

  it('is false when every recent run agrees', () => {
    const t = template({
      runHistory: [
        run({ id: 'r1', timestamp: 100, cycleId: 'c1', overallStatus: 'Success' }),
        run({ id: 'r2', timestamp: 200, cycleId: 'c1', overallStatus: 'Success' }),
      ],
    })
    expect(isFlaky(t)).toBe(false)
  })
})

function groupDashboard(overrides: Partial<GroupDashboard> = {}): GroupDashboard {
  return {
    id: 'g1',
    name: 'Group 1',
    templateCount: 2,
    totalNodes: 2,
    testedNodes: 0,
    passNodes: 0,
    failNodes: 0,
    pct: 0,
    templatesRunCount: 0,
    templatesRunPct: 0,
    finishedAt: null,
    isOverdue: false,
    templates: [],
    ...overrides,
  }
}

describe('getRegressionStage', () => {
  it('is Finished once finishedAt is set, regardless of isOverdue', () => {
    expect(getRegressionStage(groupDashboard({ finishedAt: 1000, isOverdue: true }))).toBe('Finished')
  })

  it('is Blocked when overdue and not finished', () => {
    expect(getRegressionStage(groupDashboard({ isOverdue: true }))).toBe('Blocked')
  })

  it('is Not started when nothing has run yet', () => {
    expect(getRegressionStage(groupDashboard({ templatesRunCount: 0 }))).toBe('Not started')
  })

  it('is In progress once something has run but it is not overdue or finished', () => {
    expect(getRegressionStage(groupDashboard({ templatesRunCount: 1, templateCount: 3 }))).toBe('In progress')
  })
})

describe('computeNodeFailureInsights', () => {
  it('ranks nodes by fail count across the whole run history, not just the active cycle', () => {
    const t = template({
      nodes: [regressionInfoNode(), scenarioNode('s1'), scenarioNode('s2')],
      runHistory: [
        run({ id: 'r1', timestamp: 100, cycleId: 'c1', results: { s1: { status: 'fail' }, s2: { status: 'pass' } } }),
        run({ id: 'r2', timestamp: 200, cycleId: 'c2', results: { s1: { status: 'fail' }, s2: { status: 'fail' } } }),
        run({ id: 'r3', timestamp: 300, cycleId: 'c2', results: { s1: { status: 'pass' }, s2: { status: 'pass' } } }),
      ],
    })
    const insights = computeNodeFailureInsights([t])
    expect(insights[0].nodeId).toBe('s1')
    expect(insights[0].failCount).toBe(2)
    expect(insights[0].runCount).toBe(3)
    expect(insights.find((n) => n.nodeId === 's2')?.failCount).toBe(1)
  })

  it('excludes a template that is not enabled for regression', () => {
    const t = template({
      nodes: [scenarioNode('s1')], // no regressionInfo node at all
      runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', results: { s1: { status: 'fail' } } })],
    })
    expect(computeNodeFailureInsights([t])).toEqual([])
  })

  it('omits a node with zero failures', () => {
    const t = template({
      nodes: [regressionInfoNode(), scenarioNode('s1')],
      runHistory: [run({ id: 'r1', timestamp: 100, cycleId: 'c1', results: { s1: { status: 'pass' } } })],
    })
    expect(computeNodeFailureInsights([t])).toEqual([])
  })
})

function ticket(overrides: Partial<Ticket> & Pick<Ticket, 'id' | 'cycleId'>): Ticket {
  return {
    runId: null,
    nodeId: null,
    ticketId: 'T-1',
    system: 'Azure DevOps',
    organization: 'org',
    severity: 'Medium',
    status: 'Open',
    boardState: null,
    assignee: '',
    scenario: null,
    summary: '',
    url: '',
    lastActivityAt: 0,
    createdAt: 0,
    ...overrides,
  }
}

describe('computeTicketResolutionStats', () => {
  it('averages resolution days for closed tickets across every cycle, not just the active one', () => {
    const day = 86400000
    const t = template({
      tickets: [
        ticket({ id: 't1', cycleId: 'c1', status: 'Closed', createdAt: 0, lastActivityAt: 2 * day }),
        ticket({ id: 't2', cycleId: 'c1', status: 'Closed', createdAt: 0, lastActivityAt: 4 * day }),
        ticket({ id: 't3', cycleId: 'c2', status: 'Closed', createdAt: 0, lastActivityAt: 10 * day }), // older cycle — still counted
        ticket({ id: 't4', cycleId: 'c1', status: 'Open', createdAt: 0, lastActivityAt: 0 }),
      ],
    })
    const stats = computeTicketResolutionStats([t])
    expect(stats.closedCount).toBe(3)
    expect(stats.avgResolutionDays).toBe(5.3)
  })

  it('returns null avgResolutionDays when there are no closed tickets to measure', () => {
    const t = template({ tickets: [ticket({ id: 't1', cycleId: 'c1', status: 'Open' })] })
    expect(computeTicketResolutionStats([t]).avgResolutionDays).toBe(null)
  })
})

describe('computeTeamTicketSla', () => {
  function team(overrides: Partial<Team> = {}): Team {
    return { id: 'team-1', name: 'Cloud', regressionBudgetDays: null, ...overrides }
  }

  it('flags an open ticket older than its own team\'s regression window', () => {
    const day = 86400000
    const t = template({
      teamId: 'team-1',
      tickets: [
        ticket({ id: 't1', cycleId: 'c1', status: 'Open', createdAt: 0 }),
        ticket({ id: 't2', cycleId: 'c1', status: 'Open', createdAt: Date.now() - 1 * day }), // within window
      ],
    })
    const [insight] = computeTeamTicketSla([t], [team({ regressionBudgetDays: 15 })])
    expect(insight.windowDays).toBe(15)
    expect(insight.overdueTickets.map((x) => x.ticketId)).toEqual(['T-1'])
  })

  it('tracks no SLA for a team with no regression window set', () => {
    const t = template({ teamId: 'team-1', tickets: [ticket({ id: 't1', cycleId: 'c1', status: 'Open', createdAt: 0 })] })
    const [insight] = computeTeamTicketSla([t], [team({ regressionBudgetDays: null })])
    expect(insight.windowDays).toBe(null)
    expect(insight.overdueTickets).toEqual([])
  })

  it('ignores tickets belonging to a different team', () => {
    const day = 86400000
    const t = template({ teamId: 'team-2', tickets: [ticket({ id: 't1', cycleId: 'c1', status: 'Open', createdAt: Date.now() - 30 * day })] })
    const [insight] = computeTeamTicketSla([t], [team({ id: 'team-1', regressionBudgetDays: 5 })])
    expect(insight.overdueTickets).toEqual([])
  })

  it('does not count a closed ticket as overdue', () => {
    const day = 86400000
    const t = template({
      teamId: 'team-1',
      tickets: [ticket({ id: 't1', cycleId: 'c1', status: 'Closed', createdAt: Date.now() - 30 * day })],
    })
    const [insight] = computeTeamTicketSla([t], [team({ regressionBudgetDays: 5 })])
    expect(insight.overdueTickets).toEqual([])
  })
})

describe('computeTicketsByAssignee', () => {
  it('groups open tickets by assignee, ranked by count', () => {
    const t = template({
      tickets: [
        ticket({ id: 't1', cycleId: 'c1', status: 'Open', assignee: 'A. Krishnan' }),
        ticket({ id: 't2', cycleId: 'c1', status: 'Open', assignee: 'A. Krishnan' }),
        ticket({ id: 't3', cycleId: 'c1', status: 'Open', assignee: 'R. Menon' }),
        ticket({ id: 't4', cycleId: 'c1', status: 'Closed', assignee: 'R. Menon' }), // closed — excluded
      ],
    })
    const workload = computeTicketsByAssignee([t])
    expect(workload.map((w) => [w.assignee, w.openCount])).toEqual([
      ['A. Krishnan', 2],
      ['R. Menon', 1],
    ])
  })

  it('buckets an unassigned open ticket under "Unassigned"', () => {
    const t = template({ tickets: [ticket({ id: 't1', cycleId: 'c1', status: 'Open', assignee: '' })] })
    const [entry] = computeTicketsByAssignee([t])
    expect(entry.assignee).toBe('Unassigned')
    expect(entry.openCount).toBe(1)
  })
})

describe('computeTicketPickupStats', () => {
  it('averages days from createdAt to assignedAt for tickets that have one', () => {
    const day = 86400000
    const t = template({
      tickets: [
        ticket({ id: 't1', cycleId: 'c1', createdAt: 0, assignedAt: 2 * day }),
        ticket({ id: 't2', cycleId: 'c1', createdAt: 0, assignedAt: 4 * day }),
        ticket({ id: 't3', cycleId: 'c1', createdAt: 0 }), // never picked up — excluded from the average
      ],
    })
    const stats = computeTicketPickupStats([t])
    expect(stats.avgPickupDays).toBe(3)
  })

  it('counts open tickets with no assignee as unpicked', () => {
    const t = template({
      tickets: [
        ticket({ id: 't1', cycleId: 'c1', status: 'Open', assignee: '' }),
        ticket({ id: 't2', cycleId: 'c1', status: 'Open', assignee: 'A. Krishnan' }),
        ticket({ id: 't3', cycleId: 'c1', status: 'Closed', assignee: '' }), // closed — not "unpicked" in any actionable sense
      ],
    })
    expect(computeTicketPickupStats([t]).unpickedCount).toBe(1)
  })
})

describe('computeCycleComparison', () => {
  function team(overrides: Partial<Team> = {}): Team {
    return { id: 'team-1', name: 'Cloud', regressionBudgetDays: null, ...overrides }
  }

  it('reports one row per team per cycle, most recent cycle first', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, 10 * day), cycle('c2', 10 * day, null)]
    const t = template({ teamId: 'team-1', nodes: [regressionInfoNode(), scenarioNode('s1')], runHistory: [run({ id: 'r1', timestamp: 2 * day, cycleId: 'c1', results: { s1: { status: 'pass' } } })] })
    const rows = computeCycleComparison([t], [team()], cycles)
    expect(rows.map((r) => r.cycleId)).toEqual(['c2', 'c1'])
    expect(rows[1].cycleOpen).toBe(false)
    expect(rows[0].cycleOpen).toBe(true)
  })

  it('counts tickets raised/closed scoped to that specific cycle', () => {
    const cycles = [cycle('c1', 0, 1000)]
    const t = template({
      teamId: 'team-1',
      tickets: [
        ticket({ id: 't1', cycleId: 'c1', status: 'Closed' }),
        ticket({ id: 't2', cycleId: 'c1', status: 'Open' }),
        ticket({ id: 't3', cycleId: 'c-other', status: 'Closed' }), // different cycle — excluded
      ],
    })
    const [row] = computeCycleComparison([t], [team()], cycles)
    expect(row.ticketsRaised).toBe(2)
    expect(row.ticketsClosed).toBe(1)
  })

  it('flags metBudget false when the team never finished a cycle with a window set', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, 20 * day)]
    const t = template({ teamId: 'team-1', nodes: [regressionInfoNode(), scenarioNode('s1')], runHistory: [] })
    const [row] = computeCycleComparison([t], [team({ regressionBudgetDays: 10 })], cycles)
    expect(row.metBudget).toBe(false)
  })

  it('reports metBudget as null when the team has no regression window', () => {
    const cycles = [cycle('c1', 0, 1000)]
    const t = template({ teamId: 'team-1' })
    const [row] = computeCycleComparison([t], [team({ regressionBudgetDays: null })], cycles)
    expect(row.metBudget).toBe(null)
  })
})

describe('computeCycleLagAnalysis', () => {
  it('ranks templates by how long after a closed cycle started they first ran, highest first', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, 20 * day)]
    const fast = template({ id: 'fast', teamId: 'team-1', nodes: [regressionInfoNode()], runHistory: [run({ id: 'r1', timestamp: 1 * day, cycleId: 'c1' })] })
    const slow = template({ id: 'slow', teamId: 'team-1', nodes: [regressionInfoNode()], runHistory: [run({ id: 'r2', timestamp: 8 * day, cycleId: 'c1' })] })
    const entries = computeCycleLagAnalysis([fast, slow], [], cycles)
    expect(entries.map((e) => e.templateId)).toEqual(['slow', 'fast'])
    expect(entries[0].lagDays).toBe(8)
  })

  it('excludes the still-open active cycle', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, null)]
    const t = template({ nodes: [regressionInfoNode()], runHistory: [run({ id: 'r1', timestamp: 5 * day, cycleId: 'c1' })] })
    expect(computeCycleLagAnalysis([t], [], cycles)).toEqual([])
  })

  it('skips a template that never ran in that closed cycle (a miss, not a lag)', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, 10 * day)]
    const t = template({ nodes: [regressionInfoNode()], runHistory: [] })
    expect(computeCycleLagAnalysis([t], [], cycles)).toEqual([])
  })
})

describe('computeCycleBrightSpots', () => {
  it('requires at least 2 closed cycles of history before calling a template reliable', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, 10 * day)]
    const t = template({
      nodes: [regressionInfoNode(), scenarioNode('s1')],
      runHistory: [run({ id: 'r1', timestamp: 1 * day, cycleId: 'c1', results: { s1: { status: 'pass' } } })],
    })
    expect(computeCycleBrightSpots([t], [], cycles)).toEqual([])
  })

  it('ranks qualifying templates by lowest average lag, highest first excluded if pass rate is low', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, 10 * day), cycle('c2', 10 * day, 20 * day)]
    const clean = template({
      id: 'clean',
      nodes: [regressionInfoNode(), scenarioNode('s1')],
      runHistory: [
        run({ id: 'r1', timestamp: 1 * day, cycleId: 'c1', results: { s1: { status: 'pass' } } }),
        run({ id: 'r2', timestamp: 11 * day, cycleId: 'c2', results: { s1: { status: 'pass' } } }),
      ],
    })
    const flaky = template({
      id: 'flaky',
      nodes: [regressionInfoNode(), scenarioNode('s1')],
      runHistory: [
        run({ id: 'r3', timestamp: 1 * day, cycleId: 'c1', results: { s1: { status: 'fail' } } }),
        run({ id: 'r4', timestamp: 11 * day, cycleId: 'c2', results: { s1: { status: 'fail' } } }),
      ],
    })
    const entries = computeCycleBrightSpots([clean, flaky], [], cycles)
    expect(entries.map((e) => e.templateId)).toEqual(['clean'])
    expect(entries[0].avgPassRate).toBe(100)
  })
})

describe('generateCycleRecommendations', () => {
  it('flags a team that missed its budget in 2+ of its last 3 closed cycles', () => {
    const rows = [
      { cycleId: 'c3', cycleLabel: 'c3', cycleOpen: false, teamId: 't1', teamName: 'SAP', stage: 'Blocked' as const, day: 20, templatesRun: 1, templateCount: 2, passRate: 50, budgetDays: 10, metBudget: false, ticketsRaised: 0, ticketsClosed: 0 },
      { cycleId: 'c2', cycleLabel: 'c2', cycleOpen: false, teamId: 't1', teamName: 'SAP', stage: 'Blocked' as const, day: 15, templatesRun: 1, templateCount: 2, passRate: 50, budgetDays: 10, metBudget: false, ticketsRaised: 0, ticketsClosed: 0 },
      { cycleId: 'c1', cycleLabel: 'c1', cycleOpen: false, teamId: 't1', teamName: 'SAP', stage: 'Finished' as const, day: 9, templatesRun: 2, templateCount: 2, passRate: 100, budgetDays: 10, metBudget: true, ticketsRaised: 0, ticketsClosed: 0 },
    ]
    const recs = generateCycleRecommendations(rows, [], [])
    expect(recs.some((r) => r.severity === 'critical' && r.text.includes('SAP'))).toBe(true)
  })

  it('praises a team that met budget in every one of its last 3+ closed cycles', () => {
    const rows = ['c3', 'c2', 'c1'].map((id, i) => ({
      cycleId: id,
      cycleLabel: id,
      cycleOpen: false,
      teamId: 't1',
      teamName: 'Cloud',
      stage: 'Finished' as const,
      day: 5 + i,
      templatesRun: 2,
      templateCount: 2,
      passRate: 100,
      budgetDays: 10,
      metBudget: true,
      ticketsRaised: 0,
      ticketsClosed: 0,
    }))
    const recs = generateCycleRecommendations(rows, [], [])
    expect(recs.some((r) => r.severity === 'positive' && r.text.includes('Cloud'))).toBe(true)
  })

  it('flags a node failing in more than half its runs', () => {
    const recs = generateCycleRecommendations([], [{ templateId: 't1', templateName: 'Tpl A', nodeId: 'n1', nodeLabel: 'Create Subnet', failCount: 4, runCount: 5 }], [])
    expect(recs.some((r) => r.severity === 'warning' && r.text.includes('Create Subnet'))).toBe(true)
  })

  it('calls out a bright-spot template', () => {
    const recs = generateCycleRecommendations([], [], [{ templateId: 't1', templateName: 'Tpl A', teamName: 'Cloud', avgLagDays: 1, avgPassRate: 100, cyclesCounted: 3 }])
    expect(recs.some((r) => r.severity === 'positive' && r.text.includes('Tpl A'))).toBe(true)
  })
})

describe('buildNotifications', () => {
  it('raises a ticket_sla_breach item for a team with an overdue ticket', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, null)]
    const t = template({
      teamId: 'team-1',
      tickets: [ticket({ id: 't1', cycleId: 'c1', status: 'Open', createdAt: Date.now() - 30 * day })],
    })
    const team: Team = { id: 'team-1', name: 'Cloud', regressionBudgetDays: 5 }
    const items = buildNotifications([t], cycles, 'c1', [], [team])
    expect(items.some((i) => i.kind === 'ticket_sla_breach' && i.title.includes('Cloud'))).toBe(true)
  })

  it('raises no ticket_sla_breach item for a team with no regression window set', () => {
    const day = 86400000
    const cycles = [cycle('c1', 0, null)]
    const t = template({
      teamId: 'team-1',
      tickets: [ticket({ id: 't1', cycleId: 'c1', status: 'Open', createdAt: Date.now() - 30 * day })],
    })
    const team: Team = { id: 'team-1', name: 'Cloud', regressionBudgetDays: null }
    const items = buildNotifications([t], cycles, 'c1', [], [team])
    expect(items.some((i) => i.kind === 'ticket_sla_breach')).toBe(false)
  })
})
