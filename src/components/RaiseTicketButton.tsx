import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useStore } from '../store/useStore'
import { useAuthStore } from '../store/useAuthStore'
import { hasAnyWriteAccess } from '../lib/permissions'
import { getEquoraIntegrationStatus } from '../lib/equoraConnector'
import type { Ticket } from '../types'

function ticketStatusClass(status: string): string {
  return status.replace(/[^a-z]/gi, '').toLowerCase()
}

type Phase = 'idle' | 'checking' | 'not-configured' | 'raising' | 'syncing'

interface RaiseTicketButtonProps {
  templateId: string
  templateName: string
  runId: string | number | null
  nodeId: string
  scenario: string
  reason?: string | null
  log?: string
  existingTicket: Ticket | null
}

// Sits right next to a failed node's error log, wherever one's shown
// (the template's latest node details, and a past run's own node
// breakdown) — raises a real ticket in Equora Work-Bot, using the node's
// own log as the description, rather than asking for a ticket id that
// doesn't exist yet.
export default function RaiseTicketButton({ templateId, templateName, runId, nodeId, scenario, reason, log, existingTicket }: RaiseTicketButtonProps) {
  const role = useAuthStore((s) => s.role)
  const teamIds = useAuthStore((s) => s.teamIds)
  const canWrite = hasAnyWriteAccess({ role, teamIds })
  const raiseTicketForNode = useStore((s) => s.raiseTicketForNode)
  const syncTicketFromBoard = useStore((s) => s.syncTicketFromBoard)

  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)

  if (existingTicket) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
        <a className="ticket-link" href={existingTicket.url} target="_blank" rel="noreferrer">
          {existingTicket.ticketId} ↗
        </a>
        <span
          className={`tstatus ${ticketStatusClass(existingTicket.status)}`}
          title={existingTicket.boardState ? `Board state: ${existingTicket.boardState}` : undefined}
        >
          {existingTicket.boardState || existingTicket.status}
        </span>
        {canWrite && (
          <button
            className="icon-btn"
            title="Sync status from board"
            disabled={phase === 'syncing'}
            onClick={async () => {
              setPhase('syncing')
              try {
                await syncTicketFromBoard(templateId, existingTicket.id)
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err))
                setTimeout(() => setError(null), 5000)
              } finally {
                setPhase('idle')
              }
            }}
          >
            <span className={phase === 'syncing' ? 'spinning' : undefined}>⟳</span>
          </button>
        )}
        {error && <span style={{ fontSize: 11, color: 'var(--critical)' }}>{error}</span>}
      </div>
    )
  }

  if (!canWrite) return null

  const handleClick = async () => {
    setPhase('checking')
    setError(null)
    try {
      const { configured } = await getEquoraIntegrationStatus()
      if (!configured) {
        setPhase('not-configured')
        return
      }
      setPhase('raising')
      await raiseTicketForNode(templateId, {
        runId,
        nodeId,
        scenario,
        title: `${scenario} failed — ${templateName}`,
        description: log || reason || 'No log captured for this failure.',
      })
      setPhase('idle')
    } catch (err) {
      setPhase('idle')
      setError(err instanceof Error ? err.message : String(err))
      setTimeout(() => setError(null), 7000)
    }
  }

  if (phase === 'not-configured') {
    return (
      <p style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6 }}>
        Equora isn't configured yet — <Link to="/settings">add it in Settings</Link> to raise tickets.
      </p>
    )
  }

  return (
    <div style={{ marginTop: 6 }}>
      <button className="btn small" disabled={phase === 'checking' || phase === 'raising'} onClick={handleClick}>
        {phase === 'raising' ? 'Raising ticket…' : phase === 'checking' ? 'Checking…' : '+ Raise ticket'}
      </button>
      {error && <p style={{ fontSize: 11, color: 'var(--critical)', marginTop: 4 }}>{error}</p>}
    </div>
  )
}
