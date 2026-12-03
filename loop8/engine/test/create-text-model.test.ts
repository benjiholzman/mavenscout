import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoutedTextModel } from '../src/models/create-text-model'
import type { TextModel, TextRequest } from '../src/models/text-model'

function spy(name: string, log: string[]): TextModel {
  return async (req: TextRequest) => {
    log.push(`${name}:${req.modelId}`)
    return { text: name, inputTokens: 1, outputTokens: 1 }
  }
}

test('Nova ids go to Bedrock and Claude ids go to the Anthropic API', async () => {
  const log: string[] = []
  const model = createRoutedTextModel({ bedrock: spy('bedrock', log), anthropic: spy('anthropic', log) })
  const base = { system: 's', user: 'u', maxTokens: 10 }
  await model({ ...base, modelId: 'us.amazon.nova-lite-v1:0' })
  await model({ ...base, modelId: 'us.amazon.nova-pro-v1:0' })
  await model({ ...base, modelId: 'claude-haiku-5-5' })
  await model({ ...base, modelId: 'claude-sonnet-5-5' })
  await model({ ...base, modelId: 'us.amazon.ergo-1.0' })
  assert.deepEqual(log, [
    'bedrock:us.amazon.nova-lite-v1:0',
    'bedrock:us.amazon.nova-pro-v1:0',
    'anthropic:claude-haiku-5-5',
    'anthropic:claude-sonnet-5-5',
    'bedrock:us.amazon.ergo-1.0',
  ])
})

test('the model of each role can change between two calls of the same router', async () => {
  const log: string[] = []
  const model = createRoutedTextModel({ bedrock: spy('bedrock', log), anthropic: spy('anthropic', log) })
  const base = { system: 's', user: 'u', maxTokens: 10 }
  // Fit on Haiku and a summary on Nova Pro, then the other way round: the same router serves both.
  await model({ ...base, modelId: 'claude-haiku-5-5' })
  await model({ ...base, modelId: 'us.amazon.nova-pro-v1:0' })
  await model({ ...base, modelId: 'us.amazon.nova-lite-v1:0' })
  await model({ ...base, modelId: 'claude-sonnet-5-5' })
  assert.deepEqual(log.map((l) => l.split(':')[0]), ['anthropic', 'bedrock', 'bedrock', 'anthropic'])
})

test('a deployment that only uses Nova never builds the Anthropic client, and needs no key', async () => {
  const log: string[] = []
  const saved = { key: process.env.ANTHROPIC_API_KEY, id: process.env.ANTHROPIC_SECRET_ID }
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_SECRET_ID
  try {
    const model = createRoutedTextModel({ bedrock: spy('bedrock', log) })
    const res = await model({ system: 's', user: 'u', maxTokens: 10, modelId: 'us.amazon.nova-lite-v1:0' })
    assert.equal(res.text, 'bedrock')
  } finally {
    if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key
    if (saved.id !== undefined) process.env.ANTHROPIC_SECRET_ID = saved.id
  }
})

test('a Claude id with no key fails as a configuration error and does not touch Bedrock', async () => {
  const log: string[] = []
  const saved = { key: process.env.ANTHROPIC_API_KEY, id: process.env.ANTHROPIC_SECRET_ID }
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_SECRET_ID
  try {
    const model = createRoutedTextModel({ bedrock: spy('bedrock', log) })
    await assert.rejects(
      () => model({ system: 's', user: 'u', maxTokens: 10, modelId: 'claude-haiku-5-5' }),
      (err: any) => err.name === 'AccessDeniedException' && err.message === 'anthropic_key_missing',
    )
    assert.deepEqual(log, [])
  } finally {
    if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key
    if (saved.id !== undefined) process.env.ANTHROPIC_SECRET_ID = saved.id
  }
})
