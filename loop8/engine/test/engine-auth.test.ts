import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import {
  buildLoginUrl,
  buildLogoutUrl,
  createEngineAuth,
  createStaticTokenFetch,
  idTokenExpiry,
  pkceChallenge,
  randomString,
  readAuthConfig,
  type AuthConfig,
} from '../../../src/lib/engineAuth'
import { createRemoteExtract, createRemoteRankPool } from '../../../src/lib/matching/remote'
import type { Profile } from '../../../src/types/db'

const cfg: AuthConfig = { domain: 'login.example.com', clientId: 'client-1', redirectUri: 'https://app.example.com/' }
const NOW = 1_800_000_000_000
const jwt = (expSeconds: number) => `h.${Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url')}.s`
const validJwt = () => jwt(NOW / 1000 + 3600)

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

function setup(handler: (call: Call, n: number) => Response = () => new Response('{}', { status: 200 }), path = '/openings?tab=1') {
  const data = new Map<string, string>()
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
  const calls: Call[] = []
  const redirects: string[] = []
  const replaced: string[] = []
  let now = NOW
  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v))
    const call: Call = { url: String(input), method: init?.method ?? 'GET', headers, body: String(init?.body ?? '') }
    calls.push(call)
    return handler(call, calls.length)
  }) as typeof fetch
  const auth = createEngineAuth({
    config: cfg,
    storage,
    crypto: webcrypto as unknown as Parameters<typeof createEngineAuth>[0]['crypto'],
    fetch: fetchFake,
    redirect: (u) => void redirects.push(u),
    replaceUrl: (p) => void replaced.push(p),
    currentPath: () => path,
    apiOrigin: 'https://api.example.com',
    now: () => now,
  })
  return { auth, data, calls, redirects, replaced, setNow: (n: number) => (now = n) }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const form = (body: string) => Object.fromEntries(new URLSearchParams(body))

/** Starts a login and returns the callback address the hosted login would send the browser to. */
async function login(t: ReturnType<typeof setup>, code = 'abc') {
  await t.auth.startLogin()
  const state = new URL(t.redirects.at(-1) as string).searchParams.get('state')
  return `https://app.example.com/?code=${code}&state=${state}`
}

test('the config needs both values and returns the root of the origin as the return address', () => {
  assert.equal(readAuthConfig({}, 'https://app.example.com'), null)
  assert.equal(readAuthConfig({ VITE_COGNITO_DOMAIN: 'x.com' }, 'https://app.example.com'), null)
  assert.equal(readAuthConfig(undefined, 'https://app.example.com'), null)
  assert.equal(readAuthConfig({ VITE_COGNITO_DOMAIN: 'x.com', VITE_COGNITO_CLIENT_ID: '  ' }, 'https://app.example.com'), null)
  assert.deepEqual(readAuthConfig({ VITE_COGNITO_DOMAIN: ' https://x.com/ ', VITE_COGNITO_CLIENT_ID: 'c1' }, 'http://localhost:5173/'), {
    domain: 'x.com',
    clientId: 'c1',
    redirectUri: 'http://localhost:5173/',
  })
})

test('the PKCE challenge matches the RFC 7636 example', async () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
  assert.equal(await pkceChallenge(verifier, webcrypto.subtle), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
})

test('random strings are URL safe and differ', () => {
  const a = randomString(48, webcrypto as unknown as Parameters<typeof randomString>[1])
  const b = randomString(48, webcrypto as unknown as Parameters<typeof randomString>[1])
  assert.match(a, /^[A-Za-z0-9_-]{64}$/)
  assert.notEqual(a, b)
})

test('the login address uses the code flow with S256, the openid scope and the exact return address', () => {
  const u = new URL(buildLoginUrl(cfg, 'st', 'ch'))
  assert.equal(u.origin + u.pathname, 'https://login.example.com/oauth2/authorize')
  assert.equal(u.searchParams.get('response_type'), 'code')
  assert.equal(u.searchParams.get('client_id'), 'client-1')
  assert.equal(u.searchParams.get('scope'), 'openid')
  assert.equal(u.searchParams.get('redirect_uri'), 'https://app.example.com/')
  assert.equal(u.searchParams.get('state'), 'st')
  assert.equal(u.searchParams.get('code_challenge'), 'ch')
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256')
  const out = new URL(buildLogoutUrl(cfg))
  assert.equal(out.origin + out.pathname, 'https://login.example.com/logout')
  assert.equal(out.searchParams.get('logout_uri'), 'https://app.example.com/')
})

test('the expiry comes from the exp claim and a token that cannot be read has none', () => {
  assert.equal(idTokenExpiry(jwt(1234)), 1_234_000)
  assert.equal(idTokenExpiry('nonsense'), null)
  assert.equal(idTokenExpiry('a.b.c'), null)
  assert.equal(idTokenExpiry(`h.${Buffer.from('{"x":1}').toString('base64url')}.s`), null)
})

test('startLogin keeps the verifier and state and sends the browser to the hosted login with the matching challenge', async () => {
  const t = setup()
  await t.auth.startLogin()
  assert.equal(t.redirects.length, 1)
  const u = new URL(t.redirects[0])
  const saved = JSON.parse(t.data.get('ms_engine_pkce') as string) as { verifier: string; state: string; returnTo: string }
  assert.equal(u.searchParams.get('state'), saved.state)
  assert.equal(u.searchParams.get('code_challenge'), await pkceChallenge(saved.verifier, webcrypto.subtle))
  assert.equal(saved.returnTo, '/openings?tab=1')
  assert.equal(t.calls.length, 0)
})

test('a good return exchanges the code once, stores the tokens and goes back to the page that was asked for', async () => {
  const id = validJwt()
  const t = setup(() => json({ id_token: id, refresh_token: 'r1', expires_in: 3600 }))
  const href = await login(t)
  assert.equal(await t.auth.completeLoginFromUrl(href), 'done')
  assert.equal(t.calls.length, 1)
  assert.equal(t.calls[0].url, 'https://login.example.com/oauth2/token')
  assert.equal(t.calls[0].method, 'POST')
  assert.equal(t.calls[0].headers['content-type'], 'application/x-www-form-urlencoded')
  const sent = form(t.calls[0].body)
  const saved = JSON.parse(t.data.get('ms_engine_tokens') as string)
  assert.equal(sent.grant_type, 'authorization_code')
  assert.equal(sent.code, 'abc')
  assert.equal(sent.client_id, 'client-1')
  assert.equal(sent.redirect_uri, 'https://app.example.com/')
  assert.ok(sent.code_verifier.length >= 43)
  assert.deepEqual(t.replaced, ['/openings?tab=1'])
  assert.equal(t.data.has('ms_engine_pkce'), false)
  assert.equal(saved.idToken, id)
  assert.equal(await t.auth.getToken(), id)
})

test('a return with another state is refused and sends nothing', async () => {
  const t = setup()
  await t.auth.startLogin()
  assert.equal(await t.auth.completeLoginFromUrl('https://app.example.com/?code=abc&state=forged'), 'error')
  assert.equal(t.calls.length, 0)
  assert.equal(await t.auth.getToken(), null)
})

test('a return with no saved login, or with an error from the hosted login, is refused', async () => {
  const t = setup()
  assert.equal(await t.auth.completeLoginFromUrl('https://app.example.com/?code=abc&state=x'), 'error')
  const u = setup()
  await u.auth.startLogin()
  assert.equal(await u.auth.completeLoginFromUrl('https://app.example.com/?error=access_denied'), 'error')
  assert.equal(t.calls.length + u.calls.length, 0)
})

test('an address with no code is not a return from the login and is left alone', async () => {
  const t = setup()
  assert.equal(await t.auth.completeLoginFromUrl('https://app.example.com/openings'), 'none')
  assert.equal(await t.auth.completeLoginFromUrl('not a url'), 'none')
  assert.deepEqual(t.replaced, [])
})

test('a token endpoint that refuses the code gives an error and no session', async () => {
  const t = setup(() => json({ error: 'invalid_grant' }, 400))
  assert.equal(await t.auth.completeLoginFromUrl(await login(t)), 'error')
  assert.equal(await t.auth.getToken(), null)
})

test('the same return address is exchanged once, even when the page asks twice', async () => {
  const t = setup(() => json({ id_token: validJwt(), refresh_token: 'r1' }))
  const href = await login(t)
  const [a, b] = await Promise.all([t.auth.completeLoginFromUrl(href), t.auth.completeLoginFromUrl(href)])
  assert.deepEqual([a, b], ['done', 'done'])
  assert.equal(t.calls.length, 1)
})

test('a valid token is returned without a call, and one about to expire is refreshed and keeps the refresh token', async () => {
  const fresh = validJwt()
  const t = setup(() => json({ id_token: fresh, expires_in: 3600 }))
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'old', refreshToken: 'r1', expiresAt: NOW + 30_000 }))
  assert.equal(await t.auth.getToken(), fresh)
  assert.equal(t.calls.length, 1)
  const sent = form(t.calls[0].body)
  assert.equal(sent.grant_type, 'refresh_token')
  assert.equal(sent.refresh_token, 'r1')
  assert.equal(JSON.parse(t.data.get('ms_engine_tokens') as string).refreshToken, 'r1')
  assert.equal(await t.auth.getToken(), fresh)
  assert.equal(t.calls.length, 1)
})

test('a refresh that fails, or an expired token with no refresh token, ends the session', async () => {
  const t = setup(() => json({ error: 'invalid_grant' }, 400))
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'old', refreshToken: 'r1', expiresAt: NOW - 1 }))
  assert.equal(await t.auth.getToken(), null)
  assert.equal(t.data.has('ms_engine_tokens'), false)
  const u = setup()
  u.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'old', expiresAt: NOW - 1 }))
  assert.equal(await u.auth.getToken(), null)
  assert.equal(u.calls.length, 0)
})

test('two calls that need a refresh at the same time share one refresh', async () => {
  const t = setup(() => json({ id_token: validJwt() }))
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'old', refreshToken: 'r1', expiresAt: NOW }))
  await Promise.all([t.auth.getToken(), t.auth.getToken()])
  assert.equal(t.calls.length, 1)
})

test('the engine fetch adds the bearer token and keeps the method, headers and body of the call', async () => {
  const id = validJwt()
  const t = setup((call) => (call.url.startsWith('https://api') ? json({ ok: true }) : json({ id_token: id })))
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: id, refreshToken: 'r1', expiresAt: NOW + 3_600_000 }))
  const res = await t.auth.fetch('https://api.example.com/jobs', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'k' }, body: '{"a":1}' })
  assert.equal(res.status, 200)
  assert.equal(t.calls.length, 1)
  assert.equal(t.calls[0].method, 'POST')
  assert.equal(t.calls[0].body, '{"a":1}')
  assert.equal(t.calls[0].headers.authorization, `Bearer ${id}`)
  assert.equal(t.calls[0].headers['content-type'], 'application/json')
  assert.equal(t.calls[0].headers['idempotency-key'], 'k')
})

test('a 401 refreshes once and the call is retried with the new token', async () => {
  const fresh = validJwt()
  const t = setup((call, n) => {
    if (call.url.includes('/oauth2/token')) return json({ id_token: fresh })
    return n === 1 ? json({ message: 'Unauthorized' }, 401) : json({ ok: true })
  })
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'stale', refreshToken: 'r1', expiresAt: NOW + 3_600_000 }))
  const res = await t.auth.fetch('https://api.example.com/jobs')
  assert.equal(res.status, 200)
  assert.deepEqual(t.calls.map((c) => c.headers.authorization ?? 'none'), ['Bearer stale', 'none', `Bearer ${fresh}`])
  assert.equal(t.redirects.length, 0)
})

test('a 401 that a refresh does not fix clears the session and starts the login', async () => {
  const t = setup((call) => (call.url.includes('/oauth2/token') ? json({ id_token: validJwt() }) : json({ message: 'Unauthorized' }, 401)))
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'stale', refreshToken: 'r1', expiresAt: NOW + 3_600_000 }))
  const res = await t.auth.fetch('https://api.example.com/jobs')
  assert.equal(res.status, 401)
  assert.equal(t.redirects.length, 1)
  assert.match(t.redirects[0], /^https:\/\/login\.example\.com\/oauth2\/authorize\?/)
  assert.equal(t.data.has('ms_engine_tokens'), false)
})

test('with no session the engine fetch starts the login and never calls the API', async () => {
  const t = setup()
  const res = await t.auth.fetch('https://api.example.com/jobs', { method: 'POST' })
  assert.equal(res.status, 401)
  assert.equal(((await res.json()) as { error: string }).error, 'login_required')
  assert.equal(t.calls.length, 0)
  assert.equal(t.redirects.length, 1)
})

test('logout forgets the tokens and goes to the hosted logout page', async () => {
  const t = setup()
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'x', expiresAt: NOW + 3_600_000 }))
  t.auth.logout()
  assert.equal(t.data.has('ms_engine_tokens'), false)
  assert.match(t.redirects[0], /^https:\/\/login\.example\.com\/logout\?/)
})

test('the static token fetch for scripts adds the token and never redirects', async () => {
  const seen: Array<Record<string, string>> = []
  const base = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    const h: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => (h[k] = v))
    seen.push(h)
    return new Response('{}', { status: 401 })
  }) as typeof fetch
  const res = await createStaticTokenFetch('tok', base, 'https://api.example.com/')('https://api.example.com/extract', { headers: { 'content-type': 'application/json' } })
  assert.equal(res.status, 401)
  assert.equal(seen[0].authorization, 'Bearer tok')
  assert.equal(seen[0]['content-type'], 'application/json')
})

test('the extraction client sends the token it is given on its POST /extract call', async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const base = (async (u: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(u), auth: new Headers(init?.headers).get('authorization') })
    return new Response(JSON.stringify({ extracted: { tags: [] }, degraded: false, model: 'm' }), { status: 200 })
  }) as typeof fetch
  const extract = createRemoteExtract({ baseUrl: 'https://api.example.com', fetch: createStaticTokenFetch('tok', base, 'https://api.example.com') })
  await extract('a job description', {} as never)
  assert.deepEqual(seen, [{ url: 'https://api.example.com/extract', auth: 'Bearer tok' }])
})

test('another host is fetched as it is: no token, no refresh, and a 401 from it does not touch the session', async () => {
  const t = setup(() => json({ message: 'Unauthorized' }, 401))
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'tok', refreshToken: 'r1', expiresAt: NOW + 3_600_000 }))
  const res = await t.auth.fetch('https://bucket.s3.amazonaws.com/results/j1.json?X-Amz-Signature=abc')
  assert.equal(res.status, 401)
  assert.equal(t.calls.length, 1)
  assert.equal(t.calls[0].headers.authorization, undefined)
  assert.equal(t.redirects.length, 0)
  assert.equal(t.data.has('ms_engine_tokens'), true)
})

test('a request to another host with no session does not start the login or call the token endpoint', async () => {
  const t = setup()
  const res = await t.auth.fetch(new URL('https://bucket.s3.amazonaws.com/results/j1.json'))
  assert.equal(res.status, 200)
  assert.equal(t.redirects.length, 0)
  assert.deepEqual(t.calls.map((c) => c.url), ['https://bucket.s3.amazonaws.com/results/j1.json'])
})

test('a host that only looks like the engine API does not get the token', async () => {
  const t = setup()
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: 'tok', expiresAt: NOW + 3_600_000 }))
  for (const url of ['https://api.example.com.evil.test/jobs', 'http://api.example.com/jobs', 'https://api.example.com:8443/jobs', 'not a url']) {
    await t.auth.fetch(url)
  }
  assert.equal(t.calls.length, 4)
  assert.equal(t.calls.every((c) => c.headers.authorization === undefined), true)
})

test('the token fetch for scripts sends the token only to the engine API', async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const base = (async (u: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(u), auth: new Headers(init?.headers).get('authorization') })
    return new Response('{}')
  }) as typeof fetch
  const f = createStaticTokenFetch('tok', base, 'https://api.example.com')
  await f('https://api.example.com/jobs')
  await f('https://bucket.s3.amazonaws.com/r?X-Amz-Signature=a')
  await createStaticTokenFetch('tok', base, 'not a url')('https://api.example.com/jobs')
  assert.deepEqual(seen.map((c) => c.auth), ['Bearer tok', null, null])
})

test('a whole ranking sends the token to the engine API and not to the download of the result from S3', async () => {
  const resultUrl = 'https://bucket.s3.amazonaws.com/results/j1.json?X-Amz-Signature=abc'
  const t = setup((call) => {
    if (call.method === 'POST') return json({ jobId: 'j1', state: 'QUEUED' }, 202)
    if (call.url === 'https://api.example.com/jobs/j1') return json({ jobId: 'j1', state: 'DONE', resultUrl })
    // S3 refuses a presigned address that also carries an Authorization header.
    if (call.headers.authorization) return json({ Code: 'InvalidArgument' }, 400)
    return json({ results: [{ profile_id: 'p1', rank: 1 }] })
  })
  t.data.set('ms_engine_tokens', JSON.stringify({ idToken: validJwt(), refreshToken: 'r1', expiresAt: NOW + 3_600_000 }))
  const rank = createRemoteRankPool({
    baseUrl: 'https://api.example.com',
    fetch: t.auth.fetch,
    storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    sleep: async () => undefined,
    now: () => 0,
    newId: () => 'req-1',
  })
  const out = await rank('jd1', [], [{ id: 'p1' }] as unknown as Profile[])
  assert.deepEqual(out, [{ profile_id: 'p1', rank: 1 }])
  const toApi = t.calls.filter((c) => c.url.startsWith('https://api.example.com'))
  const toS3 = t.calls.filter((c) => c.url.startsWith('https://bucket.s3.amazonaws.com'))
  assert.ok(toApi.length >= 2)
  assert.equal(toApi.every((c) => typeof c.headers.authorization === 'string' && c.headers.authorization.startsWith('Bearer ')), true)
  assert.equal(toS3.length, 1)
  assert.equal(toS3[0].headers.authorization, undefined)
})
