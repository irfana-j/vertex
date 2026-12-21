import { useState } from 'react'
import { useStore } from '../store/useStore'
import { getGroupColor } from '../data/constants'
import type { RegressionGroup, Team } from '../types'

// Team/Regression-Group management — moved here from Settings so it has its
// own primary nav item (Settings keeps only Integrations + Users). Same
// store actions, same affordances (inline rename, regression-window-days,
// delete-with-affected-count confirm) as before, just promoted out from
// under an admin-only settings page into one of its own.

function TeamsPanel() {
  const teams = useStore((s) => s.teams)
  const templates = useStore((s) => s.templates)
  const createTeam = useStore((s) => s.createTeam)
  const renameTeam = useStore((s) => s.renameTeam)
  const deleteTeam = useStore((s) => s.deleteTeam)
  const setTeamRegressionBudget = useStore((s) => s.setTeamRegressionBudget)
  const [name, setName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')

  const templateCount = (teamId: string) => templates.filter((t) => t.teamId === teamId).length

  const handleCreate = () => {
    if (!name.trim()) return
    createTeam(name)
    setName('')
  }

  const startRename = (team: Team) => {
    setEditingId(team.id)
    setEditingName(team.name)
  }

  const saveRename = (teamId: string) => {
    renameTeam(teamId, editingName)
    setEditingId(null)
  }

  const handleDelete = (team: Team) => {
    const count = templateCount(team.id)
    const msg =
      count > 0
        ? `Delete team "${team.name}"? ${count} template${count === 1 ? '' : 's'} currently assigned to it will become unassigned (not deleted).`
        : `Delete team "${team.name}"?`
    if (confirm(msg)) deleteTeam(team.id)
  }

  return (
    <div className="card panel">
      <h3>Teams</h3>
      <p className="p-sub">
        Create a team here first — templates can be assigned to it later, from each template's own page, whenever
        you're ready. Set a regression window (in days) to have that team's dashboard tile flag "Overdue" once a cycle
        runs past it.
      </p>

      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <input
          className="ctrl"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Team name…"
          onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
        />
        <button className="btn small primary" onClick={handleCreate} disabled={!name.trim()}>
          + New team
        </button>
      </div>

      {teams.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 20 }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Templates</th>
                <th>Regression window</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {teams.map((t) => (
                <tr key={t.id}>
                  <td style={{ fontWeight: 700 }}>
                    <span className="cloud-dot" style={{ background: getGroupColor(t.name), display: 'inline-block', marginRight: 8 }} />
                    {editingId === t.id ? (
                      <input
                        className="ctrl"
                        style={{ fontSize: 12.5, width: 160 }}
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && saveRename(t.id)}
                        autoFocus
                      />
                    ) : (
                      <span onClick={() => startRename(t)} style={{ cursor: 'pointer' }} title="Click to rename">
                        {t.name}
                      </span>
                    )}
                  </td>
                  <td>{templateCount(t.id)}</td>
                  <td>
                    <input
                      className="ctrl"
                      type="number"
                      min={1}
                      style={{ width: 70, fontSize: 12.5 }}
                      placeholder="—"
                      value={t.regressionBudgetDays ?? ''}
                      onChange={(e) => setTeamRegressionBudget(t.id, e.target.value ? Number(e.target.value) : null)}
                    />{' '}
                    <span style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>days</span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      {editingId === t.id ? (
                        <>
                          <button className="btn small primary" onClick={() => saveRename(t.id)}>
                            Save
                          </button>
                          <button className="btn small" onClick={() => setEditingId(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button className="icon-btn" title={`Delete ${t.name}`} onClick={() => handleDelete(t)}>
                          ✕
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function GroupsPanel() {
  const groups = useStore((s) => s.groups)
  const createGroup = useStore((s) => s.createGroup)
  const renameGroup = useStore((s) => s.renameGroup)
  const deleteGroup = useStore((s) => s.deleteGroup)
  const [name, setName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')

  const handleCreate = () => {
    if (!name.trim()) return
    createGroup(name)
    setName('')
  }

  const startRename = (group: RegressionGroup) => {
    setEditingId(group.id)
    setEditingName(group.name)
  }

  const saveRename = (groupId: string) => {
    renameGroup(groupId, editingName)
    setEditingId(null)
  }

  const handleDelete = (group: RegressionGroup) => {
    const count = group.templateIds.length
    const msg =
      count > 0
        ? `Delete group "${group.name}"? ${count} template${count === 1 ? '' : 's'} will just no longer belong to a group (not deleted).`
        : `Delete group "${group.name}"?`
    if (confirm(msg)) deleteGroup(group.id)
  }

  return (
    <div className="card panel">
      <h3>Regression Groups</h3>
      <p className="p-sub">
        Create a group here first — templates can be added to it later, from each template's own page, whenever
        you're ready.
      </p>

      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <input
          className="ctrl"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Group name…"
          onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
        />
        <button className="btn small primary" onClick={handleCreate} disabled={!name.trim()}>
          + New group
        </button>
      </div>

      {groups.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 20 }}>
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Templates</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id}>
                  <td style={{ fontWeight: 700 }}>
                    <span className="cloud-dot" style={{ background: getGroupColor(g.name), display: 'inline-block', marginRight: 8 }} />
                    {editingId === g.id ? (
                      <input
                        className="ctrl"
                        style={{ fontSize: 12.5, width: 160 }}
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && saveRename(g.id)}
                        autoFocus
                      />
                    ) : (
                      <span onClick={() => startRename(g)} style={{ cursor: 'pointer' }} title="Click to rename">
                        {g.name}
                      </span>
                    )}
                  </td>
                  <td>{g.templateIds.length}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                      {editingId === g.id ? (
                        <>
                          <button className="btn small primary" onClick={() => saveRename(g.id)}>
                            Save
                          </button>
                          <button className="btn small" onClick={() => setEditingId(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button className="icon-btn" title={`Delete ${g.name}`} onClick={() => handleDelete(g)}>
                          ✕
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default function TeamsGroupsPage() {
  return (
    <div className="main">
      <div className="page-head">
        <div>
          <h1>Teams &amp; Groups</h1>
          <p>Manage who owns what — assign templates to a team from the template's own page, and set regression windows here.</p>
        </div>
      </div>

      <div className="overview-row" style={{ alignItems: 'start' }}>
        <TeamsPanel />
        <GroupsPanel />
      </div>
    </div>
  )
}
