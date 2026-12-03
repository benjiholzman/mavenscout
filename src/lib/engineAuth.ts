// Login for the ranking engine API (Loop8). The engine accepts only a Cognito ID token, so the app signs
// in through the Cognito hosted login (authorization code flow with PKCE, no secret and no library) and
// adds the token to the calls of the engine clients in matching/remote.ts. The sign in inside the app
// (session.tsx) stays simulated: this is an access control, not the identity of the app.
//
// It is active only when VITE_COGNITO_DOMAIN and VITE_COGNITO_CLIENT_ID are set. Without them nothing
// here runs and the app behaves as before. The token is the ID token for the engine API and goes only to
// the origin of that API. A presigned S3 address, which the clients also fetch to read a result, must not
// get an Authorization header (S3 answers 400), and no other host should ever see the token. Nothing
// touches window, storage or the network at import
// time, so the module also loads in Node (the baseline harness). Nothing is logged, and the tokens
// are never part of an error.

export interface AuthConfig {
  /** Host name of the hosted login, without the scheme. */
  domain: string
  clientId: string
  /** Where the hosted login sends the browser back. It must be one of the callback addresses of the app client. */
  redirectUri: string
}

export interface TokenSet {
  idToken: string
  refreshToken?: string
  /** Milliseconds since the epoch. */
  expiresAt: number
}

export type CompleteResult = 'done' | 'none' | 'error'

type Fetch = typeof fetch
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** The origin of a request address, or null when it cannot be read. */
export function originOf(input: RequestInfo | URL): string | null {
  const address = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  try {
    return new URL(address).origin
  } catch {
    return null
  }
}

const TOKENS_KEY = 'ms_engine_tokens'
const PKCE_KEY = 'ms_engine_pkce'
/** A token with less than this left is refreshed before it is used. */
const SKEW_MS = 60_000

export type AuthEnv = Record<string, unknown> | undefined

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

export function readAuthConfig(env: AuthEnv, origin: string): AuthConfig | null {
  const domain = text(env?.VITE_COGNITO_DOMAIN).replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const clientId = text(env?.VITE_COGNITO_CLIENT_ID)
  if (!domain || !clientId) return null
  return { domain, clientId, redirectUri: `${origin.replace(/\/+$/, '')}/` }
}

const base64Url = (bytes: Uint8Array): string => {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function randomString(bytes: number, cryptoLike: Pick<Crypto, 'getRandomValues'>): string {
  return base64Url(cryptoLike.getRandomValues(new Uint8Array(bytes)))
}

/** S256 code challenge of a PKCE verifier (RFC 7636). */
export async function pkceChallenge(verifier: string, subtle: Pick<SubtleCrypto, 'digest'>): Promise<string> {
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(digest))
}

export function buildLoginUrl(cfg: AuthConfig, state: string, challenge: string): string {
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    scope: 'openid',
    redirect_uri: cfg.redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return `https://${cfg.domain}/oauth2/authorize?${q.toString()}`
}

export function buildLogoutUrl(cfg: AuthConfig): string {
  const q = new URLSearchParams({ client_id: cfg.clientId, logout_uri: cfg.redirectUri })
  return `https://${cfg.domain}/logout?${q.toString()}`
}

/** The `exp` claim of a JWT in milliseconds, or null when the token cannot be read. The signature is
 *  not checked here, API Gateway checks it. This only decides when to refresh. */
export function idTokenExpiry(idToken: string): number | null {
  const part = idToken.split('.')[1]
  if (!part) return null
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    const exp = (JSON.parse(json) as { exp?: unknown }).exp
    return typeof exp === 'number' ? exp * 1000 : null
  } catch {
    return null
  }
}

async function postToken(cfg: AuthConfig, form: Record<string, string>, doFetch: Fetch): Promise<Record<string, unknown> | null> {
  try {
    const res = await doFetch(`https://${cfg.domain}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.clientId, ...form }).toString(),
    })
    if (!res.ok) return null
    return (await res.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

function toTokenSet(body: Record<string, unknown> | null, keepRefresh: string | undefined, now: number): TokenSet | null {
  const idToken = body && typeof body.id_token === 'string' ? body.id_token : null
  if (!idToken) return null
  const refreshToken = typeof body?.refresh_token === 'string' ? body.refresh_token : keepRefresh
  const fromClaim = idTokenExpiry(idToken)
  const fromLifetime = typeof body?.expires_in === 'number' ? now + body.expires_in * 1000 : null
  return { idToken, refreshToken, expiresAt: fromClaim ?? fromLifetime ?? now }
}

export interface EngineAuthDeps {
  config: AuthConfig
  storage: Store
  crypto: Pick<Crypto, 'getRandomValues'> & { subtle: Pick<SubtleCrypto, 'digest'> }
  fetch: Fetch
  /** Sends the browser to the hosted login or logout page. */
  redirect: (url: string) => void
  /** Rewrites the address bar without reloading, to drop the code from it and return to the page asked for. */
  replaceUrl: (path: string) => void
  /** The page the user asked for, to come back to after the login. */
  currentPath: () => string
  /** The origin of the engine API, the only one that gets the token. */
  apiOrigin: string
  now?: () => number
}

export interface EngineAuth {
  /** A valid ID token, refreshed when it is about to expire, or null when there is no session. */
  getToken(): Promise<string | null>
  startLogin(): Promise<void>
  /** Handles the return from the hosted login (`?code=` and `?state=`). 'none' when the address has no code. */
  completeLoginFromUrl(href: string): Promise<CompleteResult>
  logout(): void
  /** fetch with the token added. A 401 refreshes once and retries, and if it is still 401 the login starts. */
  fetch: Fetch
}

export function createEngineAuth(deps: EngineAuthDeps): EngineAuth {
  const { config, storage, crypto: cryptoLike, redirect, replaceUrl } = deps
  const baseFetch = deps.fetch
  const now = deps.now ?? Date.now

  const read = <T>(key: string): T | null => {
    try {
      const raw = storage.getItem(key)
      return raw ? (JSON.parse(raw) as T) : null
    } catch {
      return null
    }
  }
  const write = (key: string, value: unknown) => {
    try {
      storage.setItem(key, JSON.stringify(value))
    } catch {
      // Without storage the login still works, it just asks again after a reload.
    }
  }
  const remove = (key: string) => {
    try {
      storage.removeItem(key)
    } catch {
      // Nothing to clean up.
    }
  }

  let memory: TokenSet | null = null
  const stored = (): TokenSet | null => memory ?? read<TokenSet>(TOKENS_KEY)
  const save = (tokens: TokenSet) => {
    memory = tokens
    write(TOKENS_KEY, tokens)
  }
  const clear = () => {
    memory = null
    remove(TOKENS_KEY)
  }

  let refreshing: Promise<TokenSet | null> | null = null
  const refresh = (refreshToken: string): Promise<TokenSet | null> => {
    refreshing ??= postToken(config, { grant_type: 'refresh_token', refresh_token: refreshToken }, baseFetch)
      .then((body) => toTokenSet(body, refreshToken, now()))
      .then((tokens) => {
        if (tokens) save(tokens)
        else clear()
        return tokens
      })
      .finally(() => {
        refreshing = null
      })
    return refreshing
  }

  const getToken = async (): Promise<string | null> => {
    const tokens = stored()
    if (!tokens) return null
    if (tokens.expiresAt - now() > SKEW_MS) return tokens.idToken
    if (!tokens.refreshToken) {
      clear()
      return null
    }
    return (await refresh(tokens.refreshToken))?.idToken ?? null
  }

  const startLogin = async (): Promise<void> => {
    const verifier = randomString(48, cryptoLike)
    const state = randomString(16, cryptoLike)
    write(PKCE_KEY, { verifier, state, returnTo: deps.currentPath() })
    redirect(buildLoginUrl(config, state, await pkceChallenge(verifier, cryptoLike.subtle)))
  }

  const inFlight = new Map<string, Promise<CompleteResult>>()
  const completeLoginFromUrl = (href: string): Promise<CompleteResult> => {
    // React runs an effect twice in development. A code can be used once, so the same address
    // shares one exchange.
    const running = inFlight.get(href)
    if (running) return running
    const run = (async (): Promise<CompleteResult> => {
      let params: URLSearchParams
      try {
        params = new URL(href).searchParams
      } catch {
        return 'none'
      }
      const code = params.get('code')
      const error = params.get('error')
      if (!code && !error) return 'none'
      const pending = read<{ verifier: string; state: string; returnTo?: string }>(PKCE_KEY)
      remove(PKCE_KEY)
      const back = pending?.returnTo && pending.returnTo.startsWith('/') ? pending.returnTo : '/'
      replaceUrl(back)
      if (error || !code || !pending || params.get('state') !== pending.state) return 'error'
      const body = await postToken(
        config,
        { grant_type: 'authorization_code', code, code_verifier: pending.verifier, redirect_uri: config.redirectUri },
        baseFetch,
      )
      const tokens = toTokenSet(body, undefined, now())
      if (!tokens) return 'error'
      save(tokens)
      return 'done'
    })()
    inFlight.set(href, run)
    return run
  }

  const logout = () => {
    clear()
    remove(PKCE_KEY)
    redirect(buildLogoutUrl(config))
  }

  const withToken = (init: RequestInit | undefined, token: string): RequestInit => {
    const headers = new Headers(init?.headers)
    headers.set('authorization', `Bearer ${token}`)
    return { ...init, headers }
  }

  const authedFetch: Fetch = async (input, init) => {
    // Another host, such as the presigned S3 address of a result, is fetched as it is: no token, and a 401
    // from it says nothing about the login.
    if (originOf(input) !== deps.apiOrigin) return baseFetch(input, init)
    const token = await getToken()
    if (!token) {
      await startLogin()
      return new Response(JSON.stringify({ error: 'login_required' }), { status: 401, headers: { 'content-type': 'application/json' } })
    }
    let res = await baseFetch(input, withToken(init, token))
    if (res.status !== 401) return res
    const tokens = stored()
    const renewed = tokens?.refreshToken ? await refresh(tokens.refreshToken) : null
    if (renewed) res = await baseFetch(input, withToken(init, renewed.idToken))
    if (res.status === 401) {
      clear()
      await startLogin()
    }
    return res
  }

  return { getToken, startLogin, completeLoginFromUrl, logout, fetch: authedFetch }
}

/** For scripts in Node (the baseline): one fixed token from the environment, no refresh and no redirect. It is
 *  added only to requests to the engine API, whose address is given. */
export function createStaticTokenFetch(token: string, baseFetch: Fetch, engineUrl: string): Fetch {
  const apiOrigin = originOf(engineUrl)
  return (input, init) => {
    if (apiOrigin === null || originOf(input) !== apiOrigin) return baseFetch(input, init)
    const headers = new Headers(init?.headers)
    headers.set('authorization', `Bearer ${token}`)
    return baseFetch(input, { ...init, headers })
  }
}

let singleton: EngineAuth | null | undefined

/** The login of the running browser app, or null when it is not configured or there is no browser. The caller
 *  passes import.meta.env, which does not exist in Node, so this file has no reference to it. */
export function getEngineAuth(env: AuthEnv): EngineAuth | null {
  if (singleton !== undefined) return singleton
  singleton = null
  if (typeof window === 'undefined' || typeof sessionStorage === 'undefined') return singleton
  const config = readAuthConfig(env, window.location.origin)
  // Without an engine address there is no API to sign in for, so the app runs as before.
  const apiOrigin = typeof env?.VITE_ENGINE_URL === 'string' ? originOf(env.VITE_ENGINE_URL) : null
  if (!config || !apiOrigin) return singleton
  singleton = createEngineAuth({
    config,
    storage: sessionStorage,
    crypto: window.crypto,
    fetch: window.fetch.bind(window),
    redirect: (url) => window.location.assign(url),
    replaceUrl: (path) => window.history.replaceState(null, '', path),
    currentPath: () => window.location.pathname + window.location.search + window.location.hash,
    apiOrigin,
  })
  return singleton
}

/** The fetch the engine clients use: the one that adds the token when the login is on, otherwise undefined
 *  so they keep the default fetch. */
export function getEngineFetch(env: AuthEnv): Fetch | undefined {
  return getEngineAuth(env)?.fetch
}
