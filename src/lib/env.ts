import { create } from 'zustand'

// Which Symphony environment this browser is currently viewing — "V1" and
// "V2" are two completely separate deployments/connections on the server
// side (see server/src/symphonyProxy.ts and db.ts's VertexEnv), so
// switching this is a full workspace swap: different templates, cycles,
// groups, teams, and Symphony connection, not just a filter.
export type VertexEnv = 'v1' | 'v2'

export const ENVIRONMENTS: { id: VertexEnv; label: string }[] = [
  { id: 'v1', label: 'QA-V1' },
  { id: 'v2', label: 'QA-V2' },
]

const STORAGE_KEY = 'vertex.activeEnv'

function readStoredEnv(): VertexEnv {
  if (typeof window === 'undefined') return 'v1'
  return window.localStorage.getItem(STORAGE_KEY) === 'v2' ? 'v2' : 'v1'
}

interface EnvState {
  activeEnv: VertexEnv
  setActiveEnv: (env: VertexEnv) => void
}

// Remembered per browser (localStorage), not round-tripped to the backend
// — switching is instant, and every request that needs to know which
// environment to use just reads this at call time (see envHeader below).
export const useEnvStore = create<EnvState>((set) => ({
  activeEnv: readStoredEnv(),
  setActiveEnv: (env) => {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, env)
    set({ activeEnv: env })
  },
}))

export function getActiveEnv(): VertexEnv {
  return useEnvStore.getState().activeEnv
}

// Every request that needs to know which environment's data/connection to
// use carries this header — never a query param, since a query param would
// ride along into the Symphony proxy's forwarded upstream request (see
// server/src/symphonyProxy.ts's forward(), which builds the upstream URL
// straight from req.url).
export function envHeader(): Record<string, string> {
  return { 'X-Vertex-Env': getActiveEnv() }
}
