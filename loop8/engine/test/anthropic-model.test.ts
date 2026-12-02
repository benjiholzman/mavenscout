import test from 'node:test'
import assert from 'node:assert/strict'
import Anthropic from '@anthropic-ai/sdk'
import { createAnthropicTextModel, isAnthropicModelId, mapAnthropicError } from '../src/models/anthropic-model'
import { RequestTimeoutError } from '../src/models/text-model'
import { isRetryable, isThrottling, withRetry } from '../src/stage2/retry'

// The names run-stage2 treats as "a retry cannot fix this" (CONFIG_ERRORS there).
const CONFIG_NAMES = new Set(['AccessDenied', 'AccessDeniedException', 'ValidationException', 'ResourceNotFoundException'])

const reply = (over: Record<string, unknown> = {}) => ({
  content: [{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }],
  usage: { input_tokens: 12, output_tokens: 3 },
  stop_reason: 'end_turn',
  ...over,
})

function fakeClient(impl: (body: any, options?: { signal?: AbortSignal }) => Promise<any>) {
  const sent: any[] = []
  const client = { messages: { create: async (body: any, options?: { signal?: AbortSignal }) => { sent.push(body); return impl(body, options) } } }
  return { client, sent }
}

test('a Claude id is told apart from a Bedrock id', () => {
  assert.equal(isAnthropicModelId('claude-haiku-5-5'), true)
  assert.equal(isAnthropicModelId('claude-sonnet-5-5'), true)
  assert.equal(isAnthropicModelId('us.amazon.nova-lite-v1:0'), false)
  assert.equal(isAnthropicModelId('us.anthropic.claude-haiku-5-5'), false)
  assert.equal(isAnthropicModelId('anthropic.claude-haiku-5-5'), false)
})

test('the request has the model, system, one user message and the token limit, and maps the reply', async () => {
  const { client, sent } = fakeClient(async () => reply())
  const model = createAnthropicTextModel({ client })
  const res = await model({ modelId: 'claude-haiku-5-5', system: 'SYS', user: 'USR', maxTokens: 200 })
  assert.deepEqual(res, { text: 'hello world', inputTokens: 12, outputTokens: 3, stopReason: 'end_turn' })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].model, 'claude-haiku-5-5')
  assert.equal(sent[0].system, 'SYS')
  assert.deepEqual(sent[0].messages, [{ role: 'user', content: 'USR' }])
  assert.equal(sent[0].max_tokens, 200)
})

test('no sampling parameter is sent, because Haiku 5.5 and Sonnet 5.5 reject non default values', async () => {
  const { client, sent } = fakeClient(async () => reply())
  const model = createAnthropicTextModel({ client })
  await model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 })
  for (const key of ['temperature', 'top_p', 'top_k']) assert.equal(key in sent[0], false)
})

test('thinking is left off the way each model accepts it', async () => {
  const { client, sent } = fakeClient(async () => reply())
  const model = createAnthropicTextModel({ client })
  await model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 })
  await model({ modelId: 'claude-sonnet-5-5', system: 's', user: 'u', maxTokens: 10 })
  assert.deepEqual(sent[0].thinking, { type: 'disabled' })
  assert.deepEqual(sent[1].thinking, { type: 'between_tools' })
})

test('a Claude model that is not listed fails at once as a configuration error and sends nothing', async () => {
  const { client, sent } = fakeClient(async () => reply())
  const model = createAnthropicTextModel({ client })
  await assert.rejects(
    () => model({ modelId: 'claude-opus-5-5', system: 's', user: 'u', maxTokens: 10 }),
    (err: any) => CONFIG_NAMES.has(err.name) && err.message === 'anthropic_model_unsupported' && !isRetryable(err),
  )
  assert.equal(sent.length, 0)
})

test('only text blocks count, and a missing usage or stop reason is tolerated', async () => {
  const { client } = fakeClient(async () => ({ content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'ok' }] }))
  const res = await createAnthropicTextModel({ client })({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 })
  assert.deepEqual(res, { text: 'ok', inputTokens: 0, outputTokens: 0, stopReason: undefined })
  const { client: empty } = fakeClient(async () => ({}))
  const res2 = await createAnthropicTextModel({ client: empty })({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 })
  assert.equal(res2.text, '')
})

test('a cut off or refused reply keeps its stop reason, so the callers can treat it as unusable', async () => {
  const { client } = fakeClient(async () => reply({ stop_reason: 'max_tokens' }))
  const res = await createAnthropicTextModel({ client })({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 })
  assert.equal(res.stopReason, 'max_tokens')
})

test('429 and server errors are retryable, and a retry then succeeds', async () => {
  for (const status of [429, 500, 503, 529]) {
    assert.equal(isThrottling(mapAnthropicError({ status })), true, `status ${status}`)
  }
  let calls = 0
  const { client } = fakeClient(async () => { if (++calls < 3) throw { status: 529 }; return reply() })
  const model = createAnthropicTextModel({ client })
  const res = await withRetry(() => model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 }), { sleep: async () => {} })
  assert.equal(res.text, 'hello world')
  assert.equal(calls, 3)
})

test('408 and 409 are retryable', () => {
  assert.equal(isRetryable(mapAnthropicError({ status: 408 })), true)
  assert.equal(isRetryable(mapAnthropicError({ status: 409 })), true)
})

test('a bad key, a missing model or a bad request are configuration errors and are not retried', async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    const err = mapAnthropicError({ status }) as any
    assert.equal(CONFIG_NAMES.has(err.name), true, `status ${status}`)
    assert.equal(isRetryable(err), false, `status ${status}`)
  }
  let calls = 0
  const { client } = fakeClient(async () => { calls++; throw { status: 401 } })
  const model = createAnthropicTextModel({ client })
  await assert.rejects(() => withRetry(() => model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 }), { sleep: async () => {} }))
  assert.equal(calls, 1)
})

test('a connection error is a retryable service error', () => {
  const err = mapAnthropicError(Object.create(Anthropic.APIConnectionError.prototype)) as any
  assert.equal(err.name, 'ServiceUnavailableException')
  assert.equal(isRetryable(err), true)
})

test('an error that is not an API error passes through unchanged', () => {
  const boom = new Error('boom')
  assert.equal(mapAnthropicError(boom), boom)
})

test('a mapped error carries a code and never the request, the reply text or the key', async () => {
  const secret = 'sk-ant-SECRET-KEY-VALUE'
  const { client } = fakeClient(async () => { throw { status: 400, message: `bad request for prompt PROMPT-TEXT key ${secret}`, error: { message: 'REPLY-TEXT' } } })
  const model = createAnthropicTextModel({ client })
  await assert.rejects(
    () => model({ modelId: 'claude-haiku-5-5', system: 's', user: 'PROMPT-TEXT', maxTokens: 10 }),
    (err: any) => err.message === 'anthropic_400' && !JSON.stringify({ name: err.name, message: err.message, stack: err.stack }).includes(secret),
  )
})

test('a call that does not finish within the request timeout is a RequestTimeout, which is retryable', async () => {
  const { client } = fakeClient((_body, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
  }))
  const model = createAnthropicTextModel({ client, requestTimeoutMs: 20 })
  await assert.rejects(
    () => model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 }),
    (err: unknown) => err instanceof RequestTimeoutError && isRetryable(err),
  )
})

test('the key comes from ANTHROPIC_API_KEY when it is set, without reading the secret', async () => {
  let reads = 0
  const keys: string[] = []
  const model = createAnthropicTextModel({
    env: { ANTHROPIC_API_KEY: 'sk-ant-local', ANTHROPIC_SECRET_ID: 'mavenscout/anthropic' },
    readSecret: async () => { reads++; return '{}' },
    createClient: (apiKey) => { keys.push(apiKey); return fakeClient(async () => reply()).client },
  })
  await model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 })
  assert.deepEqual(keys, ['sk-ant-local'])
  assert.equal(reads, 0)
})

test('without ANTHROPIC_API_KEY the key is read from the secret once and kept', async () => {
  let reads = 0
  let built = 0
  const secretIds: string[] = []
  const keys: string[] = []
  const model = createAnthropicTextModel({
    env: { ANTHROPIC_SECRET_ID: 'mavenscout/anthropic' },
    readSecret: async (id) => { reads++; secretIds.push(id); return JSON.stringify({ ANTHROPIC_API_KEY: 'sk-ant-from-secret' }) },
    createClient: (apiKey) => { built++; keys.push(apiKey); return fakeClient(async () => reply()).client },
  })
  const call = () => model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 })
  await call()
  await call()
  assert.deepEqual(secretIds, ['mavenscout/anthropic'])
  assert.deepEqual(keys, ['sk-ant-from-secret'])
  assert.equal(reads, 1)
  assert.equal(built, 1)
})

test('with no key and no secret id the call fails as a configuration error and sends nothing', async () => {
  const model = createAnthropicTextModel({ env: {} })
  await assert.rejects(
    () => model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 }),
    (err: any) => CONFIG_NAMES.has(err.name) && err.message === 'anthropic_key_missing' && !isRetryable(err),
  )
})

test('a secret that is not JSON, or has no key, is a configuration error that never shows the secret', async () => {
  const text = 'not-json-sk-ant-LEAK'
  const bad = createAnthropicTextModel({ env: { ANTHROPIC_SECRET_ID: 'x' }, readSecret: async () => text })
  await assert.rejects(
    () => bad({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 }),
    (err: any) => CONFIG_NAMES.has(err.name) && err.message === 'anthropic_key_unreadable' && !String(err.stack).includes('LEAK'),
  )
  const empty = createAnthropicTextModel({ env: { ANTHROPIC_SECRET_ID: 'x' }, readSecret: async () => JSON.stringify({ OTHER: '1' }) })
  await assert.rejects(
    () => empty({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 }),
    (err: any) => err.message === 'anthropic_key_missing',
  )
})

test('a failed key load is not kept, so the next call tries again', async () => {
  let reads = 0
  const model = createAnthropicTextModel({
    env: { ANTHROPIC_SECRET_ID: 'x' },
    readSecret: async () => { reads++; throw new Error('temporary') },
  })
  const call = () => model({ modelId: 'claude-haiku-5-5', system: 's', user: 'u', maxTokens: 10 }).catch(() => undefined)
  await call()
  await call()
  assert.equal(reads, 2)
})
