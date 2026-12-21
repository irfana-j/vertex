// The session cookie (server/src/auth.ts) has no maxAge by design — it's a
// browser-session cookie, shared by every tab, so opening a brand new tab
// would otherwise silently resume whatever was last logged in. This flag is
// sessionStorage-scoped instead (per-tab), so only a tab that actually went
// through login/SSO in this session shows the authenticated app; a fresh
// tab shows the login screen even though the cookie is still valid. A
// duplicated tab keeps working, since browsers copy sessionStorage when a
// tab is duplicated, but not when a new one is opened.
const TAB_AUTH_FLAG = 'vertex.authed_tab'

export function markTabAuthenticated(): void {
  sessionStorage.setItem(TAB_AUTH_FLAG, '1')
}

export function isTabAuthenticated(): boolean {
  return sessionStorage.getItem(TAB_AUTH_FLAG) === '1'
}

export function clearTabAuthenticated(): void {
  sessionStorage.removeItem(TAB_AUTH_FLAG)
}
