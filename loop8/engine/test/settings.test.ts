import test from 'node:test'
import assert from 'node:assert/strict'
import { componentsCountOf, DEFAULT_COMPONENTS_COUNT, DEFAULT_FIT_CAP, fitVersionOf, loadSettings } from '../src/core/settings'

test('defaults are variant A on Luna', () => {
  const s = loadSettings({})
  assert.deepEqual(s, { variant: 'A', fitModel: 'us.openai.gpt-6-luna', textModel: 'us.openai.gpt-6-luna', extractModel: 'us.openai.gpt-6-sol', embedModel: 'amazon.titan-embed-text-v2:0', summaryCount: 5, parallelCalls: 16, threshold: null, promptVersion: 'v0', fitCap: 200, componentsCount: 20, fitVersion: 'v2' })
})
test('the Fit cap default is 200, equal to the stage 1 cap', () => {
  assert.equal(DEFAULT_FIT_CAP, 200)
})
test('overrides are parsed', () => {
  const s = loadSettings({ ENGINE_VARIANT: 'C', TEXT_MODEL: 'x.sol', EXTRACT_MODEL: 'x.extract', SUMMARY_COUNT: '10', THRESHOLD: '0.42' })
  assert.equal(s.variant, 'C'); assert.equal(s.textModel, 'x.sol'); assert.equal(s.extractModel, 'x.extract'); assert.equal(s.summaryCount, 10); assert.equal(s.threshold, 0.42)
})
test('a bad number throws', () => {
  assert.throws(() => loadSettings({ SUMMARY_COUNT: 'five' }), /Invalid setting SUMMARY_COUNT/)
  assert.throws(() => loadSettings({ PARALLEL_CALLS: '-1' }), /Invalid setting PARALLEL_CALLS/)
  assert.throws(() => loadSettings({ SUMMARY_COUNT: '2.5' }), /Invalid setting SUMMARY_COUNT/)
})
test('THRESHOLD must be between 0 and 1', () => {
  assert.throws(() => loadSettings({ THRESHOLD: '50' }), /Invalid setting THRESHOLD/)
  assert.throws(() => loadSettings({ THRESHOLD: '1.5' }), /Invalid setting THRESHOLD/)
  assert.equal(loadSettings({ THRESHOLD: '1' }).threshold, 1)
  assert.equal(loadSettings({ THRESHOLD: '0' }).threshold, 0)
})
test('FIT_VERSION defaults to v2, accepts v2 and v3 and rejects anything else', () => {
  assert.equal(loadSettings({}).fitVersion, 'v2')
  assert.equal(loadSettings({ FIT_VERSION: '' }).fitVersion, 'v2')
  assert.equal(loadSettings({ FIT_VERSION: 'v2' }).fitVersion, 'v2')
  assert.equal(loadSettings({ FIT_VERSION: 'v3' }).fitVersion, 'v3')
  assert.throws(() => loadSettings({ FIT_VERSION: 'v4' }), /Invalid setting FIT_VERSION/)
  assert.throws(() => loadSettings({ FIT_VERSION: 'V3' }), /Invalid setting FIT_VERSION/)
})
test('the Fit version of a job saved before the setting existed is the default', () => {
  assert.equal(fitVersionOf(undefined), 'v2')
  assert.equal(fitVersionOf('v3'), 'v3')
  assert.equal(fitVersionOf('nonsense'), 'v2')
})
test('FIT_CAP is parsed and validated', () => {
  assert.equal(loadSettings({ FIT_CAP: '7' }).fitCap, 7)
  assert.equal(loadSettings({ FIT_CAP: '0' }).fitCap, 0)
  assert.throws(() => loadSettings({ FIT_CAP: 'x' }), /Invalid setting FIT_CAP/)
})
test('COMPONENTS_COUNT defaults to 20, is parsed, and 0 turns the components call off', () => {
  assert.equal(DEFAULT_COMPONENTS_COUNT, 20)
  assert.equal(loadSettings({ COMPONENTS_COUNT: '7' }).componentsCount, 7)
  assert.equal(loadSettings({ COMPONENTS_COUNT: '0' }).componentsCount, 0)
  assert.throws(() => loadSettings({ COMPONENTS_COUNT: 'x' }), /Invalid setting COMPONENTS_COUNT/)
  assert.throws(() => loadSettings({ COMPONENTS_COUNT: '-1' }), /Invalid setting COMPONENTS_COUNT/)
})
test('componentsCountOf keeps a non-negative integer and applies the default otherwise', () => {
  assert.equal(componentsCountOf(7), 7)
  assert.equal(componentsCountOf(0), 0)
  for (const v of [undefined, null, -1, 2.5, '7', Number.NaN]) assert.equal(componentsCountOf(v), DEFAULT_COMPONENTS_COUNT)
})
