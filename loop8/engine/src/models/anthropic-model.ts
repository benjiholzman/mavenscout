// Text model client over the Anthropic Messages API. It has the same contract as the Bedrock client
// (TextModel), so the Fit, components, summary and extraction calls do not know which one they use.
// The key is never logged and never part of an error. Nothing else is logged either, because the
// prompts carry job descriptions and candidate text.

import Anthropic from '@anthropic-ai/sdk'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { REQUEST_TIMEOUT_MS } from '../stage2/retry'
import { RequestTimeoutError, type TextModel } from './text-model'

/** The Claude models the engine can call, and the value of `thinking` that leaves reasoning off for
 *  each. The calls of the engine ask for a short JSON or a short paragraph, so reasoning only adds
 *  tokens and time. Haiku 5.5 accepts `disabled`. Sonnet 5.5 rejects it with a 400 and takes
 *  `between_tools` instead. A model that is not listed fails at once, because its parameters are not known. */
const CLAUDE_MODELS: Record<string, Anthropic.ThinkingConfigParam> = {
  'claude-haiku-5-5': { type: 'disabled' },
  'claude-sonnet-5-5': { type: 'between_tools' },
}

/** An id that starts with `claude-` is called through the Anthropic API. Bedrock ids of the same
 *  models start with `anthropic.` or with a region prefix such as `us.anthropic.`, so they do not clash. */
export const isAnthropicModelId = (modelId: string): boolean => modelId.startsWith('claude-')

/** The part of the Anthropic client this module uses. */
export interface AnthropicClientLike {
  messages: { create(body: unknown, options?: { signal?: AbortSignal }): Promise<any> }
}

export interface AnthropicModelOptions {
  /** Inject a client for tests, so no key is loaded. */
  client?: AnthropicClientLike
  /** Builds the client from the key. Replaced in tests, so no request leaves the machine. */
  createClient?: (apiKey: string) => AnthropicClientLike
  /** Environment to read ANTHROPIC_API_KEY and ANTHROPIC_SECRET_ID from. Defaults to process.env. */
  env?: Record<string, string | undefined>
  /** Reads one secret string by id. Defaults to Secrets Manager. */
  readSecret?: (secretId: string) => Promise<string>
  requestTimeoutMs?: number
}

/** A failure that the engine already knows how to treat. The name is what withRetry and the fit step
 *  look at, the message is a code and never carries the request, the reply or the key. */
function modelError(name: string, code: string, status?: number): Error {
  const err = new Error(code)
  err.name = name
  if (status !== undefined) (err as unknown as { $metadata: { httpStatusCode: number } }).$metadata = { httpStatusCode: status }
  return err
}

/** Gives an Anthropic error the name the retry and fail fast rules of the engine use for the same
 *  situation on Bedrock: throttling and service errors retry, a bad request, a missing model or a bad
 *  key do not. Anything that is not an API error passes through unchanged. */
export function mapAnthropicError(err: unknown): unknown {
  if (err instanceof Anthropic.APIConnectionError) return modelError('ServiceUnavailableException', 'anthropic_connection')
  const status = typeof err === 'object' && err !== null ? (err as { status?: unknown }).status : undefined
  if (typeof status !== 'number') return err
  const code = `anthropic_${status}`
  if (status === 429) return modelError('ThrottlingException', code, status)
  if (status >= 500) return modelError('ServiceUnavailableException', code, status)
  if (status === 408) return modelError('ModelTimeoutException', code, status)
  if (status === 409) return modelError('ModelErrorException', code, status)
  if (status === 401 || status === 403) return modelError('AccessDeniedException', code, status)
  if (status === 404) return modelError('ResourceNotFoundException', code, status)
  return modelError('ValidationException', code, status)
}

async function defaultReadSecret(secretId: string): Promise<string> {
  const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: secretId }))
  if (typeof out.SecretString !== 'string') throw new Error('secret_has_no_string')
  return out.SecretString
}

/** The key comes from ANTHROPIC_API_KEY when it is set (a local run), and otherwise from the secret named by
 *  ANTHROPIC_SECRET_ID, a JSON object with the key ANTHROPIC_API_KEY (the Lambdas). Without either the
 *  call fails as a configuration error and nothing is sent. */
async function loadApiKey(env: Record<string, string | undefined>, readSecret: (id: string) => Promise<string>): Promise<string> {
  if (env.ANTHROPIC_API_KEY) return env.ANTHROPIC_API_KEY
  if (!env.ANTHROPIC_SECRET_ID) throw modelError('AccessDeniedException', 'anthropic_key_missing')
  let key: unknown
  try {
    key = (JSON.parse(await readSecret(env.ANTHROPIC_SECRET_ID)) as { ANTHROPIC_API_KEY?: unknown }).ANTHROPIC_API_KEY
  } catch {
    throw modelError('AccessDeniedException', 'anthropic_key_unreadable')
  }
  if (typeof key !== 'string' || key === '') throw modelError('AccessDeniedException', 'anthropic_key_missing')
  return key
}

export function createAnthropicTextModel(opts: AnthropicModelOptions = {}): TextModel {
  const env = opts.env ?? process.env
  const readSecret = opts.readSecret ?? defaultReadSecret
  const timeoutMs = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
  const createClient = opts.createClient ?? ((apiKey: string) => new Anthropic({ apiKey, maxRetries: 0 }) as AnthropicClientLike)

  // The client is built on the first call, so a deployment that never uses a Claude model needs no key.
  // A failed load is not kept, so the next call tries again. maxRetries is 0 because withRetry is the
  // only retry policy, as with the Bedrock client.
  let clientPromise: Promise<AnthropicClientLike> | null = null
  const getClient = (): Promise<AnthropicClientLike> => {
    clientPromise ??= (opts.client
      ? Promise.resolve(opts.client)
      : loadApiKey(env, readSecret).then(createClient)
    ).catch((err) => {
      clientPromise = null
      throw err
    })
    return clientPromise
  }

  return async (req) => {
    const thinking = CLAUDE_MODELS[req.modelId]
    if (!thinking) throw modelError('ValidationException', 'anthropic_model_unsupported')
    const client = await getClient()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res: any
    try {
      // No temperature: Haiku 5.5 and Sonnet 5.5 reject any value other than their default, so unlike
      // the Bedrock client these calls are not pinned to 0.
      res = await client.messages.create(
        {
          model: req.modelId,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: [{ role: 'user', content: req.user }],
          thinking,
        },
        { signal: controller.signal },
      )
    } catch (err) {
      // An abort from our own timer is a timeout. Any other error is mapped, or passes through unchanged.
      if (controller.signal.aborted) throw new RequestTimeoutError()
      throw mapAnthropicError(err)
    } finally {
      clearTimeout(timer)
    }
    const blocks: unknown[] = Array.isArray(res?.content) ? res.content : []
    const text = blocks
      .map((b) => ((b as { type?: unknown })?.type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
      .join('')
    return {
      text,
      inputTokens: res?.usage?.input_tokens ?? 0,
      outputTokens: res?.usage?.output_tokens ?? 0,
      stopReason: typeof res?.stop_reason === 'string' ? res.stop_reason : undefined,
    }
  }
}
