import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore'
import { buildNotifications, type NotificationItem } from '../lib/selectors'
import { formatDateTime } from '../lib/format'

const STORAGE_KEY = 'vertex.notifications.lastSeen'

const KIND_LABEL: Record<NotificationItem['kind'], string> = {
  failed_node: 'Failed',
  overdue_team: 'Overdue',
  stale_ticket: 'Stale ticket',
}

// Everything here is derived live from state already in the store (see
// selectors.ts's buildNotifications) — there's no separate notifications
// table to keep in sync. "Seen" is tracked client-side only, so a second
// browser signed in to the same account sees its own unread count.
export default function NotificationBell() {
  const templates = useStore((s) => s.templates)
  const cycles = useStore((s) => s.cycles)
  const activeCycleId = useStore((s) => s.activeCycleId)
  const groups = useStore((s) => s.groups)
  const teams = useStore((s) => s.teams)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [lastSeen, setLastSeen] = useState<number>(() => Number(window.localStorage.getItem(STORAGE_KEY) || 0))

  const items = useMemo(
    () => buildNotifications(templates, cycles, activeCycleId || '', groups, teams),
    [templates, cycles, activeCycleId, groups, teams]
  )
  const unreadCount = items.filter((i) => i.at > lastSeen).length

  const toggle = () => {
    setOpen((wasOpen) => {
      const willOpen = !wasOpen
      if (willOpen) {
        const now = Date.now()
        window.localStorage.setItem(STORAGE_KEY, String(now))
        setLastSeen(now)
      }
      return willOpen
    })
  }

  const go = (href: string) => {
    navigate(href)
    setOpen(false)
  }

  return (
    <div
      className="notification-bell"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false)
      }}
    >
      <button type="button" className="icon-btn notification-toggle" onClick={toggle} aria-label={`Notifications (${items.length})`}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" width={17} height={17} aria-hidden="true">
          <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 && <span className="notification-count">{unreadCount > 9 ? '9+' : unreadCount}</span>}
      </button>

      {open && (
        <div className="notification-panel">
          <div className="notification-panel-head">Notifications</div>
          {items.length === 0 && <div className="notification-empty">Nothing needs attention right now.</div>}
          {items.slice(0, 12).map((n) => (
            <button key={n.id} type="button" className="notification-item" onClick={() => go(n.href)}>
              <span className={`notification-kind ${n.kind}`}>{KIND_LABEL[n.kind]}</span>
              <span className="notification-body">
                <span className="notification-title">{n.title}</span>
                <span className="notification-detail">{n.detail}</span>
                {n.at > 0 && <span className="notification-at">{formatDateTime(n.at)}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
