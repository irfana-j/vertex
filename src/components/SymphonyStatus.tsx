import { useEffect, useState } from 'react'
import { getConnectionStatus } from '../lib/symphonyConnector'
import { useEnvStore } from '../lib/env'
import type { SymphonyConnectionStatus } from '../types'

export default function SymphonyStatus() {
  const activeEnv = useEnvStore((s) => s.activeEnv)
  const [status, setStatus] = useState<SymphonyConnectionStatus | null>(null)

  // Re-check on every env switch, not just on mount — V1 and V2 are
  // separate connections (see symphonyProxy.ts), so a stale status from
  // whichever env was active at mount would otherwise linger here.
  useEffect(() => {
    setStatus(null)
    getConnectionStatus().then(setStatus)
  }, [activeEnv])

  let label = 'Connecting…'
  if (status) {
    if (status.mode === 'mock') label = 'Connected (mock)'
    else label = status.connected ? 'Connected' : `Connection failed${status.error ? ` — ${status.error}` : ''}`
  }

  return (
    <div className="symphony-status">
      <span className={`symphony-dot${status?.connected ? ' on' : ''}`} />
      <div>
        <div className="symphony-status-title">Symphony {activeEnv === 'v2' ? 'V2' : 'V1'}</div>
        <div className="symphony-status-sub">{label}</div>
      </div>
    </div>
  )
}
