import test from 'node:test'
import assert from 'node:assert/strict'
import { runEngine } from '../src/core/run'
import { bandFor } from '../../../src/lib/matching/config'
import type { RunIO } from '../src/core/run'
import { loadSettings } from '../src/core/settings'
import { createSemanticEngine, workPlacesFromExtraction } from '../src/engine/semantic'
import type { IndexArtifact } from '../src/search/artifact'
import { TerminalError } from '../src/core/errors'
import { DEFAULT_LIMITS } from '../src/shared/limits'
import type { JdMatchResult, PhaseRecord, RankJob } from '../src/core/types'
import { scoreCandidate } from '../src/scoring/score'
import { COMPONENTS_PROMPT_VERSION } from '../src/stage2/components'
import { buildFitPrompt, FIT_PROMPT_VERSION_V2 } from '../src/stage2/fit'
import { SUMMARY_PROMPT_VERSION } from '../src/stage2/summary'
import { buildExpertiseIndex } from '../../../src/lib/expertise'
import { buildOrgIndex } from '../../../src/lib/organizations'
import type { CandidateInput } from '../../../src/lib/matching/fit'
import type { FitComponents, Requirement } from '../../../src/lib/matching/types'
import type { Profile, TaxonomyCategory, TaxonomyItem } from '../../../src/types/db'
import type { TextModel, TextRequest } from '../src/models/text-model'
import type { Extraction, ScoringData } from '../src/data/supabase'

const artifact: IndexArtifact = {
  modelVersion: 'fake-embed-1',
  indexVersion: 'idx-1',
  dimensions: 2,
  fragments: [
    { fragmentId: 'a1', profileId: 'a', type: 'portfolio', text: 'SECRET-A', vector: [1, 0] },
    { fragmentId: 'b1', profileId: 'b', type: 'employer', text: 'SECRET-B', vector: [0.8, 0.6] },
    { fragmentId: 'c1', profileId: 'c', type: 'skill', text: 'SECRET-C', vector: [0, 1] },
  ],
}

const job: RankJob = {
  jobId: 'j1', jobDescriptionId: 'jd1', requirements: [], poolIds: ['a', 'b', 'c', 'd'], jdText: 'Water sanitation expert',
}

function makeIO(threshold: number | null, existing: JdMatchResult[] = []) {
  const io: RunIO = {
    settings: { ...loadSettings({}), threshold },
    existing,
    saveCheckpoint: async () => {},
    saveFallback: async () => {},
  }
  return io
}

const embed = async () => [1, 0]

test('modelIds and promptVersion', () => {
  const e = createSemanticEngine({ artifact, embed })
  assert.deepEqual(e.modelIds, { embed: 'fake-embed-1', fit: 'similarity-estimate', index: 'idx-1' })
  assert.equal(e.promptVersion, 'none')
})

test('missing or blank jdText throws jd_text_required', async () => {
  const e = createSemanticEngine({ artifact, embed })
  await assert.rejects(runEngine({ ...job, jdText: undefined }, e, makeIO(null)), /jd_text_required/)
  await assert.rejects(runEngine({ ...job, jdText: '  ' }, e, makeIO(null)), /jd_text_required/)
})

test('dimension mismatch throws', async () => {
  const e = createSemanticEngine({ artifact, embed: async () => [1, 0, 0] })
  await assert.rejects(runEngine(job, e, makeIO(null)), /embedding_dimension_mismatch/)
})

test('notIndexed become fallbacks and the job is PARTIAL', async () => {
  const e = createSemanticEngine({ artifact, embed })
  const out = await runEngine(job, e, makeIO(null))
  assert.equal(out.state, 'PARTIAL')
  assert.deepEqual(out.fallbacks, [{ profileId: 'd', reason: 'not_indexed' }])
  assert.equal(out.results.length, 3)
})

test('threshold splits shortlisted and capped estimates, results are ranked', async () => {
  const e = createSemanticEngine({ artifact, embed })
  const out = await runEngine({ ...job, poolIds: ['a', 'b', 'c'] }, e, makeIO(0.5))
  assert.equal(out.state, 'DONE')
  assert.deepEqual(out.results.map((r) => [r.profile_id, r.rank, r.fit_score]), [['a', 1, 100], ['b', 2, 80], ['c', 3, 0]])
  const low = createSemanticEngine({ artifact, embed })
  const out2 = await runEngine({ ...job, poolIds: ['a', 'b', 'c'] }, low, makeIO(0.9))
  const b = out2.results.find((r) => r.profile_id === 'b') as JdMatchResult
  assert.equal(b.fit_score, 49)
  assert.equal(b.total_score, 49)
  assert.match(b.narrative, /below the similarity threshold/)
  assert.match(b.narrative, /estimate/)
  assert.match(b.narrative, /employer/)
  assert.doesNotMatch(b.narrative, /SECRET/)
  assert.deepEqual(b.adjustments, [])
  assert.deepEqual(b.scoring, { weight: 0, earned: 0, possible: 0 })
})

test('threshold null shortlists all', async () => {
  const e = createSemanticEngine({ artifact, embed })
  const out = await runEngine({ ...job, poolIds: ['a', 'b', 'c'] }, e, makeIO(null))
  for (const r of out.results) assert.doesNotMatch(r.narrative, /below the similarity threshold|shortlist limit/)
  assert.equal(out.results.find((r) => r.profile_id === 'b')?.fit_score, 80)
})

test('cap hit is recorded and cut candidates are capped at 49 with a limit narrative', async () => {
  const e = createSemanticEngine({ artifact, embed, cap: 1 })
  const out = await runEngine({ ...job, poolIds: ['a', 'b', 'c'] }, e, makeIO(null))
  assert.ok(out.record.some((p) => p.phase === 'stage1_cap_hit' && p.durationMs === 0))
  const b = out.results.find((r) => r.profile_id === 'b') as JdMatchResult
  assert.equal(b.fit_score, 49)
  assert.match(b.narrative, /shortlist limit/)
  assert.doesNotMatch(b.narrative, /below the similarity threshold/)
  assert.ok(out.record.some((p) => p.phase === 'embed_query'))
  assert.ok(out.record.some((p) => p.phase === 'search'))
})

test('isDone profiles are skipped', async () => {
  const existing: JdMatchResult[] = [{
    profile_id: 'a', rank: 0, fit_score: 7, total_score: 7, band: bandFor(7),
    adjustments: [], scoring: { weight: 0, earned: 0, possible: 0 }, must_haves_passed: [], narrative: 'old',
  }]
  const e = createSemanticEngine({ artifact, embed })
  const out = await runEngine(job, e, makeIO(null, existing))
  assert.equal(out.results.find((r) => r.profile_id === 'a')?.narrative, 'old')
})

test('exclusions are applied to the text passed to embed', async () => {
  let seen = ''
  const e = createSemanticEngine({
    artifact,
    embed: async (t) => { seen = t; return [1, 0] },
    exclude: { orgNames: ['UNICEF'] },
  })
  await runEngine({ ...job, jdText: 'Work with UNICEF on water' }, e, makeIO(null))
  assert.equal(seen, 'Work with on water')
})

test('non-finite embedding values throw embedding_not_finite', async () => {
  const e = createSemanticEngine({ artifact, embed: async () => [NaN, 0] })
  await assert.rejects(runEngine(job, e, makeIO(null)), /embedding_not_finite/)
})

test('modelIds record the index version', () => {
  const e = createSemanticEngine({ artifact, embed })
  assert.deepEqual(e.modelIds, { embed: 'fake-embed-1', fit: 'similarity-estimate', index: 'idx-1' })
})

test('embedModelId must match the artifact model version, checked before embed', async () => {
  let called = false
  const spy = async () => { called = true; return [1, 0] }
  const bad = createSemanticEngine({ artifact, embed: spy, embedModelId: 'other-model' })
  await assert.rejects(runEngine(job, bad, makeIO(null)), /embedding_model_mismatch/)
  assert.equal(called, false)
  const ok = createSemanticEngine({ artifact, embed: spy, embedModelId: 'fake-embed-1' })
  await runEngine(job, ok, makeIO(null))
  assert.equal(called, true)
})

test('engine errors are TerminalError', async () => {
  const e = createSemanticEngine({ artifact, embed })
  await assert.rejects(runEngine({ ...job, jdText: ' ' }, e, makeIO(null)), (err: unknown) => err instanceof TerminalError && err.code === 'jd_text_required')
  const m = createSemanticEngine({ artifact, embed, embedModelId: 'x' })
  await assert.rejects(runEngine(job, m, makeIO(null)), (err: unknown) => err instanceof TerminalError && err.code === 'embedding_model_mismatch')
  const d = createSemanticEngine({ artifact, embed: async () => [1] })
  await assert.rejects(runEngine(job, d, makeIO(null)), (err: unknown) => err instanceof TerminalError && err.code === 'embedding_dimension_mismatch')
  const n = createSemanticEngine({ artifact, embed: async () => [NaN, 0] })
  await assert.rejects(runEngine(job, n, makeIO(null)), (err: unknown) => err instanceof TerminalError && err.code === 'embedding_not_finite')
})

test('default cap is DEFAULT_LIMITS.maxDeepScored', async () => {
  const many: IndexArtifact = {
    ...artifact,
    fragments: Array.from({ length: DEFAULT_LIMITS.maxDeepScored + 1 }, (_, i) => ({
      fragmentId: `f${i}`, profileId: `p${i}`, type: 'skill', text: 't', vector: [1, 0],
    })),
  }
  const ids = many.fragments.map((f) => f.profileId)
  const e = createSemanticEngine({ artifact: many, embed })
  const out = await runEngine({ ...job, poolIds: ids }, e, makeIO(null))
  assert.equal(out.results.filter((r) => /shortlist limit/.test(r.narrative)).length, 1)
})

test('cap hit logs stage1_cap_hit with the job id and cap', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(s) }
  try {
    const e = createSemanticEngine({ artifact, embed, cap: 1 })
    await runEngine(job, e, makeIO(null))
  } finally {
    console.log = orig
  }
  const hit = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'stage1_cap_hit')
  assert.ok(hit)
  assert.equal(hit.jobId, 'j1')
  assert.equal(hit.cap, 1)
})

test('with a threshold, an above-threshold candidate cut by the cap gets the limit narrative', async () => {
  const e = createSemanticEngine({ artifact, embed, cap: 1 })
  const out = await runEngine({ ...job, poolIds: ['a', 'b', 'c'] }, e, makeIO(0.5))
  const b = out.results.find((r) => r.profile_id === 'b') as JdMatchResult
  assert.equal(b.fit_score, 49)
  assert.match(b.narrative, /shortlist limit/)
  assert.doesNotMatch(b.narrative, /below the similarity threshold/)
  const c = out.results.find((r) => r.profile_id === 'c') as JdMatchResult
  assert.match(c.narrative, /below the similarity threshold/)
})

test('query drops the exclusions of the options and of the requirements', async () => {
  const seen: string[] = []
  const e = createSemanticEngine({
    artifact,
    embed: async (t) => { seen.push(t); return [1, 0] },
    exclude: { orgNames: ['UNICEF'] },
  })
  const requirements = [
    { id: 'r1', kind: 'location', level: 'must', source: 'manual', value: { values: ['Nairobi, Kenya'] } },
    { id: 'r2', kind: 'language', level: 'strong', source: 'manual', value: { values: ['French'] } },
    { id: 'r3', kind: 'org_history', level: 'slight', source: 'manual', value: { org: 'World Bank', scope: 'ever', peers: ['ADB'] } },
  ] as unknown as RankJob['requirements']
  await runEngine(
    { ...job, requirements, jdText: 'Water expert in Nairobi for UNICEF, World Bank, ADB, speaks French, Kenya' },
    e,
    makeIO(null),
  )
  assert.deepEqual(seen, ['Water expert in for , , , speaks ,'])
})

// ---- Stage 2 (Fit, scoring, summaries) ----------------------------------------

const track = { status: 'available_now' as const, from: null, until: null }
function profile(over: Partial<Profile>): Profile {
  return {
    id: 'p', user_id: null, consultant_type: 'Individual', handle: 'p', name: 'P', headline: 'Evaluation specialist',
    location: 'Nairobi, Kenya', career_level: 'senior', year_founded: null, contracting_work_eligibility: null,
    work_types: ['Remote'], part_time_availability: track, full_time_availability: track, availability_updated_at: null,
    photo_url: null, cover_image_url: null, resume_path: null, resume_url: null, detailed_bio: null,
    tiered_expertise: [], accreditations: [], spoken_languages: [], work_history: [], education_history: [],
    additional_experience: [], website_name: null, website_url: null, social_links: [], email: null,
    testimonial_grace_until: null, verification_recheck_until: null, is_premium: false, custom_domain: null,
    subscription_status: 'none', approval_status: 'approved', submitted_at: null, is_demo: true,
    created_at: '2026-01-01', updated_at: '2026-01-01', ...over,
  } as Profile
}

const cats: TaxonomyCategory[] = [{ id: 'c1', type: 'expertise', name: 'Health', sort_order: 1 }]
const items: TaxonomyItem[] = [{ id: 'i1', category_id: 'c1', name: 'Health systems', sort_order: 1, kind: 'sector' }]
const expertiseIdx = buildExpertiseIndex(cats, items)
const orgIdx = buildOrgIndex([])

// Five indexed profiles with similarity falling from p1 to p5.
const ids5 = ['p1', 'p2', 'p3', 'p4', 'p5']
const art5: IndexArtifact = {
  modelVersion: 'fake-embed-1',
  indexVersion: 'idx-1',
  dimensions: 2,
  fragments: ids5.map((id, i) => ({
    fragmentId: `${id}#portfolio#0`, profileId: id, type: 'portfolio', text: `EV-${id}`,
    vector: [Math.cos(i * 0.2), Math.sin(i * 0.2)],
  })),
}
const inputs = new Map<string, CandidateInput>(ids5.map((id, i) => [id, {
  profile: profile({ id, handle: id, name: `Name ${id}`, tiered_expertise: i % 2 === 0 ? [{ name: 'Health systems', tier: 'core' }] : [] }),
  portfolio: [],
}]))
const scoringData = async (ids: string[]): Promise<ScoringData> => ({
  candidates: ids.flatMap((id) => (inputs.has(id) ? [inputs.get(id) as CandidateInput] : [])),
  expertise: expertiseIdx,
  orgs: orgIdx,
  missing: ids.filter((id) => !inputs.has(id)),
})
const reqs = [
  { id: 'r1', kind: 'expertise', level: 'strong', source: 'jd', value: { name: 'Health systems' } },
] as unknown as Requirement[]
const fitByProfile: Record<string, number> = { p1: 90, p2: 70, p3: 60, p4: 55, p5: 40 }
const summaryText = Array.from({ length: 45 }, (_, i) => `s${i}`).join(' ')

const comps = (t: number | null, d: number | null, s: number | null): FitComponents =>
  ({ technical_skills: t, domain_expertise: d, regional_experience: s })
/** What the fake components call answers when a test gives nothing for the profile. */
const defaultComps = comps(70, 75, 40)

const isFitCall = (req: TextRequest) => req.system.startsWith('You judge how well')
const isComponentsCall = (req: TextRequest) => req.system.startsWith('You judge three parts')
const isSummaryCall = (req: TextRequest) => !isFitCall(req) && !isComponentsCall(req)
const profileOf = (req: TextRequest) => ids5.find((p) => req.user.includes(`EV-${p}`)) ?? 'none'

interface FakeModel { model: TextModel; fitCalls: TextRequest[]; componentsCalls: TextRequest[]; summaryCalls: TextRequest[]; maxInFlight: () => number }
function fakeModel(opts: {
  failFit?: string[]; failSummary?: boolean; emptySummary?: boolean; delayMs?: number
  /** Fit by profile, in place of fitByProfile. */
  fits?: Record<string, number>
  /** The components call reply by profile: components, a thrown error or invalid text. defaultComps otherwise. */
  components?: Record<string, FitComponents | 'fail' | 'invalid'>
  /** Profiles whose components reply has no regional_evidence, so a regional score of 80 or more has no support. */
  noQuote?: string[]
} = {}): FakeModel {
  const fitCalls: TextRequest[] = []
  const componentsCalls: TextRequest[] = []
  const summaryCalls: TextRequest[] = []
  let inFlight = 0
  let max = 0
  const model: TextModel = async (req) => {
    inFlight++
    max = Math.max(max, inFlight)
    try {
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs))
      if (isFitCall(req)) {
        fitCalls.push(req)
        const id = profileOf(req)
        if (opts.failFit?.includes(id)) throw new Error('MODEL-ERROR-TEXT')
        const fit = opts.fits?.[id] ?? fitByProfile[id] ?? 50
        return { text: JSON.stringify({ fit, fragmentIds: ['E1'], reason: 'ok' }), inputTokens: 100, outputTokens: 10 }
      }
      if (isComponentsCall(req)) {
        componentsCalls.push(req)
        const c = opts.components?.[profileOf(req)] ?? defaultComps
        if (c === 'fail') throw new Error('MODEL-ERROR-TEXT')
        if (c === 'invalid') return { text: 'MODEL-ERROR-TEXT', inputTokens: 140, outputTokens: 8 }
        // The quote is the evidence text of the profile, so a high regional score is supported unless the test says not.
        const id = profileOf(req)
        return { text: JSON.stringify({ ...c, regional_evidence: opts.noQuote?.includes(id) ? null : `EV-${id}` }), inputTokens: 140, outputTokens: 8 }
      }
      summaryCalls.push(req)
      if (opts.failSummary) throw new Error('MODEL-ERROR-TEXT')
      return { text: opts.emptySummary ? '' : summaryText, inputTokens: 200, outputTokens: 60 }
    } finally {
      inFlight--
    }
  }
  return { model, fitCalls, componentsCalls, summaryCalls, maxInFlight: () => max }
}

const job5: RankJob = { jobId: 'j5', jobDescriptionId: 'jd5', requirements: reqs, poolIds: ids5, jdText: 'Health systems evaluation' }

function io5(over: Partial<ReturnType<typeof loadSettings>> = {}, existing: JdMatchResult[] = []): RunIO {
  return {
    settings: { ...loadSettings({}), summaryCount: 2, ...over },
    existing,
    saveCheckpoint: async () => {},
    saveFallback: async () => {},
  }
}

/** A stored extraction that names the given work places. */
const placesExtraction = (places: string[]) => async (): Promise<Extraction> => ({
  extracted: { expertise: [], locations: places.map((value) => ({ value, mentions: 1 })), languages: [], hiring_organization: null },
  hiringOrganization: null,
})

// The default stored extraction names a place that is not in job5's text, so the components keep the
// regional reply and nothing else in the run changes.
const stage2 = (m: FakeModel, extra: Partial<Parameters<typeof createSemanticEngine>[0]> = {}) =>
  createSemanticEngine({ artifact: art5, embed, textModel: m.model, scoringData, extraction: placesExtraction(['Kenya']), ...extra })

test('stage 2: modelIds carry fit and text model ids, promptVersion combines the three prompts', () => {
  const m = fakeModel()
  const e = stage2(m, { fitModelId: 'fit-x', textModelId: 'text-y' })
  assert.deepEqual(e.modelIds, { embed: 'fake-embed-1', fit: 'fit-x', text: 'text-y', index: 'idx-1' })
  assert.equal(e.promptVersion, `${FIT_PROMPT_VERSION_V2}+${COMPONENTS_PROMPT_VERSION}+${SUMMARY_PROMPT_VERSION}`)
  assert.equal(e.promptVersion, 'fit-v2+components-v3+summary-v2')
  const d = stage2(m)
  assert.equal(d.modelIds.fit, loadSettings({}).fitModel)
  assert.equal(d.modelIds.text, loadSettings({}).textModel)
})

test('stage 2: a text model without scoring data is refused', () => {
  assert.throws(() => createSemanticEngine({ artifact: art5, embed, textModel: fakeModel().model }), /scoring_data_required/)
})

test('stage 2: Fit calls never exceed fitCap, the rest keep a flagged estimate capped at 49', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 2 }))
  assert.equal(m.fitCalls.length, 2)
  assert.ok(m.fitCalls.every((c) => c.modelId === loadSettings({}).fitModel))
  const byId = new Map(out.results.map((r) => [r.profile_id, r]))
  assert.equal(byId.get('p1')?.fit_score, 90)
  assert.equal(byId.get('p2')?.fit_score, 70)
  for (const id of ['p3', 'p4', 'p5']) {
    const r = byId.get(id) as JdMatchResult
    assert.equal(r.fit_score, Math.min(49, Math.round(100 * Math.cos(ids5.indexOf(id) * 0.2))))
    assert.match(r.narrative, /^This is an estimate from semantic similarity/)
    assert.match(r.narrative, /outside the in-depth assessment limit, so the estimate is capped at 49/)
  }
  assert.doesNotMatch(byId.get('p1')?.narrative ?? '', /estimate/)
  assert.equal(out.state, 'DONE')
})

test('stage 2: fit_cap_hit is recorded and logged with the count beyond the cap when the shortlist exceeds fitCap', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(s) }
  let out
  try {
    out = await runEngine(job5, stage2(fakeModel()), io5({ fitCap: 2 }))
  } finally {
    console.log = orig
  }
  const hits = out.record.filter((p) => p.phase === 'fit_cap_hit')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].durationMs, 0)
  assert.equal(hits[0].beyondCap, 3)
  assert.equal(hits[0].calls, undefined)
  const logged = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'fit_cap_hit')
  assert.ok(logged)
  assert.deepEqual({ jobId: logged.jobId, cap: logged.cap, beyondCap: logged.beyondCap }, { jobId: job5.jobId, cap: 2, beyondCap: 3 })
})

test('stage 2: fit_cap_hit is not recorded when the shortlist fits in fitCap', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(s) }
  let out
  try {
    out = await runEngine(job5, stage2(fakeModel()), io5({ fitCap: 5 }))
  } finally {
    console.log = orig
  }
  assert.equal(out.record.some((p) => p.phase === 'fit_cap_hit'), false)
  assert.equal(lines.some((l) => l.includes('fit_cap_hit')), false)
})

test('stage 2: unassessed candidates beyond fitCap never outrank an assessed one with Fit at least 50', async () => {
  const m = fakeModel()
  const out = await runEngine({ ...job5, requirements: [] }, stage2(m), io5({ fitCap: 2 }))
  const assessed = out.results.filter((r) => ['p1', 'p2'].includes(r.profile_id))
  const others = out.results.filter((r) => !['p1', 'p2'].includes(r.profile_id))
  assert.equal(others.length, 3)
  for (const u of others) {
    assert.ok(u.fit_score <= 49)
    for (const a of assessed) if (a.fit_score >= 50) assert.ok(a.rank < u.rank, `${a.profile_id} above ${u.profile_id}`)
  }
})

test('stage 2: no more than parallelCalls model calls at a time', async () => {
  const m = fakeModel({ delayMs: 5 })
  await runEngine(job5, stage2(m), io5({ parallelCalls: 2, summaryCount: 5 }))
  assert.equal(m.fitCalls.length, 5)
  // The components calls share the pool of the summaries, so they stay inside the same limit.
  assert.equal(m.componentsCalls.length, 5)
  assert.equal(m.maxInFlight(), 2)
  const one = fakeModel({ delayMs: 2 })
  await runEngine(job5, stage2(one), io5({ parallelCalls: 0 }))
  assert.equal(one.maxInFlight(), 1)
})

test('stage 2: a failed Fit falls back to the estimate with a flag, records fit_fallback, job continues', async () => {
  const m = fakeModel({ failFit: ['p2'] })
  const out = await runEngine(job5, stage2(m), io5({ summaryCount: 0 }))
  assert.equal(out.state, 'DONE')
  const p2 = out.results.find((r) => r.profile_id === 'p2') as JdMatchResult
  assert.equal(p2.fit_score, Math.round(100 * Math.cos(0.2)))
  assert.match(p2.narrative, /in-depth assessment of this profile failed/)
  assert.doesNotMatch(p2.narrative, /MODEL-ERROR-TEXT/)
  const fb = out.record.filter((p) => p.phase === 'fit_fallback')
  assert.equal(fb.length, 1)
  assert.equal(fb[0].calls, undefined)
  // 5 Fit calls, no summaries and one components call for each of the 4 judged candidates.
  assert.equal(out.record.reduce((n, p) => n + (p.calls ?? 0), 0), 5 + 0 + 4)
  const fit = out.record.find((p) => p.phase === 'fit')
  assert.equal(fit?.calls, 5)
  assert.equal(fit?.fallbacks, 1)
  assert.equal(fit?.tokensIn, 400)
  assert.equal(fit?.tokensOut, 40)
})

test('stage 2: scores equal scoreCandidate', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 3 }))
  for (const r of out.results) {
    const want = scoreCandidate(r.fit_score, { candidate: inputs.get(r.profile_id) as CandidateInput, requirements: reqs, expertise: expertiseIdx, orgs: orgIdx })
    assert.deepEqual(r.adjustments, want.adjustments)
    assert.deepEqual(r.scoring, want.scoring)
    assert.deepEqual(r.must_haves_passed, want.must_haves_passed)
    assert.equal(r.total_score, want.total_score)
    assert.equal(r.band, want.band)
  }
  assert.ok(out.results.some((r) => r.total_score !== r.fit_score))
})

test('stage 2: summaries only for the top S by total, others get the template', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m), io5({ summaryCount: 2 }))
  assert.equal(m.summaryCalls.length, 2)
  assert.ok(m.summaryCalls.every((c) => c.modelId === loadSettings({}).textModel))
  assert.deepEqual(out.results.slice(0, 2).map((r) => r.narrative), [summaryText, summaryText])
  for (const r of out.results.slice(2)) {
    assert.notEqual(r.narrative, summaryText)
    assert.match(r.narrative, /for this brief at/)
  }
  const s = out.record.find((p) => p.phase === 'summary')
  assert.equal(s?.calls, 2)
  assert.equal(s?.fallbacks, 0)
  assert.equal(s?.tokensIn, 400)
  assert.equal(s?.tokensOut, 120)
  for (const phase of ['embed_query', 'search', 'fit', 'score', 'summary']) {
    assert.ok(out.record.some((p) => p.phase === phase), phase)
  }
})

test('stage 2: a failed summary uses the template with a flag sentence', async () => {
  const m = fakeModel({ failSummary: true })
  const out = await runEngine(job5, stage2(m), io5({ summaryCount: 1 }))
  const top = out.results[0]
  assert.match(top.narrative, /for this brief at/)
  assert.match(top.narrative, /A written summary was not available/)
  assert.doesNotMatch(top.narrative, /MODEL-ERROR-TEXT/)
  assert.doesNotMatch(out.results[1].narrative, /A written summary was not available/)
  assert.equal(out.record.find((p) => p.phase === 'summary')?.fallbacks, 1)
})

test('stage 2: an empty summary counts as a summary fallback', async () => {
  const m = fakeModel({ emptySummary: true })
  const out = await runEngine(job5, stage2(m), io5({ summaryCount: 1 }))
  assert.match(out.results[0].narrative, /A written summary was not available/)
  assert.equal(out.record.find((p) => p.phase === 'summary')?.fallbacks, 1)
})

test('stage 2: the extracted hiring organization is excluded with the column value', async () => {
  const seen: string[] = []
  const e = createSemanticEngine({
    artifact, embed: async (t) => { seen.push(t); return [1, 0] },
    extraction: async () => ({
      extracted: { expertise: [], locations: [], languages: [], hiring_organization: 'Save the Children' },
      hiringOrganization: null,
    }),
  })
  await runEngine({ ...job, jdText: 'Water for Save the Children and UNICEF' }, e, makeIO(null))
  assert.deepEqual(seen, ['Water for and UNICEF'])
})

test('stage 2: extraction exclusions reach the embedded query', async () => {
  const seen: string[] = []
  const extraction = async (jdId: string): Promise<Extraction> => {
    assert.equal(jdId, 'jd5')
    return {
      extracted: {
        expertise: [{ name: 'Health systems', suggested: 'slight', mentions: 1 }],
        locations: [{ value: 'Addis Ababa, Ethiopia', mentions: 1 }],
        languages: [{ value: 'Amharic', mentions: 1 }],
        hiring_organization: null,
      },
      hiringOrganization: 'UNICEF',
    }
  }
  const e = stage2(fakeModel(), { embed: async (t) => { seen.push(t); return [1, 0] }, extraction })
  await runEngine({ ...job5, jdText: 'Health systems for UNICEF in Addis Ababa and Ethiopia, Amharic speaker' }, e, io5())
  assert.deepEqual(seen, ['Health systems for in and , speaker'])
})

test('stage 2: extraction also applies without a text model, and a null extraction is fine', async () => {
  const seen: string[] = []
  const e = createSemanticEngine({
    artifact, embed: async (t) => { seen.push(t); return [1, 0] },
    extraction: async () => ({ extracted: null, hiringOrganization: 'World Bank' }),
  })
  await runEngine({ ...job, jdText: 'Water for the World Bank' }, e, makeIO(null))
  assert.deepEqual(seen, ['Water for the'])
})

test('stage 2: a pool id without scoring data becomes profile_missing', async () => {
  const m = fakeModel()
  const extra: IndexArtifact = {
    ...art5,
    fragments: [...art5.fragments, { fragmentId: 'zz#bio#0', profileId: 'zz', type: 'bio', text: 'EV-zz', vector: [1, 0] }],
  }
  const out = await runEngine({ ...job5, poolIds: [...ids5, 'zz'] }, stage2(m, { artifact: extra }), io5())
  assert.deepEqual(out.fallbacks, [{ profileId: 'zz', reason: 'profile_missing' }])
  assert.equal(out.state, 'PARTIAL')
  assert.ok(!out.results.some((r) => r.profile_id === 'zz'))
  assert.equal(m.fitCalls.length, 5)
})

test('stage 2: with the fit cap reached, candidates keep their result when lower similarity candidates are added', async () => {
  // p1 and p2 are inside fitCap 2 and p3 is beyond it in both pools; p4 and p5 rank lower by similarity.
  const small = await runEngine({ ...job5, poolIds: ['p1', 'p2', 'p3'] }, stage2(fakeModel()), io5({ fitCap: 2, summaryCount: 10 }))
  const big = await runEngine(job5, stage2(fakeModel()), io5({ fitCap: 2, summaryCount: 10 }))
  for (const id of ['p1', 'p2', 'p3']) {
    const a = small.results.find((r) => r.profile_id === id) as JdMatchResult
    const b = big.results.find((r) => r.profile_id === id) as JdMatchResult
    assert.deepEqual({ ...a, rank: 0 }, { ...b, rank: 0 })
  }
  assert.ok((small.results.find((r) => r.profile_id === 'p3') as JdMatchResult).fit_score <= 49)
})

/** Runs the job once with a store that fails on write number failAt, and returns what was saved. */
async function crashAt(failAt: number, s: Partial<ReturnType<typeof loadSettings>>, m: FakeModel): Promise<JdMatchResult[]> {
  const saved: JdMatchResult[] = []
  const io = { ...io5(s), saveCheckpoint: async (r: JdMatchResult) => {
    if (saved.length + 1 === failAt) throw new Error('store down')
    saved.push(r)
  } }
  await assert.rejects(runEngine(job5, stage2(m), io), /store down/)
  return saved
}

const cleanRun = async (s: Partial<ReturnType<typeof loadSettings>>) => runEngine(job5, stage2(fakeModel()), io5(s))

test('stage 2: each candidate is checkpointed once, in rank order, summarized ones first', async () => {
  const saved: JdMatchResult[] = []
  const io = { ...io5({ summaryCount: 2 }), saveCheckpoint: async (r: JdMatchResult) => { saved.push(r) } }
  const out = await runEngine(job5, stage2(fakeModel()), io)
  assert.deepEqual(saved.map((r) => r.profile_id), out.results.map((r) => r.profile_id))
  assert.deepEqual(saved.slice(0, 2).map((r) => r.narrative), [summaryText, summaryText])
})

test('stage 2: a crash after scoring (before any checkpoint) still gets the summaries on resume', async () => {
  const s = { fitCap: 3, summaryCount: 2 }
  const saved = await crashAt(1, s, fakeModel())
  assert.equal(saved.length, 0)
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m), io5(s, saved))
  assert.equal(m.summaryCalls.length, 2)
  assert.ok(m.fitCalls.length <= 3)
  assert.deepEqual(out.results, (await cleanRun(s)).results)
})

test('stage 2: a crash part way through the checkpoints resumes with the same Fit set and the true top S summaries', async () => {
  const s = { fitCap: 3, summaryCount: 3 }
  const first = fakeModel()
  const saved = await crashAt(3, s, first)
  assert.equal(saved.length, 2)
  assert.equal(first.fitCalls.length, 3)
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m), io5(s, saved))
  // Only the in-cap candidates not yet saved are assessed again, and one summary place is left.
  const inCap = new Set(['p1', 'p2', 'p3'])
  const savedIds = new Set(saved.map((r) => r.profile_id))
  const called = m.fitCalls.map((c) => ids5.find((p) => c.user.includes(`EV-${p}`)) as string)
  assert.ok(called.every((id) => inCap.has(id) && !savedIds.has(id)))
  assert.equal(called.length, [...inCap].filter((id) => !savedIds.has(id)).length)
  assert.equal(m.summaryCalls.length, 1)
  const clean = await cleanRun(s)
  assert.deepEqual(out.results, clean.results)
  assert.deepEqual(out.results.slice(0, 3).map((r) => r.narrative), [summaryText, summaryText, summaryText])
})

test('stage 2: a scoring data read that fails before any Fit call leaves nothing saved, and the retry matches a clean run', async () => {
  const s = { fitCap: 2, summaryCount: 2 }
  let calls = 0
  const flaky = async (ids: string[]): Promise<ScoringData> => {
    if (calls++ === 0) throw new Error('scoring source down')
    return scoringData(ids)
  }
  await assert.rejects(runEngine(job5, stage2(fakeModel(), { scoringData: flaky }), io5(s)), /scoring source down/)
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m, { scoringData: flaky }), io5(s))
  assert.ok(m.fitCalls.length <= 2)
  assert.deepEqual(out.results, (await cleanRun(s)).results)
})

test('stage 2: done candidates keep their place in the fit cap and use up summary places', async () => {
  // As left by an earlier run: p1 and p2 done. With fitCap 2 nothing is left to assess.
  const clean = await cleanRun({ fitCap: 2, summaryCount: 3 })
  const existing = clean.results.filter((r) => ['p1', 'p2'].includes(r.profile_id)).map((r) => ({ ...r, rank: 0 }))
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 2, summaryCount: 3 }, existing))
  assert.equal(m.fitCalls.length, 0)
  assert.equal(m.summaryCalls.length, 1)
  const byId = new Map(out.results.map((r) => [r.profile_id, r]))
  for (const id of ['p3', 'p4', 'p5']) assert.ok((byId.get(id) as JdMatchResult).fit_score <= 49)
  assert.deepEqual(out.results, clean.results)
})

test('stage 2: a candidate whose scoring throws becomes score_failed and the job continues', async () => {
  const broken = async (ids: string[]): Promise<ScoringData> => {
    const d = await scoringData(ids)
    return {
      ...d,
      // A malformed row: reading the name throws, as a bad shape would inside the app functions.
      candidates: d.candidates.map((c) => (c.profile.id === 'p2'
        ? { ...c, profile: Object.defineProperty({ ...c.profile }, 'name', { get() { throw new Error('bad row') } }) }
        : c)),
    }
  }
  const out = await runEngine(job5, stage2(fakeModel(), { scoringData: broken }), io5())
  assert.deepEqual(out.fallbacks, [{ profileId: 'p2', reason: 'score_failed' }])
  assert.equal(out.state, 'PARTIAL')
  assert.deepEqual(out.results.map((r) => r.profile_id).sort(), ['p1', 'p3', 'p4', 'p5'])
})

test('stage 2: nothing is logged with profile, fragment or model text', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(String(s)) }
  try {
    await runEngine(job5, stage2(fakeModel({ failFit: ['p3'] })), io5())
  } finally {
    console.log = orig
  }
  for (const l of lines) assert.doesNotMatch(l, /EV-|MODEL-ERROR-TEXT|Name p|s0 s1/)
})

test('stage 2: modelIds report the fit and text models of the job that ran, not the engine options', async () => {
  const m = fakeModel()
  const e = stage2(m, { fitModelId: 'worker-fit', textModelId: 'worker-text' })
  await runEngine(job5, e, io5({ fitModel: 'job-fit', textModel: 'job-text' }))
  assert.ok(m.fitCalls.length > 0 && m.fitCalls.every((c) => c.modelId === 'job-fit'))
  assert.ok(m.summaryCalls.length > 0 && m.summaryCalls.every((c) => c.modelId === 'job-text'))
  assert.ok(m.componentsCalls.length > 0 && m.componentsCalls.every((c) => c.modelId === 'job-fit'))
  assert.deepEqual(e.modelIds, { embed: 'fake-embed-1', fit: 'job-fit', text: 'job-text', index: 'idx-1' })
})

// The run deadline. Fit stops 75 seconds before deadlineAt and summaries 45 seconds before it (20 seconds
// to save plus one 25 second request timeout, and 30 seconds of window for the summaries).

const throttle = () => Object.assign(new Error('MODEL-ERROR-TEXT'), { name: 'ThrottlingException' })

test('stage 2 deadline: no Fit call starts at the Fit stop, the estimates keep their own note and the summaries still run', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m, { now: () => 0 }), { ...io5(), deadlineAt: 75_000 })
  assert.equal(out.state, 'DONE')
  assert.equal(m.fitCalls.length, 0)
  assert.equal(m.summaryCalls.length, 2)
  for (const r of out.results) {
    assert.match(r.narrative, /not reached before the time limit/)
    assert.doesNotMatch(r.narrative, /in-depth assessment of this profile failed/)
  }
  const p2 = out.results.find((r) => r.profile_id === 'p2') as JdMatchResult
  assert.equal(p2.fit_score, Math.round(100 * Math.cos(0.2)))
  const fit = out.record.find((p) => p.phase === 'fit')
  assert.equal(fit?.calls, 0)
  assert.equal(fit?.skipped, 5)
  assert.equal(fit?.fallbacks, 0)
  assert.equal(out.record.find((p) => p.phase === 'fit_deadline_hit')?.skipped, 5)
})

test('stage 2 deadline: a run past the summary stop uses the template text and counts the skipped summaries', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m, { now: () => 100_000 }), { ...io5(), deadlineAt: 100_000 })
  assert.equal(out.state, 'DONE')
  assert.equal(m.fitCalls.length, 0)
  assert.equal(m.summaryCalls.length, 0)
  const summary = out.record.find((p) => p.phase === 'summary')
  assert.equal(summary?.skipped, 2)
  assert.equal(summary?.fallbacks, 2)
  for (const r of out.results.filter((x) => x.rank <= 2)) assert.match(r.narrative, /this is the standard summary/)
  assert.equal(out.results.length, 5)
})

test('stage 2 deadline: Fit stops part way, the rest keep a flagged estimate and the summaries still run', async () => {
  let t = 0
  const base = fakeModel()
  const model: TextModel = async (req) => {
    const out = await base.model(req)
    if (isFitCall(req)) t += 10_000
    return out
  }
  const out = await runEngine(job5, stage2({ ...base, model }, { now: () => t }), { ...io5({ parallelCalls: 1 }), deadlineAt: 100_000 })
  assert.equal(base.fitCalls.length, 3)
  assert.equal(base.summaryCalls.length, 2)
  const note = /not reached before the time limit/
  for (const id of ['p1', 'p2', 'p3']) assert.doesNotMatch((out.results.find((r) => r.profile_id === id) as JdMatchResult).narrative, note)
  for (const id of ['p4', 'p5']) assert.match((out.results.find((r) => r.profile_id === id) as JdMatchResult).narrative, note)
  const fit = out.record.find((p) => p.phase === 'fit')
  assert.equal(fit?.calls, 3)
  assert.equal(fit?.skipped, 2)
  assert.equal(out.state, 'DONE')
})

test('stage 2 deadline: reaching the deadline while waiting to retry skips the candidate instead of failing the job', async () => {
  let t = 0
  const model: TextModel = async () => { throw throttle() }
  const out = await runEngine(
    job5,
    stage2({ ...fakeModel(), model }, { now: () => t, callOptions: { sleep: async () => { t += 60_000 } } }),
    { ...io5({ parallelCalls: 1, summaryCount: 0 }), deadlineAt: 200_000 },
  )
  assert.equal(out.state, 'DONE')
  const fit = out.record.find((p) => p.phase === 'fit')
  assert.equal(fit?.skipped, 5)
  assert.equal(fit?.calls, 0)
  assert.equal(fit?.throttles, 3)
  assert.equal(fit?.retries, 3)
  assert.equal(out.record.filter((p) => p.phase === 'fit_fallback').length, 0)
})

test('stage 2 deadline: without a deadline nothing is skipped', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m, { now: () => Number.MAX_SAFE_INTEGER }), io5())
  assert.equal(m.fitCalls.length, 5)
  assert.equal(out.record.find((p) => p.phase === 'fit')?.skipped, 0)
  assert.equal(out.record.find((p) => p.phase === 'fit_deadline_hit'), undefined)
})

test('stage 2: throttles and retries are counted on the fit record and the job still ends DONE', async () => {
  const base = fakeModel()
  const seen = new Set<string>()
  const model: TextModel = async (req) => {
    if (isFitCall(req)) {
      const id = profileOf(req)
      if (!seen.has(id)) {
        seen.add(id)
        throw throttle()
      }
    }
    return base.model(req)
  }
  const out = await runEngine(job5, stage2({ ...base, model }, { callOptions: { sleep: async () => {} } }), io5({ summaryCount: 0 }))
  assert.equal(out.state, 'DONE')
  const fit = out.record.find((p) => p.phase === 'fit')
  assert.equal(fit?.calls, 5)
  assert.equal(fit?.throttles, 5)
  assert.equal(fit?.retries, 5)
  assert.equal(fit?.fallbacks, 0)
  assert.equal(fit?.skipped, 0)
})

/** Every Fit call fails with the error from makeErr (or, with a reply, returns it); summaries are not reached. */
function failingFit(makeErr: (id: string) => Error | { text: string; inputTokens: number; outputTokens: number; stopReason?: string }): FakeModel {
  const base = fakeModel()
  const model: TextModel = async (req) => {
    if (!isFitCall(req)) return base.model(req)
    base.fitCalls.push(req)
    const out = makeErr(profileOf(req))
    if (out instanceof Error) throw out
    return out
  }
  return { ...base, model }
}

const named = (name: string, message = 'MODEL-ERROR-TEXT'): Error => Object.assign(new Error(message), { name })

test('stage 2: every Fit call failing with a configuration error stops the job with fit_model_unavailable', async () => {
  const cases: [string, () => Error | { text: string; inputTokens: number; outputTokens: number; stopReason?: string }][] = [
    ['AccessDenied', () => named('AccessDenied')],
    ['AccessDeniedException', () => named('AccessDeniedException')],
    ['ValidationException', () => named('ValidationException')],
    ['ResourceNotFoundException', () => named('ResourceNotFoundException')],
    ['not available message', () => named('Error', 'The model is not available for this account. MODEL-ERROR-TEXT')],
    ['every reply truncated', () => ({ text: '{"fit":', inputTokens: 5, outputTokens: 400, stopReason: 'max_tokens' })],
  ]
  for (const [label, make] of cases) {
    const m = failingFit(make)
    await assert.rejects(runEngine(job5, stage2(m), io5()), (e: unknown) => {
      assert.ok(e instanceof TerminalError, label)
      assert.equal(e.code, 'fit_model_unavailable', label)
      return true
    })
    assert.equal(m.fitCalls.length, 5, label)
    assert.equal(m.summaryCalls.length, 0, label)
  }
})

test('stage 2: one configuration error among other failures is enough for fit_model_unavailable', async () => {
  const m = failingFit((id) => (id === 'p4' ? named('ValidationException') : new Error('boom')))
  await assert.rejects(runEngine(job5, stage2(m), io5()), (e) => e instanceof TerminalError && e.code === 'fit_model_unavailable')
})

test('stage 2: every Fit call failing with other errors throws a retryable fit_all_failed', async () => {
  for (const make of [
    () => new Error('boom'),
    (id: string) => (id === 'p1' ? named('Error', 'fit_output_truncated') : new Error('boom')),
  ]) {
    const m = failingFit(make)
    await assert.rejects(runEngine(job5, stage2(m), io5()), (e: unknown) => {
      assert.ok(!(e instanceof TerminalError))
      assert.equal((e as Error).message, 'fit_all_failed')
      return true
    })
  }
  // Truncation on some calls only, with the others failing otherwise, is not a configuration problem.
  const mixed = failingFit((id) => (id === 'p1'
    ? { text: '', inputTokens: 1, outputTokens: 1, stopReason: 'max_tokens' }
    : new Error('boom')))
  await assert.rejects(runEngine(job5, stage2(mixed), io5()), (e) => !(e instanceof TerminalError) && (e as Error).message === 'fit_all_failed')
})

test('stage 2: with no Fit call attempted, nothing is thrown', async () => {
  const m = failingFit(() => named('AccessDeniedException'))
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 0 }))
  assert.equal(m.fitCalls.length, 0)
  assert.equal(out.state, 'DONE')
})

test('stage 2: each failed Fit call logs its error name and the job id, never the message', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(String(s)) }
  try {
    const m = failingFit((id) => (id === 'p2' ? named('ThrottlingException') : named('ValidationException')))
    await assert.rejects(runEngine(job5, stage2(m, { callOptions: { retries: 0 } }), io5()))
    const partial = fakeModel({ failFit: ['p3'] })
    await runEngine(job5, stage2(partial), io5())
  } finally {
    console.log = orig
  }
  const failed = lines.map((l) => JSON.parse(l)).filter((l) => l.event === 'fit_call_failed')
  assert.equal(failed.length, 6)
  assert.ok(failed.every((l) => l.jobId === 'j5'))
  assert.deepEqual(failed.map((l) => l.errorName).sort(), ['Error', 'ThrottlingException', ...Array(4).fill('ValidationException')].sort())
  for (const l of lines) assert.doesNotMatch(l, /MODEL-ERROR-TEXT|EV-/)
})

test('stage 2: a failed summary or components call logs its error name and the job id, never the message', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(String(s)) }
  try {
    const m = fakeModel({ failSummary: true, components: Object.fromEntries(ids5.map((id) => [id, 'fail' as const])) })
    await runEngine(job5, stage2(m), io5({ summaryCount: 2 }))
  } finally {
    console.log = orig
  }
  const events = lines.map((l) => JSON.parse(l))
  const summary = events.filter((l) => l.event === 'summary_call_failed')
  const components = events.filter((l) => l.event === 'components_call_failed')
  assert.equal(summary.length, 2)
  assert.ok(components.length >= 1)
  assert.ok([...summary, ...components].every((l) => l.jobId === 'j5' && l.errorName === 'Error'))
  for (const l of lines) assert.doesNotMatch(l, /MODEL-ERROR-TEXT|EV-/)
})

test('stage 2: an error that names a refused model is logged by its class name', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(String(s)) }
  try {
    const base = fakeModel()
    const refused: FakeModel = {
      ...base,
      model: async (req) => {
        if (isSummaryCall(req)) throw named('AccessDeniedException', 'User is not authorized to perform bedrock:InvokeModel on SECRET-ARN')
        return base.model(req)
      },
    }
    const out = await runEngine(job5, stage2(refused), io5({ summaryCount: 2 }))
    assert.equal(out.state, 'DONE')
    assert.equal(out.record.find((p) => p.phase === 'summary')?.fallbacks, 2)
  } finally {
    console.log = orig
  }
  const failed = lines.map((l) => JSON.parse(l)).filter((l) => l.event === 'summary_call_failed')
  assert.deepEqual(failed.map((l) => l.errorName), ['AccessDeniedException', 'AccessDeniedException'])
  for (const l of lines) assert.doesNotMatch(l, /SECRET-ARN/)
})

test('stage 2: tokens of truncated Fit and summary replies are counted in the phase records', async () => {
  const base = fakeModel()
  const model: TextModel = async (req) => {
    if (isFitCall(req) && req.user.includes('EV-p2')) {
      return { text: '{"fit":', inputTokens: 7, outputTokens: 400, stopReason: 'max_tokens' }
    }
    if (isSummaryCall(req)) return { text: summaryText, inputTokens: 11, outputTokens: 300, stopReason: 'max_tokens' }
    return base.model(req)
  }
  const out = await runEngine(job5, stage2({ ...base, model }), io5({ summaryCount: 2 }))
  const fit = out.record.find((p) => p.phase === 'fit')
  assert.equal(fit?.fallbacks, 1)
  assert.equal(fit?.tokensIn, 4 * 100 + 7)
  assert.equal(fit?.tokensOut, 4 * 10 + 400)
  const summary = out.record.find((p) => p.phase === 'summary')
  assert.equal(summary?.fallbacks, 2)
  assert.equal(summary?.tokensIn, 22)
  assert.equal(summary?.tokensOut, 600)
})

// Fit components: a separate components call for the top judged candidates. They explain Fit, so they
// ride on judged results only and never move a score.

const componentsRecord = (out: { record: PhaseRecord[] }) => out.record.find((p) => p.phase === 'components')

test('stage 2: a Fit reply never carries components, and COMPONENTS_COUNT 0 makes no components call', async () => {
  const base = fakeModel()
  // A Fit reply that tries to carry components: they are not read from it.
  const model: TextModel = async (req) => {
    if (!isFitCall(req)) return base.model(req)
    base.fitCalls.push(req)
    return { text: JSON.stringify({ fit: fitByProfile[profileOf(req)], fragmentIds: ['E1'], reason: 'ok', components: comps(1, 2, 3) }), inputTokens: 100, outputTokens: 10 }
  }
  const out = await runEngine(job5, stage2({ ...base, model }), io5({ componentsCount: 0 }))
  assert.equal(base.fitCalls.length, 5)
  assert.equal(base.componentsCalls.length, 0)
  assert.ok(out.results.every((r) => !('fit_components' in r)))
  assert.equal(componentsRecord(out)?.calls, 0)
  // A stored job from before the setting existed carries no value and gets the default.
  const old = fakeModel()
  await runEngine(job5, stage2(old), io5({ componentsCount: undefined }))
  assert.equal(old.componentsCalls.length, 5)
})

test('stage 2: the top componentsCount judged candidates in rank order get one components call each, on the evidence of their Fit call', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 4, componentsCount: 2, summaryCount: 0 }))
  const judged = out.results.filter((r) => ['p1', 'p2', 'p3', 'p4'].includes(r.profile_id)).map((r) => r.profile_id)
  const top = judged.slice(0, 2)
  assert.deepEqual(m.componentsCalls.map(profileOf).sort(), [...top].sort())
  for (const c of m.componentsCalls) {
    const fitCall = m.fitCalls.find((f) => profileOf(f) === profileOf(c)) as TextRequest
    // The same work description and the same fragments, so the components prompt starts with the Fit prompt.
    assert.ok(c.user.startsWith(fitCall.user + '\n\n<work_places>\n'))
    assert.equal(c.modelId, loadSettings({}).fitModel)
  }
  for (const r of out.results) {
    if (top.includes(r.profile_id)) assert.deepEqual(r.fit_components, defaultComps, r.profile_id)
    else assert.equal('fit_components' in r, false, r.profile_id)
  }
})

test('stage 2: estimates, candidates beyond the fit cap and failed Fit calls get no components call and no components', async () => {
  // Threshold 0.9 shortlists p1 to p3; fitCap 2 leaves p3 beyond the cap; p2's Fit fails; p4 and p5 are estimates.
  const m = fakeModel({ failFit: ['p2'] })
  const out = await runEngine(job5, stage2(m), io5({ threshold: 0.9, fitCap: 2, summaryCount: 0 }))
  assert.deepEqual(m.componentsCalls.map(profileOf), ['p1'])
  for (const r of out.results) {
    if (r.profile_id === 'p1') assert.deepEqual(r.fit_components, defaultComps)
    else assert.equal('fit_components' in r, false, r.profile_id)
  }
  assert.equal(componentsRecord(out)?.calls, 1)
})

test('stage 2: a failed or invalid components call leaves no components, counts a fallback, and the job still succeeds', async () => {
  const lines: string[] = []
  const orig = console.log
  console.log = (s: string) => { lines.push(String(s)) }
  let out
  let allFailed
  try {
    out = await runEngine(job5, stage2(fakeModel({ components: { p1: 'fail', p2: 'invalid' } })), io5({ fitCap: 3, summaryCount: 0 }))
    const fail = Object.fromEntries(ids5.map((id) => [id, 'fail' as const]))
    allFailed = await runEngine(job5, stage2(fakeModel({ components: fail })), io5())
  } finally {
    console.log = orig
  }
  assert.equal(out.state, 'DONE')
  const byId = new Map(out.results.map((r) => [r.profile_id, r]))
  assert.equal('fit_components' in (byId.get('p1') as JdMatchResult), false)
  assert.equal('fit_components' in (byId.get('p2') as JdMatchResult), false)
  assert.deepEqual(byId.get('p3')?.fit_components, defaultComps)
  const c = componentsRecord(out)
  assert.equal(c?.calls, 3)
  assert.equal(c?.fallbacks, 2)
  assert.equal(c?.componentsMissing, 2)
  // The invalid reply was asked twice; the thrown error carried no tokens.
  assert.equal(c?.tokensIn, 2 * 140 + 140)
  assert.equal(c?.tokensOut, 2 * 8 + 8)
  assert.equal(out.record.filter((p) => p.phase === 'fit_fallback').length, 0)
  assert.equal(allFailed.state, 'DONE')
  assert.ok(allFailed.results.every((r) => !('fit_components' in r)))
  assert.equal(componentsRecord(allFailed)?.fallbacks, 5)
  for (const l of lines) assert.doesNotMatch(l, /MODEL-ERROR-TEXT|EV-/)
})

test('stage 2: components never change fit, total, band, narrative or order', async () => {
  const withC = await runEngine(job5, stage2(fakeModel({ components: Object.fromEntries(ids5.map((id) => [id, comps(5, 95, null)])) })), io5())
  const off = await runEngine(job5, stage2(fakeModel()), io5({ componentsCount: 0 }))
  const failed = await runEngine(job5, stage2(fakeModel({ components: Object.fromEntries(ids5.map((id) => [id, 'fail' as const])) })), io5())
  const view = (rs: JdMatchResult[]) => rs.map((r) => [r.profile_id, r.rank, r.fit_score, r.total_score, r.band, r.narrative])
  assert.deepEqual(view(withC.results), view(off.results))
  assert.deepEqual(view(failed.results), view(off.results))
  assert.ok(withC.results.every((r) => r.fit_components !== undefined))
})

test('stage 2: the components record counts calls, tokens, missing and mismatched components, and the fit record does not', async () => {
  const m = fakeModel({
    fits: { p1: 70, p2: 90, p3: 80 },
    components: { p1: 'fail', p2: comps(30, 30, 30), p3: comps(75, 85, null) },
  })
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 3 }))
  const c = componentsRecord(out)
  assert.deepEqual(
    { calls: c?.calls, tokensIn: c?.tokensIn, tokensOut: c?.tokensOut, fallbacks: c?.fallbacks, skipped: c?.skipped, throttles: c?.throttles, retries: c?.retries },
    { calls: 3, tokensIn: 280, tokensOut: 16, fallbacks: 1, skipped: 0, throttles: 0, retries: 0 },
  )
  assert.equal(c?.componentsMissing, 1)
  assert.equal(c?.componentMismatch, 1)
  assert.ok(typeof c?.durationMs === 'number')
  const fit = out.record.find((p) => p.phase === 'fit')
  assert.equal(fit?.componentsMissing, undefined)
  assert.equal(fit?.componentMismatch, undefined)
})

test('stage 2: components that are all null are no mismatch, and a low Fit far below them is', async () => {
  const m = fakeModel({
    fits: { p1: 90, p2: 20 },
    components: { p1: comps(null, null, null), p2: comps(50, 60, null) },
  })
  // No work places, so regional_experience stays null.
  const out = await runEngine(job5, stage2(m, { extraction: placesExtraction([]) }), io5({ fitCap: 2 }))
  const c = componentsRecord(out)
  assert.equal(c?.componentsMissing, 0)
  assert.equal(c?.componentMismatch, 1)
  assert.deepEqual(out.results.find((r) => r.profile_id === 'p1')?.fit_components, comps(null, null, null))
})

test('stage 2: throttles and retries of the components calls are counted on the components record', async () => {
  const base = fakeModel()
  const seen = new Set<string>()
  const model: TextModel = async (req) => {
    if (isComponentsCall(req) && !seen.has(profileOf(req))) {
      seen.add(profileOf(req))
      throw throttle()
    }
    return base.model(req)
  }
  const out = await runEngine(job5, stage2({ ...base, model }, { callOptions: { sleep: async () => {} } }), io5({ fitCap: 2, summaryCount: 0 }))
  const c = componentsRecord(out)
  assert.equal(c?.calls, 2)
  assert.equal(c?.throttles, 2)
  assert.equal(c?.retries, 2)
  assert.equal(c?.fallbacks, 0)
  assert.equal(out.record.find((p) => p.phase === 'fit')?.throttles, 0)
  assert.ok(out.results.filter((r) => ['p1', 'p2'].includes(r.profile_id)).every((r) => r.fit_components !== undefined))
})

test('stage 2 deadline: candidates skipped at the deadline get no components call', async () => {
  const m = fakeModel()
  const out = await runEngine(job5, stage2(m, { now: () => 0 }), { ...io5(), deadlineAt: 75_000 })
  assert.equal(m.componentsCalls.length, 0)
  assert.ok(out.results.every((r) => !('fit_components' in r)))
  const c = componentsRecord(out)
  assert.equal(c?.calls, 0)
  assert.equal(c?.componentsMissing, 0)
  assert.equal(c?.componentMismatch, 0)
})

test('stage 2 deadline: the guard skips components calls once out of time, and the job still succeeds', async () => {
  // Deadline 100 s: Fit stops at 25 s and the components calls at 55 s. Every call takes 20 s.
  let t = 0
  const base = fakeModel()
  const model: TextModel = async (req) => {
    const out = await base.model(req)
    t += 20_000
    return out
  }
  const out = await runEngine(job5, stage2({ ...base, model }, { now: () => t }), { ...io5({ parallelCalls: 1, summaryCount: 0 }), deadlineAt: 100_000 })
  assert.equal(out.state, 'DONE')
  assert.deepEqual(base.fitCalls.map(profileOf), ['p1', 'p2'])
  // The first components call starts at 40 s; the second would start at 60 s, past the stop.
  assert.equal(base.componentsCalls.length, 1)
  const c = componentsRecord(out)
  assert.equal(c?.calls, 1)
  assert.equal(c?.skipped, 1)
  assert.equal(c?.fallbacks, 0)
  assert.equal(c?.componentsMissing, 0)
  assert.equal(out.results.filter((r) => r.fit_components !== undefined).length, 1)
})

test('stage 2: a resumed job counts only this run\'s components calls and keeps saved components', async () => {
  // p1 (Fit 90) gets components it disagrees with, so a count that included saved results would show it.
  const all = { ...Object.fromEntries(ids5.map((id) => [id, comps(60, 70, 80)])), p1: comps(30, 30, 30) }
  const first = await runEngine(job5, stage2(fakeModel({ components: all })), io5({ fitCap: 3 }))
  assert.equal(componentsRecord(first)?.componentMismatch, 1)
  const saved = { ...(first.results.find((r) => r.profile_id === 'p1') as JdMatchResult), rank: 0 }
  assert.equal(saved.fit_score, 90)
  assert.deepEqual(saved.fit_components, comps(30, 30, 30))
  const m = fakeModel({ components: all })
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 3 }, [saved]))
  // p1 is done, so only p2 and p3 of the fit cap are judged again, and only they get a components call.
  assert.equal(m.fitCalls.length, 2)
  assert.deepEqual(m.componentsCalls.map(profileOf).sort(), ['p2', 'p3'])
  const c = componentsRecord(out)
  assert.equal(c?.calls, 2)
  assert.equal(c?.componentsMissing, 0)
  assert.equal(c?.componentMismatch, 0)
  const byId = new Map(out.results.map((r) => [r.profile_id, r]))
  assert.deepEqual(byId.get('p1')?.fit_components, comps(30, 30, 30))
  for (const id of ['p2', 'p3']) assert.deepEqual(byId.get(id)?.fit_components, comps(60, 70, 80))
  for (const id of ['p4', 'p5']) assert.equal('fit_components' in (byId.get(id) as JdMatchResult), false, id)
})

test('stage 2: Fit exactly COMPONENT_MISMATCH_POINTS above the highest component is no mismatch, one point more is', async () => {
  const m = fakeModel({
    fits: { p1: 80, p2: 81 },
    components: { p1: comps(55, null, null), p2: comps(55, null, null) },
  })
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 2 }))
  const c = componentsRecord(out)
  assert.equal(c?.calls, 2)
  assert.equal(c?.componentMismatch, 1)
})

test('stage 2: on resume, done candidates use up components places', async () => {
  const fits = { p1: 90, p2: 80, p3: 40 }
  const first = await runEngine(job5, stage2(fakeModel({ fits })), io5({ fitCap: 3, componentsCount: 2 }))
  const saved = { ...(first.results.find((r) => r.profile_id === 'p1') as JdMatchResult), rank: 0 }
  assert.equal(first.results[0].profile_id, 'p1')
  const m = fakeModel({ fits })
  const out = await runEngine(job5, stage2(m), io5({ fitCap: 3, componentsCount: 2 }, [saved]))
  // p2 and p3 are judged again, but p1 used one of the two places, so only the higher ranked p2 gets a call.
  assert.equal(m.fitCalls.length, 2)
  assert.deepEqual(m.componentsCalls.map(profileOf), ['p2'])
  assert.equal(componentsRecord(out)?.calls, 1)
  const byId = new Map(out.results.map((r) => [r.profile_id, r]))
  assert.ok((byId.get('p2') as JdMatchResult).rank < (byId.get('p3') as JdMatchResult).rank)
  assert.equal('fit_components' in (byId.get('p3') as JdMatchResult), false)
})

// Regional experience is judged only against the places the job description names (the stored
// extraction's locations), which reach the components call only and never Fit.

const workPlacesIn = (req: TextRequest): unknown => {
  const m = req.user.match(/<work_places>\n([\s\S]*)\n<\/work_places>$/)
  assert.ok(m, 'work_places block')
  return JSON.parse(m![1])
}

test('workPlacesFromExtraction: the extraction locations only, trimmed and de-duplicated, whole "City, Country" values', () => {
  const extraction: Extraction = {
    extracted: {
      expertise: [],
      locations: [
        { value: ' Addis Ababa, Ethiopia ', mentions: 2 }, { value: 'ethiopia', mentions: 1 }, { value: 'Ethiopia', mentions: 1 },
        { value: '  ', mentions: 1 }, { value: 7, mentions: 1 } as unknown as { value: string; mentions: number }, null as unknown as { value: string; mentions: number },
      ],
      languages: [{ value: 'Amharic', mentions: 1 }],
      hiring_organization: 'UNICEF',
    },
    hiringOrganization: 'UNICEF',
  }
  assert.deepEqual(workPlacesFromExtraction(extraction), ['Addis Ababa, Ethiopia', 'ethiopia'])
  assert.deepEqual(workPlacesFromExtraction(null), [])
  assert.deepEqual(workPlacesFromExtraction(undefined), [])
  assert.deepEqual(workPlacesFromExtraction({ extracted: null, hiringOrganization: 'UNICEF' }), [])
  assert.deepEqual(workPlacesFromExtraction({ extracted: { locations: 'Kenya' } as unknown as Extraction['extracted'], hiringOrganization: null }), [])
})

test('stage 2: with no work places, regional_experience is null even when the model replied a number', async () => {
  const reply = Object.fromEntries(ids5.map((id) => [id, comps(70, 75, 90)]))
  for (const extraction of [placesExtraction([]), async (): Promise<Extraction> => ({ extracted: null, hiringOrganization: null }), undefined]) {
    const m = fakeModel({ components: reply })
    const out = await runEngine(job5, stage2(m, { extraction }), io5({ fitCap: 2 }))
    assert.equal(m.componentsCalls.length, 2)
    for (const c of m.componentsCalls) assert.deepEqual(workPlacesIn(c), [])
    for (const r of out.results.filter((x) => x.fit_components)) assert.deepEqual(r.fit_components, comps(70, 75, null))
  }
})

test('stage 2: with work places, a null regional_experience reply is stored as 0 and the other parts are kept', async () => {
  const m = fakeModel({ components: Object.fromEntries(ids5.map((id) => [id, comps(70, null, null)])) })
  const out = await runEngine(job5, stage2(m, { extraction: placesExtraction(['Ethiopia']) }), io5({ fitCap: 2 }))
  const judged = out.results.filter((r) => r.fit_components)
  assert.equal(judged.length, 2)
  for (const r of judged) assert.deepEqual(r.fit_components, comps(70, null, 0))
  // Without work places the same reply stays null.
  const none = await runEngine(job5, stage2(fakeModel({ components: Object.fromEntries(ids5.map((id) => [id, comps(70, null, null)])) }), { extraction: placesExtraction([]) }), io5({ fitCap: 2 }))
  for (const r of none.results.filter((x) => x.fit_components)) assert.deepEqual(r.fit_components, comps(70, null, null))
})

test('stage 2: with work places, the regional_experience reply is kept and the places reach the components call', async () => {
  const m = fakeModel({ components: Object.fromEntries(ids5.map((id) => [id, comps(70, 75, 90)])) })
  const out = await runEngine(job5, stage2(m, { extraction: placesExtraction(['Kenya', 'Nairobi, Kenya']) }), io5({ fitCap: 2 }))
  assert.equal(m.componentsCalls.length, 2)
  for (const c of m.componentsCalls) assert.deepEqual(workPlacesIn(c), ['Kenya', 'Nairobi, Kenya'])
  const judged = out.results.filter((r) => r.fit_components)
  assert.equal(judged.length, 2)
  for (const r of judged) assert.deepEqual(r.fit_components, comps(70, 75, 90))
})

test('stage 2: a regional score of 80 or more without support in the evidence is set to 0, counted, and costs one more call', async () => {
  const all = Object.fromEntries(ids5.map((id) => [id, comps(70, 75, 95)]))
  const m = fakeModel({ components: all, noQuote: ['p1'] })
  const out = await runEngine(job5, stage2(m, { extraction: placesExtraction(['Kenya']) }), io5({ fitCap: 2, summaryCount: 0 }))
  const byId = (id: string) => out.results.find((r) => r.profile_id === id)?.fit_components
  assert.deepEqual(byId('p1'), comps(70, 75, 0))
  assert.deepEqual(byId('p2'), comps(70, 75, 95))
  assert.deepEqual(m.componentsCalls.map(profileOf).sort(), ['p1', 'p1', 'p2'])
  const c = componentsRecord(out)
  assert.equal(c?.regionalLowered, 1)
  assert.equal(c?.calls, 2)
  assert.equal(c?.componentsMissing, 0)
  // No quote text reaches the record or the result.
  assert.ok(!JSON.stringify(out.record).includes('EV-p1') && !JSON.stringify(out.results).includes('EV-p1'))
  // With every quote present nothing is lowered, and with no places the guard does not apply.
  const ok = await runEngine(job5, stage2(fakeModel({ components: all }), { extraction: placesExtraction(['Kenya']) }), io5({ fitCap: 2, summaryCount: 0 }))
  assert.equal(componentsRecord(ok)?.regionalLowered, 0)
  const none = fakeModel({ components: all, noQuote: ['p1', 'p2'] })
  const noPlaces = await runEngine(job5, stage2(none, { extraction: placesExtraction([]) }), io5({ fitCap: 2, summaryCount: 0 }))
  assert.equal(none.componentsCalls.length, 2)
  assert.equal(componentsRecord(noPlaces)?.regionalLowered, 0)
})

test('stage 2: the mismatch count uses regional_experience after it is set to null', async () => {
  // Fit 90 with components 60, 60, 100: no mismatch while 100 counts, a mismatch once it is null.
  const opts = { fits: { p1: 90 }, components: { p1: comps(60, 60, 100) } }
  const kept = await runEngine(job5, stage2(fakeModel(opts)), io5({ fitCap: 1 }))
  assert.equal(componentsRecord(kept)?.componentMismatch, 0)
  const nulled = await runEngine(job5, stage2(fakeModel(opts), { extraction: placesExtraction([]) }), io5({ fitCap: 1 }))
  assert.equal(componentsRecord(nulled)?.componentMismatch, 1)
})

test('stage 2: no work place reaches a Fit call, the Fit calls are the same with or without places, and manager location rows never become work places', async () => {
  const manager = [...reqs, { id: 'r9', kind: 'location', level: 'slight', source: 'manual', value: { values: ['Nairobi', 'Mombasa, Kenya'] } }] as unknown as Requirement[]
  const withPlaces = fakeModel()
  await runEngine({ ...job5, requirements: manager }, stage2(withPlaces, { extraction: placesExtraction(['Ethiopia', 'Addis Ababa, Ethiopia']) }), io5())
  const without = fakeModel()
  await runEngine({ ...job5, requirements: manager }, stage2(without, { extraction: placesExtraction([]) }), io5())
  assert.equal(withPlaces.fitCalls.length, 5)
  assert.deepEqual(withPlaces.fitCalls, without.fitCalls)
  for (const f of withPlaces.fitCalls) {
    for (const place of ['Ethiopia', 'Addis', 'Nairobi', 'Mombasa', 'work_places']) assert.ok(!(f.system + f.user).includes(place), place)
    const fragments = [{ fragmentId: 'x', type: 'portfolio', text: `EV-${profileOf(f)}` }]
    assert.equal(f.user, buildFitPrompt({ jdQuery: job5.jdText as string, fragments }).user)
  }
  for (const c of withPlaces.componentsCalls) {
    assert.deepEqual(workPlacesIn(c), ['Ethiopia', 'Addis Ababa, Ethiopia'])
    assert.ok(!c.user.includes('Nairobi') && !c.user.includes('Mombasa'))
  }
  for (const c of without.componentsCalls) assert.deepEqual(workPlacesIn(c), [])
})

// ---- Fit reads the whole profile -----------------------------------------------------

const vecAt = (angle: number): number[] => [Math.cos(angle), Math.sin(angle)]
const wFrag = (profileId: string, type: string, n: number, text: string, angle: number) =>
  ({ fragmentId: `${profileId}#${type}#${n}`, profileId, type, text, vector: vecAt(angle) })
// w1 has 7 fragments; the tagline and the bio are the least similar to the query [1, 0], so the top 5 leave them out.
const w1Frags = [
  wFrag('w1', 'tagline', 0, 'W1-TAGLINE', 1.2),
  wFrag('w1', 'bio', 0, 'W1-BIO', 1.1),
  wFrag('w1', 'portfolio', 0, 'W1-PORT-0', 0.1),
  wFrag('w1', 'portfolio', 1, 'W1-PORT-1', 0.2),
  wFrag('w1', 'work_history', 0, 'W1-WORK', 0.3),
  wFrag('w1', 'education', 0, 'W1-EDU', 0.4),
  wFrag('w1', 'credential', 0, 'W1-CRED', 0.5),
]
const w2Frags = [wFrag('w2', 'portfolio', 0, 'W2-PORT', 0.2), wFrag('w2', 'bio', 0, 'W2-BIO', 0.6)]
// w3 has five fragments of 5,000 characters or more, 25,000 once each is cut: over the Fit evidence budget of
// 20,000, so the least similar one is dropped.
const w3Frags = [
  wFrag('w3', 'portfolio', 0, 'W3-NEAR' + 'x'.repeat(5_000), 0.1),
  wFrag('w3', 'portfolio', 1, 'W3-FAR' + 'x'.repeat(5_000), 0.9),
  wFrag('w3', 'portfolio', 2, 'W3-MID-A' + 'x'.repeat(5_000), 0.2),
  wFrag('w3', 'portfolio', 3, 'W3-MID-B' + 'x'.repeat(5_000), 0.3),
  wFrag('w3', 'portfolio', 4, 'W3-MID-C' + 'x'.repeat(5_000), 0.4),
]
const artW: IndexArtifact = { modelVersion: 'fake-embed-1', indexVersion: 'idx-w', dimensions: 2, fragments: [...w1Frags, ...w2Frags, ...w3Frags] }
const scoringDataW = async (ids: string[]): Promise<ScoringData> => ({
  candidates: ids.map((id) => ({ profile: profile({ id, handle: id, name: `Name ${id}` }), portfolio: [] }) as CandidateInput),
  expertise: expertiseIdx,
  orgs: orgIdx,
  missing: [],
})
const engineW = (m: FakeModel) => createSemanticEngine({ artifact: artW, embed, textModel: m.model, scoringData: scoringDataW, extraction: placesExtraction(['Kenya']) })
const jobW = (id: string, poolIds: string[]): RankJob => ({ jobId: id, jobDescriptionId: `jd-${id}`, requirements: reqs, poolIds, jdText: 'Health systems evaluation' })
const wCalls = (tag: string) => (calls: TextRequest[]) => calls.filter((c) => c.user.includes(tag))
const textsOf = (all: { text: string }[]) => all.map((f) => f.text)

test('stage 2: the Fit prompt of a candidate holds every fragment of the profile in the profile order, and none of another candidate', async () => {
  const m = fakeModel()
  await runEngine(jobW('w-all', ['w1', 'w2']), engineW(m), io5({ fitVersion: 'v3' }))
  const w1 = wCalls('W1-')(m.fitCalls)
  assert.equal(w1.length, 1)
  const evidence = JSON.parse((w1[0].user.match(/<evidence>\n([\s\S]*)\n<\/evidence>/) as RegExpMatchArray)[1])
  assert.deepEqual(textsOf(evidence), ['W1-TAGLINE', 'W1-BIO', 'W1-PORT-0', 'W1-PORT-1', 'W1-WORK', 'W1-EDU', 'W1-CRED'])
  assert.deepEqual(evidence.map((e: { label: string }) => e.label), ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7'])
  assert.ok(!w1[0].user.includes('W2-'))
  const w2 = wCalls('W2-')(m.fitCalls)
  assert.deepEqual(textsOf(JSON.parse((w2[0].user.match(/<evidence>\n([\s\S]*)\n<\/evidence>/) as RegExpMatchArray)[1])), ['W2-BIO', 'W2-PORT'])
  assert.ok(!w2[0].user.includes('W1-'))
})

test('stage 2: the Fit prompt of a candidate is byte identical when the same job is ranked over two different pools', async () => {
  const a = fakeModel()
  const b = fakeModel()
  await runEngine(jobW('w-pool-a', ['w1', 'w2']), engineW(a), io5())
  await runEngine(jobW('w-pool-b', ['w3', 'w1']), engineW(b), io5())
  const fitA = wCalls('W1-')(a.fitCalls)
  const fitB = wCalls('W1-')(b.fitCalls)
  assert.equal(fitA.length, 1)
  assert.equal(fitB.length, 1)
  assert.deepEqual({ system: fitA[0].system, user: fitA[0].user }, { system: fitB[0].system, user: fitB[0].user })
})

test('stage 2: the components and summary prompts still carry only the top 5 fragments', async () => {
  const m = fakeModel()
  await runEngine(jobW('w-top', ['w1']), engineW(m), io5({ summaryCount: 1, fitVersion: 'v3' }))
  const parts = wCalls('W1-')(m.componentsCalls)
  const sums = wCalls('W1-')(m.summaryCalls)
  assert.equal(parts.length, 1)
  assert.equal(sums.length, 1)
  for (const c of [parts[0], sums[0]]) {
    for (const t of ['W1-PORT-0', 'W1-PORT-1', 'W1-WORK', 'W1-EDU', 'W1-CRED']) assert.ok(c.user.includes(t), t)
    for (const t of ['W1-TAGLINE', 'W1-BIO']) assert.ok(!c.user.includes(t), t)
  }
  const fit = wCalls('W1-')(m.fitCalls)[0]
  assert.ok(fit.user.includes('W1-TAGLINE') && fit.user.includes('W1-BIO'))
})

test('stage 2: the fit record counts the candidates whose evidence was trimmed', async () => {
  const none = await runEngine(jobW('w-trim-0', ['w1', 'w2']), engineW(fakeModel()), io5({ fitVersion: 'v3' }))
  assert.equal(none.record.find((p) => p.phase === 'fit')?.evidenceTrimmed, 0)
  const m = fakeModel()
  const one = await runEngine(jobW('w-trim-1', ['w1', 'w3']), engineW(m), io5({ fitVersion: 'v3' }))
  assert.equal(one.record.find((p) => p.phase === 'fit')?.evidenceTrimmed, 1)
  const w3 = wCalls('W3-')(m.fitCalls)[0]
  assert.ok(w3.user.includes('W3-NEAR') && !w3.user.includes('W3-FAR'))
})

test('stage 2: with the default Fit version the Fit prompt is the earlier one and carries only the top fragments', async () => {
  const m = fakeModel()
  const e = engineW(m)
  await runEngine(jobW('w-v2', ['w1']), e, io5())
  const fit = wCalls('W1-')(m.fitCalls)[0]
  assert.ok(fit.system.includes('where 0 means no relevant capability'))
  for (const t of ['W1-PORT-0', 'W1-WORK']) assert.ok(fit.user.includes(t), t)
  for (const t of ['W1-TAGLINE', 'W1-BIO']) assert.ok(!fit.user.includes(t), t)
  assert.ok(e.promptVersion.startsWith('fit-v2+'))
})

test('stage 2: with Fit version v3 the prompt is the fixed ranges one and the prompt version says so', async () => {
  const m = fakeModel()
  const e = engineW(m)
  await runEngine(jobW('w-v3', ['w1']), e, io5({ fitVersion: 'v3' }))
  const fit = wCalls('W1-')(m.fitCalls)[0]
  assert.ok(fit.system.includes('90 to 100'))
  assert.ok(e.promptVersion.startsWith('fit-v3+'))
})
