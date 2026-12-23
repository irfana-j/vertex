import { jsPDF } from 'jspdf'

// A one-page-per-team status snapshot meant to replace a status meeting —
// "forward this instead of booking a call." Built from the exact same
// numbers the Dashboard's Insights section already shows (regression
// stage, ticket SLA, failing nodes, resolution/pickup stats), just laid
// out as something to save or attach rather than read on screen. Follows
// ticketReport.ts's own pattern (jsPDF, a field() helper, one exported
// builder returning a Blob) rather than introducing a second PDF style.
export interface StatusReportTeamSection {
  teamName: string
  stage: string
  day: number
  templatesRun: number
  templateCount: number
  passRate: number
  slaWindowDays: number | null
  overdueTicketCount: number
  openTicketCount: number
  topFailingNodes: { nodeLabel: string; templateName: string; failCount: number; runCount: number }[]
}

export interface StatusReportInput {
  cycleLabel: string
  generatedAt: number
  // Across every cycle, not just this one — same scope as the Dashboard's
  // own "Tickets: time to close" panel, for the same reason (a ticket's
  // lifecycle outlives a short cycle).
  avgResolutionDays: number | null
  closedCount: number
  avgPickupDays: number | null
  unpickedCount: number
  staleCount: number
  teams: StatusReportTeamSection[]
}

function fmtTimestamp(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function buildStatusReportPdf(input: StatusReportInput): Blob {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  const marginX = 48
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageBottom = doc.internal.pageSize.getHeight() - 48
  const contentWidth = pageWidth - marginX * 2
  let y = 56

  const ensureRoom = (needed: number) => {
    if (y + needed > pageBottom) {
      doc.addPage()
      y = 56
    }
  }

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text('Regression Status Report', marginX, y)
  y += 20

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(110)
  doc.text(`${input.cycleLabel} cycle — generated ${fmtTimestamp(input.generatedAt)} — Vertex Regression Studio`, marginX, y)
  doc.setTextColor(0)
  y += 26

  const field = (label: string, value: string) => {
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(10)
    doc.text(label, marginX, y)
    doc.setFont('helvetica', 'normal')
    const lines = doc.splitTextToSize(value || '—', contentWidth - 170)
    doc.text(lines, marginX + 170, y)
    y += Math.max(16, lines.length * 13)
  }

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(12)
  doc.text('Overall ticket health', marginX, y)
  y += 16
  field('Avg. days to pick up:', input.avgPickupDays !== null ? `${input.avgPickupDays} (${input.unpickedCount} unassigned right now)` : `No ticket picked up yet (${input.unpickedCount} unassigned right now)`)
  field('Avg. days to close:', input.avgResolutionDays !== null ? `${input.avgResolutionDays} (${input.closedCount} closed so far)` : 'No tickets closed yet')
  field('Stale right now:', `${input.staleCount} (no board activity in 5+ days)`)
  y += 8

  for (const team of input.teams) {
    ensureRoom(140)
    doc.setDrawColor(210)
    doc.line(marginX, y, pageWidth - marginX, y)
    y += 20

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(13)
    doc.text(team.teamName, marginX, y)
    y += 18

    doc.setFontSize(10)
    field('Stage:', `${team.stage} — Day ${team.day}`)
    field('Templates run:', `${team.templatesRun}/${team.templateCount}`)
    field('Pass rate:', `${team.passRate}%`)
    field(
      'Ticket SLA:',
      team.slaWindowDays === null
        ? 'No window set'
        : team.overdueTicketCount > 0
          ? `${team.overdueTicketCount} ticket(s) past the ${team.slaWindowDays}-day window`
          : `Within the ${team.slaWindowDays}-day window`
    )
    field('Open tickets:', String(team.openTicketCount))

    if (team.topFailingNodes.length) {
      y += 4
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(10.5)
      doc.text('Most frequently failing nodes:', marginX, y)
      y += 14
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(9.5)
      team.topFailingNodes.forEach((n) => {
        ensureRoom(13)
        doc.text(`• ${n.nodeLabel} — ${n.templateName} (${n.failCount}/${n.runCount} fails)`, marginX + 8, y)
        y += 13
      })
    }
    y += 10
  }

  return doc.output('blob')
}
