import test from 'node:test'
import assert from 'node:assert/strict'
import { createBedrockTextModel, converseParams, isReasoningModelId, REASONING_HEADROOM_TOKENS } from '../src/models/text-model'

const ERGO_IDS = ['amazon.ergo-1.0', 'us.amazon.ergo-1.0', 'global.amazon.ergo-1.0']

function fakeClient(reply: unknown) {
  const sent: any[] = []
  const client = { async send(cmd: any) { sent.push(cmd.input); return reply } }
  return { client, sent }
}

test('the three ids of Amazon Ergo are told apart from other Bedrock ids', () => {
  for (const id of ERGO_IDS) assert.equal(isReasoningModelId(id), true, id)
  for (const id of ['us.amazon.nova-pro-v1:0', 'us.amazon.nova-lite-v1:0', 'amazon.titan-embed-text-v2:0', 'claude-haiku-5-5', 'us.anthropic.claude-haiku-5-5', 'amazon.ergonomic-1', 'eu.amazon.ergo-1.0', 'my.amazon.ergo-1.0']) {
    assert.equal(isReasoningModelId(id), false, id)
  }
})

test('an Ergo request has no temperature, asks for the lowest reasoning and leaves room for it in the token limit', async () => {
  for (const id of ERGO_IDS) {
    const { client, sent } = fakeClient({ output: { message: { content: [{ text: 'ok' }] } } })
    await createBedrockTextModel({ client })({ modelId: id, system: 'SYS', user: 'USR', maxTokens: 300 })
    assert.equal(sent.length, 1)
    assert.equal(sent[0].modelId, id)
    assert.equal('temperature' in sent[0].inferenceConfig, false, id)
    assert.equal(sent[0].inferenceConfig.maxTokens, 300 + REASONING_HEADROOM_TOKENS, id)
    assert.deepEqual(sent[0].additionalModelRequestFields, { reasoning_effort: 'low' }, id)
    assert.deepEqual(sent[0].system, [{ text: 'SYS' }])
    assert.deepEqual(sent[0].messages, [{ role: 'user', content: [{ text: 'USR' }] }])
  }
})

test('a Nova request is sent as before: temperature 0, the limit of the caller and no extra fields', async () => {
  for (const id of ['us.amazon.nova-lite-v1:0', 'us.amazon.nova-pro-v1:0']) {
    const { client, sent } = fakeClient({ output: { message: { content: [{ text: 'ok' }] } } })
    await createBedrockTextModel({ client })({ modelId: id, system: 's', user: 'u', maxTokens: 300 })
    assert.deepEqual(sent[0].inferenceConfig, { maxTokens: 300, temperature: 0 }, id)
    assert.equal('additionalModelRequestFields' in sent[0], false, id)
  }
})

test('converseParams does not change the request it is given', () => {
  const req = { modelId: 'us.amazon.ergo-1.0', system: 's', user: 'u', maxTokens: 200 }
  converseParams(req)
  assert.deepEqual(req, { modelId: 'us.amazon.ergo-1.0', system: 's', user: 'u', maxTokens: 200 })
})

test('a reasoning block before the text is skipped, and the tokens are the ones the model reports', async () => {
  const { client } = fakeClient({
    output: { message: { content: [{ reasoningContent: { redactedContent: new Uint8Array([1, 2, 3]) } }, { text: '{"a":1}' }] } },
    usage: { inputTokens: 96, outputTokens: 109 },
    stopReason: 'end_turn',
  })
  const res = await createBedrockTextModel({ client })({ modelId: 'us.amazon.ergo-1.0', system: 's', user: 'u', maxTokens: 200 })
  assert.deepEqual(res, { text: '{"a":1}', inputTokens: 96, outputTokens: 109, stopReason: 'end_turn' })
})

test('a reply made only of reasoning has no text, so the callers treat it as an empty reply', async () => {
  const { client } = fakeClient({
    output: { message: { content: [{ reasoningContent: { redactedContent: new Uint8Array([1]) } }] } },
    usage: { inputTokens: 5, outputTokens: 2300 },
    stopReason: 'max_tokens',
  })
  const res = await createBedrockTextModel({ client })({ modelId: 'us.amazon.ergo-1.0', system: 's', user: 'u', maxTokens: 200 })
  assert.equal(res.text, '')
  assert.equal(res.stopReason, 'max_tokens')
})
