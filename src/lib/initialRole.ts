// The role a visitor starts with. The sign in of the app is simulated, so a new browser starts logged
// out and has to pick a role in the dev switcher. A deployment that sets VITE_DEFAULT_ROLE (the hosted
// test app sets hiring_manager) starts a browser that has no stored role in that role instead. A role
// the visitor chose, logged out included, is stored and wins on the next visit.

export type InitialRole = 'logged_out' | 'hiring_manager' | 'consultant' | 'admin'

const ROLES: readonly string[] = ['logged_out', 'hiring_manager', 'consultant', 'admin']

const isRole = (value: string | null | undefined): value is InitialRole => value != null && ROLES.includes(value)

export function initialRole(stored: string | null, defaultRole: string | undefined): InitialRole {
  if (isRole(stored)) return stored
  return isRole(defaultRole) ? defaultRole : 'logged_out'
}
