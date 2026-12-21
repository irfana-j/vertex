import type { Request, Response } from 'express'

// This server is now what talks to Symphony — real credentials (customer
// code, username, password) live only in this process's env vars and are
// never sent to the browser at all, unlike the earlier client-only build.
//
// Two tracked environments (V1/V2 — see db.ts's VertexEnv) means two
// completely separate Symphony connections. The client says which one it
// wants via the X-Vertex-Env header (never a query param — that would ride
// along into the forwarded upstream request below, which `forward()` only
// ever builds from req.url, not from any header).
type VertexEnv = 'v1' | 'v2'

function envFromRequest(req: Request): VertexEnv {
  return req.headers['x-vertex-env'] === 'v2' ? 'v2' : 'v1'
}

// Same reasoning as ADMIN_PASSWORD/USER_PASSWORD: base64, not plain text,
// not encryption — just not readable at a glance in an env file.
function decodeBase64(value: string | undefined): string {
  if (!value) return ''
  try {
    return Buffer.from(value, 'base64').toString('utf8')
  } catch {
    return value
  }
}

interface SymphonyEnvConfig {
  tokenUpstream: string
  dndUpstream: string
  customerCode: string
  username: string
  password: string
  // A long-lived "background user" JWT generated directly from Symphony's
  // own account screen — when present, this replaces the interactive
  // username/password login entirely (see proxySymphonyAuth below) rather
  // than being exchanged for anything. It's already the exact token shape
  // Symphony's API expects on every call, same as what the password-based
  // exchange would otherwise hand back.
  bearerToken: string
}

// V1 keeps the original unprefixed env var names so an existing
// single-environment deployment's .env keeps working untouched. The
// fallback hosts below used to be `api.qa.symphony4cloud.com` /
// `dnd.qa.symphony4cloud.com` — those never existed in DNS at all
// (NXDOMAIN). The real host is `qa.symphony4cloud.com` with no `api.`/`dnd.`
// prefix, confirmed by direct nslookup and by a Postman request reaching it
// (real HTTP response, not a connection failure) — it only resolves to
// private VPC addresses, so this still only connects from inside that VPC.
// V2 is new — there's no legacy host to fall back to, so it's
// SYMPHONY_V2_*-only and simply unconfigured (empty strings) until those are set.
const CONFIG: Record<VertexEnv, SymphonyEnvConfig> = {
  v1: {
    tokenUpstream: process.env.SYMPHONY_TOKEN_UPSTREAM || 'https://qa.symphony4cloud.com/symphony-core-external/api/auth',
    dndUpstream: process.env.SYMPHONY_DND_UPSTREAM || 'https://qa.symphony4cloud.com/symphony-dnd/api',
    customerCode: process.env.SYMPHONY_CUSTOMER_CODE || '',
    username: process.env.SYMPHONY_USERNAME || '',
    password: decodeBase64(process.env.SYMPHONY_PASSWORD),
    bearerToken: process.env.SYMPHONY_BEARER_TOKEN || '',
  },
  v2: {
    tokenUpstream: process.env.SYMPHONY_V2_TOKEN_UPSTREAM || '',
    dndUpstream: process.env.SYMPHONY_V2_DND_UPSTREAM || '',
    customerCode: process.env.SYMPHONY_V2_CUSTOMER_CODE || '',
    username: process.env.SYMPHONY_V2_USERNAME || '',
    password: decodeBase64(process.env.SYMPHONY_V2_PASSWORD),
    bearerToken: process.env.SYMPHONY_V2_BEARER_TOKEN || '',
  },
}

async function forward(targetBase: string, req: Request, res: Response, extraHeaders: Record<string, string> = {}, body?: unknown) {
  if (!targetBase) {
    res.status(400).json({ error: 'This environment has no Symphony connection configured on the server yet.' })
    return
  }
  try {
    const targetUrl = `${targetBase}${req.url}`
    const upstreamRes = await fetch(targetUrl, {
      method: req.method,
      headers: { Accept: 'application/json', ...extraHeaders },
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : JSON.stringify(body ?? req.body),
    })
    const text = await upstreamRes.text()
    res
      .status(upstreamRes.status)
      .type(upstreamRes.headers.get('content-type') || 'application/json')
      .send(text)
  } catch (err) {
    res.status(502).json({ error: 'Symphony upstream request failed', detail: String(err) })
  }
}

// The browser no longer sends any credentials here at all — whatever body
// it posts is ignored in favor of this process's own env vars, so there's
// nothing Symphony-specific left to bake into the client bundle at build
// time. Customer code/username/password live only here now.
export function proxySymphonyAuth(req: Request, res: Response) {
  const cfg = CONFIG[envFromRequest(req)]
  // A background-user token means there's nothing to exchange — hand it
  // straight back in the same { token } shape the client already expects
  // from a real exchange (see symphonyConnector.ts), and it goes on to be
  // used exactly like any other Symphony bearer token from here on.
  if (cfg.bearerToken) {
    res.status(200).json({ token: cfg.bearerToken })
    return
  }
  return forward(cfg.tokenUpstream, req, res, { 'Content-Type': 'application/json' }, {
    customerCode: cfg.customerCode,
    username: cfg.username,
    password: cfg.password,
  })
}

export function proxySymphonyDnd(req: Request, res: Response) {
  const cfg = CONFIG[envFromRequest(req)]
  const headers: Record<string, string> = {}
  if (req.headers.authorization) headers.Authorization = req.headers.authorization as string
  return forward(cfg.dndUpstream, req, res, headers)
}
