import { useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore'

interface Hit {
  id: string
  kind: 'Template' | 'Team' | 'Group' | 'Ticket'
  label: string
  sub: string
  href: string
}

// Client-side only — everything it searches is already in the store (no new
// API), so results are instant and there's nothing new to keep in sync.
export default function GlobalSearch() {
  const templates = useStore((s) => s.templates)
  const teams = useStore((s) => s.teams)
  const groups = useStore((s) => s.groups)
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const hits = useMemo<Hit[]>(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const out: Hit[] = []

    templates.forEach((t) => {
      if (t.symphonyTemplateName.toLowerCase().includes(q) || t.symphonyTemplateId.toLowerCase().includes(q)) {
        out.push({ id: `tpl-${t.id}`, kind: 'Template', label: t.symphonyTemplateName, sub: t.symphonyGroup || 'Ungrouped', href: `/templates/${t.id}` })
      }
    })
    teams.forEach((tm) => {
      if (tm.name.toLowerCase().includes(q)) {
        out.push({ id: `team-${tm.id}`, kind: 'Team', label: tm.name, sub: `${templates.filter((t) => t.teamId === tm.id).length} templates`, href: '/teams' })
      }
    })
    groups.forEach((g) => {
      if (g.name.toLowerCase().includes(q)) {
        out.push({ id: `grp-${g.id}`, kind: 'Group', label: g.name, sub: `${g.templateIds.length} templates`, href: '/teams' })
      }
    })
    templates.forEach((t) => {
      ;(t.tickets || []).forEach((tk) => {
        if (tk.ticketId.toLowerCase().includes(q) || tk.summary.toLowerCase().includes(q)) {
          out.push({ id: `tk-${tk.id}`, kind: 'Ticket', label: tk.ticketId, sub: `${tk.summary} — ${t.symphonyTemplateName}`, href: `/templates/${t.id}` })
        }
      })
    })

    return out.slice(0, 20)
  }, [query, templates, teams, groups])

  const go = (href: string) => {
    navigate(href)
    setQuery('')
    setOpen(false)
    inputRef.current?.blur()
  }

  return (
    <div className="global-search" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false) }}>
      <svg className="global-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" width={15} height={15} aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="M21 21l-4.3-4.3" />
      </svg>
      <input
        ref={inputRef}
        className="global-search-input"
        type="search"
        placeholder="Search templates, teams, groups, tickets…"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && hits[0]) go(hits[0].href)
          if (e.key === 'Escape') {
            setQuery('')
            setOpen(false)
          }
        }}
      />
      {open && query.trim() && (
        <div className="global-search-results">
          {hits.length === 0 && <div className="global-search-empty">No matches for "{query}"</div>}
          {hits.map((h) => (
            <button key={h.id} type="button" className="global-search-hit" onClick={() => go(h.href)}>
              <span className="global-search-kind">{h.kind}</span>
              <span className="global-search-text">
                <span className="global-search-label">{h.label}</span>
                <span className="global-search-sub">{h.sub}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
