import { useEffect, useState, type ReactNode } from 'react'
import { getEngineAuth } from '../lib/engineAuth'

// Shows nothing of the app until there is a login for the engine. Active only when the Cognito values
// are set (see lib/engineAuth.ts): without them it renders its children at once, as the app did before.
// It sits above the router, because the hosted login returns to the root address with a code in it.

type State = 'checking' | 'ready' | 'failed'

export function EngineLoginGate({ children }: { children: ReactNode }) {
  const auth = getEngineAuth(import.meta.env)
  const [state, setState] = useState<State>(auth ? 'checking' : 'ready')

  useEffect(() => {
    if (!auth) return
    let cancelled = false
    void (async () => {
      const result = await auth.completeLoginFromUrl(window.location.href)
      if (cancelled) return
      if (result === 'error') return setState('failed')
      if (await auth.getToken()) return setState('ready')
      // No session: the browser leaves for the hosted login and comes back to this page with a code.
      await auth.startLogin()
    })()
    return () => {
      cancelled = true
    }
  }, [auth])

  if (state === 'ready') return <>{children}</>

  return (
    <div className="flex min-h-screen items-center justify-center p-6 text-center text-sm text-neutral-600">
      {state === 'failed' ? (
        <div className="space-y-3">
          <p>The sign in did not finish.</p>
          <button type="button" className="rounded border border-neutral-300 px-3 py-1.5" onClick={() => void auth?.startLogin()}>
            Try again
          </button>
        </div>
      ) : (
        <p>Signing in…</p>
      )}
    </div>
  )
}
