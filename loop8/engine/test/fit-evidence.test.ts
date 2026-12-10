import test from 'node:test'
import assert from 'node:assert/strict'
import { EVIDENCE_ORDER, MAX_FIT_EVIDENCE_CHARS, fitEvidence } from '../src/stage2/fit-evidence'
import type { EvidenceItem } from '../src/stage2/fit-evidence'
import { toFragments } from '../src/index/fragments'

const item = (fragmentId: string, type: string, text: string, similarity = 0): EvidenceItem => ({
  fragment: { fragmentId, type, text },
  similarity,
})

test('the type order is the order of toFragments', () => {
  const source = {
    profileId: 'p',
    tagline: 'tagline text',
    bio: 'bio text',
    portfolio: [{ id: null, projectName: 'Project', role: 'Lead', description: 'portfolio text', results: null, organization: null }],
    workHistory: [{ id: null, role: 'Analyst', organization: null, description: 'work text' }],
    education: [{ id: null, degreeOrCourse: 'MSc', institution: 'University' }],
    additionalExperience: [{ id: null, role: 'Volunteer', organization: null, description: 'extra text' }],
    credentials: [{ id: null, name: 'Certificate', issuingOrganization: null }],
    expertiseTags: ['Nutrition'],
    metadata: { location: null, languages: [], expertiseTags: [], careerLevel: null, availability: { partTime: null, fullTime: null } },
  }
  const types = toFragments(source).map((f) => f.type)
  assert.deepEqual(types, [...EVIDENCE_ORDER])
})

test('fragments are ordered by type, and by input order inside a type', () => {
  const out = fitEvidence([
    item('t', 'expertise_tags', 'tags'),
    item('w2', 'work_history', 'second job'),
    item('b', 'bio', 'bio'),
    item('p2', 'portfolio', 'second project'),
    item('w1', 'work_history', 'first job'),
    item('p1', 'portfolio', 'first project'),
    item('g', 'tagline', 'tagline'),
  ])
  assert.deepEqual(out.fragments.map((f) => f.fragmentId), ['g', 'b', 'p2', 'p1', 'w2', 'w1', 't'])
  assert.equal(out.trimmed, 0)
})

test('an unknown type goes last, in input order', () => {
  const out = fitEvidence([item('x1', 'mystery', 'x one'), item('t', 'expertise_tags', 'tags'), item('x2', 'other', 'x two'), item('b', 'bio', 'bio')])
  assert.deepEqual(out.fragments.map((f) => f.fragmentId), ['b', 't', 'x1', 'x2'])
})

test('nothing is trimmed under the budget, and an empty list gives an empty list', () => {
  const all = [item('a', 'bio', 'x'.repeat(MAX_FIT_EVIDENCE_CHARS - 10)), item('b', 'portfolio', 'y'.repeat(10))]
  const out = fitEvidence(all)
  assert.equal(out.fragments.length, 2)
  assert.equal(out.trimmed, 0)
  assert.deepEqual(fitEvidence([]), { fragments: [], trimmed: 0 })
})

test('over the budget the lowest similarity is dropped first and the rest keep their order', () => {
  const all = [
    item('bio', 'bio', 'a'.repeat(40), 0.5),
    item('p1', 'portfolio', 'b'.repeat(40), 0.1),
    item('p2', 'portfolio', 'c'.repeat(40), 0.9),
    item('w1', 'work_history', 'd'.repeat(40), 0.3),
  ]
  const out = fitEvidence(all, 100)
  assert.deepEqual(out.fragments.map((f) => f.fragmentId), ['bio', 'p2'])
  assert.equal(out.trimmed, 2)
  const one = fitEvidence(all, 130)
  assert.deepEqual(one.fragments.map((f) => f.fragmentId), ['bio', 'p2', 'w1'])
  assert.equal(one.trimmed, 1)
})

test('a similarity tie drops the larger fragment id first', () => {
  const all = [item('a', 'portfolio', 'x'.repeat(50), 0.2), item('b', 'portfolio', 'y'.repeat(50), 0.2), item('c', 'bio', 'z'.repeat(50), 0.9)]
  const out = fitEvidence(all, 100)
  assert.deepEqual(out.fragments.map((f) => f.fragmentId), ['c', 'a'])
})

test('the default budget is 40,000 characters', () => {
  assert.equal(MAX_FIT_EVIDENCE_CHARS, 40_000)
  const all = [item('a', 'bio', 'x'.repeat(30_000), 0.9), item('b', 'portfolio', 'y'.repeat(30_000), 0.1)]
  const out = fitEvidence(all)
  assert.deepEqual(out.fragments.map((f) => f.fragmentId), ['a'])
  assert.equal(out.trimmed, 1)
})

test('the output carries fragmentId, type and text only', () => {
  const out = fitEvidence([{ fragment: { fragmentId: 'a', type: 'bio', text: 'hello', vector: [1, 2], profileId: 'p' } as EvidenceItem['fragment'], similarity: 0.7 }])
  assert.deepEqual(out.fragments, [{ fragmentId: 'a', type: 'bio', text: 'hello' }])
  assert.deepEqual(Object.keys(out.fragments[0]).sort(), ['fragmentId', 'text', 'type'])
})

test('the input is not changed', () => {
  const all = [item('t', 'expertise_tags', 'tags', 0.1), item('b', 'bio', 'bio', 0.9)]
  const copy = JSON.parse(JSON.stringify(all))
  fitEvidence(all, 4)
  assert.deepEqual(all, copy)
})

test('one fragment longer than the budget comes back cut to the budget and counts as trimmed', () => {
  const out = fitEvidence([item('a', 'bio', 'x'.repeat(150), 0.4)], 100)
  assert.deepEqual(out.fragments, [{ fragmentId: 'a', type: 'bio', text: 'x'.repeat(100) }])
  assert.equal(out.trimmed, 1)
})

test('when every fragment is over the budget, the highest similarity one is kept, cut, and alone', () => {
  const out = fitEvidence(
    [item('a', 'bio', 'a'.repeat(150), 0.3), item('b', 'portfolio', 'b'.repeat(150), 0.8), item('c', 'work_history', 'c'.repeat(150), 0.8)],
    100,
  )
  // The tie on 0.8 keeps the smaller fragment id, the reverse of the drop order.
  assert.deepEqual(out.fragments, [{ fragmentId: 'b', type: 'portfolio', text: 'b'.repeat(100) }])
  assert.equal(out.trimmed, 3)
})

test('a small fragment dropped first does not save a huge one: the result is never empty', () => {
  const out = fitEvidence([item('a', 'bio', 'a'.repeat(150), 0.9), item('b', 'portfolio', 'b'.repeat(20), 0.1)], 100)
  assert.deepEqual(out.fragments.map((f) => f.fragmentId), ['a'])
  assert.equal(out.fragments[0].text.length, 100)
  assert.equal(out.trimmed, 2)
})

test('fragments with no text are not counted as dropped and free no budget', () => {
  const out = fitEvidence(
    [item('z1', 'tagline', '', 0), item('z2', 'bio', '', 0), item('a', 'portfolio', 'a'.repeat(60), 0.1), item('b', 'work_history', 'b'.repeat(60), 0.9)],
    100,
  )
  assert.deepEqual(out.fragments.map((f) => f.fragmentId), ['z1', 'z2', 'b'])
  assert.equal(out.trimmed, 1)
  // All empty: nothing to trim, nothing counted, nothing lost.
  const empty = fitEvidence([item('z1', 'bio', '', 0), item('z2', 'bio', '', 0)], 10)
  assert.equal(empty.fragments.length, 2)
  assert.equal(empty.trimmed, 0)
})
