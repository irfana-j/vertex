import { describe, expect, it } from 'vitest'
import {
  getExecutedScenarioNodeIds,
  getStatus,
  isFlaky,
  resolveCycleForTimestamp,
  wasExecutedInCycle,
} from './selectors'
import type { Cycle, FlowNode, Run, Template } from '../types'

function cycle(id: string, startedAt: number, closedAt: number | null): Cycle {
  return { id, label: id, startedAt, closedAt }
}

function scenarioNode(id: string): FlowNode {
  return { id, type: 'operation', data: { label: id, isScenario: true } }
}

function configNode(id: string): FlowNode {
  return { id, type: 'config', data: { label: id, isScenario: false } }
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
