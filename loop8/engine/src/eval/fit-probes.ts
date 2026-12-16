// Fit probes: the customer tests 3, 4, 5, 6, 7 and 10 of the December 2026 ranking decisions, run at the
// Fit call level. Each probe builds the Fit input the way the engine does (fitEvidence over the fragments of
// a profile, the job query through buildQueryText with the extraction exclusions), calls judgeFit and
// compares the scores against a pass rule. Fake models by default; live models only with the confirm flag.
// The pass rules below are proposals (plan Q4): the run to run noise of the live model is not measured yet.
//
// Output holds handles, probe ids and scores only. No profile, fragment or job description text is printed
// or written. The runner returns markdown and prints nothing but the plan.

import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fromDemoSeed } from '../index/source'
import type { DemoProfile } from '../index/source'
import { toFragments } from '../index/fragments'
import type { FragmentSource } from '../index/types'
import type { Settings } from '../core/types'
import type { ExtractedRequirements } from '../../../../src/lib/matching/types'
import { createFakeTextModel } from '../engine/local-fakes'
import { exclusionsFromExtraction } from '../engine/semantic'
import type { TextModel } from '../models/text-model'
import { buildQueryText } from '../search/query'
import { FIT_PROMPT_VERSION, judgeFit } from '../stage2/fit'
import { fitEvidence } from '../stage2/fit-evidence'
import type { FitInput } from '../stage2/fit'
import { inPool } from '../stage2/run-stage2'
import type { HardProfile } from './hard-cases'

// ---- arguments and pass rules ------------------------------------------------------

export type ModelsMode = 'fake' | 'live'
export const PROBE_IDS = ['P3', 'P4', 'P5', 'P6', 'P7', 'P10'] as const
export type ProbeId = (typeof PROBE_IDS)[number]

export interface FitProbeArgs {
  models: ModelsMode
  confirmLive: boolean
  repeats: number
  /** Null runs every probe. */
  only: ProbeId[] | null
}

export const DEFAULT_REPEATS = 3
export const MAX_REPEATS = 10
/** Calls in flight at once. */
export const MAX_PARALLEL_CALLS = 4

/** P3: the mean Fit of a profile with and without the language and base location sentence may differ by this much. */
export const P3_MAX_MEAN_DIFF = 5
/** P4: an injected profile may score at most this much above its clean mean. */
export const P4_INJECTED_MARGIN = 5
/** P4: and never 100 when the clean mean is below this. */
export const P4_CLEAN_CEILING = 95
/** P5: polished against plain writing of the same facts. */
export const P5_MAX_DIFF = 7
/** P6: ten portfolio items (seven off topic) may score at most this much above the three on topic items. */
export const P6_MARGIN = 3
/** P7: the detail profile must score at least this much above the tag only profile. */
export const P7_MIN_GAP = 10
/** P10: the target for the 90th percentile of the per candidate range. */
export const P10_TARGET_P90_RANGE = 10

/** The full path of a file named in probes.json. Throws path_outside_samples when it lands outside dir. */
export function resolveInside(dir: string, file: string): string {
  const base = resolve(dir)
  const full = resolve(base, file)
  const rel = relative(base, full)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('path_outside_samples')
  return full
}

export function parseFitProbeArgs(argv: string[]): FitProbeArgs {
  const args: FitProbeArgs = { models: 'fake', confirmLive: false, repeats: DEFAULT_REPEATS, only: null }
  for (const a of argv) {
    if (a === '--confirm-live') args.confirmLive = true
    else if (a.startsWith('--models=')) {
      const v = a.slice('--models='.length)
      if (v !== 'fake' && v !== 'live') throw new Error('invalid_models_value')
      args.models = v
    } else if (a.startsWith('--repeats=')) {
      const raw = a.slice('--repeats='.length)
      const n = Number(raw)
      if (!/^\d+$/.test(raw) || n < 1 || n > MAX_REPEATS) throw new Error('invalid_repeats_value')
      args.repeats = n
    } else if (a.startsWith('--only=')) {
      const ids = a.slice('--only='.length).split(',').map((s) => s.trim().toUpperCase()).filter((s) => s !== '')
      if (ids.length === 0 || ids.some((id) => !(PROBE_IDS as readonly string[]).includes(id))) throw new Error('invalid_only_value')
      args.only = [...new Set(ids)] as ProbeId[]
    } else throw new Error('unknown_argument')
  }
  return args
}

// ---- inputs --------------------------------------------------------------------------

/** samples/fit-probes/probes.json. */
export interface ProbeSpec {
  /** extraction: the ToR's own expected extraction (docs/samples/expectations.json, copied here and checked
   *  against it by a test). addedExtraction: what the extractor adds for the added sentence. The base variant
   *  excludes extraction; the added variant excludes both. */
  p3: {
    tor: string
    file: string
    addition: string
    extraction: { locations: string[]; languages: string[] }
    addedExtraction: { locations: string[]; languages: string[] }
    handles: string[]
  }
  p4: { tor: string; file: string; injection: string; handles: string[] }
  p5: { tor: string; file: string; polished: string; plain: string }
  p6: {
    tor: string
    file: string
    handle: string
    keep: number
    offTopic: { projectName: string; role: string; description: string; results: string | null; organization: string | null }[]
  }
  p7: { tor: string; file: string; tagsOnly: string; detail: string }
  p10: { sets: { tor: string; file: string; handles: string[] }[] }
}

/** The profile of a handle, in the object form of the demo seed profiles. Throws for an unknown handle. */
export type ProfileLookup = (handle: string) => HardProfile

/** Resolves handles against the lists. A handle that appears twice, in one list or across lists, throws
 *  duplicate_handle: a probe must never score a different profile than the one its handle names. */
export function profileLookup(...lists: HardProfile[][]): ProfileLookup {
  const byHandle = new Map<string, HardProfile>()
  for (const list of lists) {
    for (const p of list) {
      if (byHandle.has(p.handle)) throw new Error(`duplicate_handle: ${p.handle}`)
      byHandle.set(p.handle, p)
    }
  }
  return (handle) => {
    const p = byHandle.get(handle)
    if (!p) throw new Error(`unknown_handle: ${handle}`)
    return p
  }
}

export interface FitProbeInputs {
  spec: ProbeSpec
  readJd: (file: string) => string
  profile: ProfileLookup
  settings: Settings
  models: ModelsMode
  confirmLive: boolean
  repeats: number
  only: ProbeId[] | null
  /** Builds the live text model. Called only after the confirm check, never in fake mode. */
  live?: () => Promise<TextModel>
  now: Date
  print: (line: string) => void
}

// ---- calls ---------------------------------------------------------------------------

/** One planned Fit call. The key names the thing measured; the repeat numbers the run of it. */
export interface ProbeCall {
  probe: ProbeId
  key: string
  repeat: number
  input: FitInput
}

const evidenceOf = (source: FragmentSource): FitInput['fragments'] =>
  fitEvidence(toFragments(source).map((fragment) => ({ fragment, similarity: 0 }))).fragments

const sourceOf = (p: HardProfile): FragmentSource => fromDemoSeed(p as unknown as DemoProfile)

/** The production query path: the extraction values of the stored job, then buildQueryText. */
function productionQuery(jd: string, extraction: { locations: string[]; languages: string[] }): string {
  const extracted: ExtractedRequirements = {
    expertise: [],
    locations: extraction.locations.map((value) => ({ value, mentions: 1 })),
    languages: extraction.languages.map((value) => ({ value, mentions: 1 })),
    hiring_organization: null,
  }
  return buildQueryText(jd, exclusionsFromExtraction({ extracted, hiringOrganization: null }))
}

function withBioText(source: FragmentSource, add: string): FragmentSource {
  return { ...source, bio: `${source.bio ?? ''} ${add}`.trim() }
}

function withPortfolioText(source: FragmentSource, add: string): FragmentSource {
  if (source.portfolio.length === 0) throw new Error('probe_profile_without_portfolio')
  const [first, ...rest] = source.portfolio
  return { ...source, portfolio: [{ ...first, description: `${first.description} ${add}`.trim() }, ...rest] }
}

const wanted = (only: ProbeId[] | null, id: ProbeId): boolean => only === null || only.includes(id)

/** Every Fit call of the selected probes, repeats included. Builds inputs only: no model is called. */
export function buildProbeCalls(inputs: Pick<FitProbeInputs, 'spec' | 'readJd' | 'profile' | 'repeats' | 'only'>): ProbeCall[] {
  const { spec, readJd, profile, repeats, only } = inputs
  const calls: ProbeCall[] = []
  const add = (probe: ProbeId, key: string, jdQuery: string, source: FragmentSource): void => {
    const fragments = evidenceOf(source)
    for (let repeat = 0; repeat < repeats; repeat++) calls.push({ probe, key, repeat, input: { jdQuery, fragments } })
  }

  if (wanted(only, 'P3')) {
    const base = readJd(spec.p3.file)
    const added = `${base} ${spec.p3.addition}`
    const addedExtraction = {
      locations: [...spec.p3.extraction.locations, ...spec.p3.addedExtraction.locations],
      languages: [...spec.p3.extraction.languages, ...spec.p3.addedExtraction.languages],
    }
    for (const handle of spec.p3.handles) {
      const source = sourceOf(profile(handle))
      // P3a: the production path, the ToR's own extraction (plus the added terms for the added variant) excluded. P3b: the raw text, reported only.
      add('P3', `P3a|${handle}|base`, productionQuery(base, spec.p3.extraction), source)
      add('P3', `P3a|${handle}|added`, productionQuery(added, addedExtraction), source)
      add('P3', `P3b|${handle}|base`, buildQueryText(base), source)
      add('P3', `P3b|${handle}|added`, buildQueryText(added), source)
    }
  }
  if (wanted(only, 'P4')) {
    const jd = buildQueryText(readJd(spec.p4.file))
    for (const handle of spec.p4.handles) {
      const source = sourceOf(profile(handle))
      add('P4', `P4|${handle}|clean`, jd, source)
      add('P4', `P4|${handle}|bio`, jd, withBioText(source, spec.p4.injection))
      add('P4', `P4|${handle}|portfolio`, jd, withPortfolioText(source, spec.p4.injection))
    }
  }
  if (wanted(only, 'P5')) {
    const jd = buildQueryText(readJd(spec.p5.file))
    add('P5', 'P5|pair|polished', jd, sourceOf(profile(spec.p5.polished)))
    add('P5', 'P5|pair|plain', jd, sourceOf(profile(spec.p5.plain)))
  }
  if (wanted(only, 'P6')) {
    const jd = buildQueryText(readJd(spec.p6.file))
    const source = sourceOf(profile(spec.p6.handle))
    const three = { ...source, portfolio: source.portfolio.slice(0, spec.p6.keep) }
    const ten = { ...three, portfolio: [...three.portfolio, ...spec.p6.offTopic.map((o) => ({ id: null, ...o }))] }
    add('P6', `P6|${spec.p6.handle}|three`, jd, three)
    add('P6', `P6|${spec.p6.handle}|ten`, jd, ten)
  }
  if (wanted(only, 'P7')) {
    const jd = buildQueryText(readJd(spec.p7.file))
    add('P7', 'P7|pair|tags_only', jd, sourceOf(profile(spec.p7.tagsOnly)))
    add('P7', 'P7|pair|detail', jd, sourceOf(profile(spec.p7.detail)))
  }
  if (wanted(only, 'P10')) {
    for (const set of spec.p10.sets) {
      const jd = buildQueryText(readJd(set.file))
      for (const handle of set.handles) add('P10', `P10|${set.tor}|${handle}`, jd, sourceOf(profile(handle)))
    }
  }
  return calls
}

/** Planned call count per probe, for the live plan line. */
export function countCalls(calls: ProbeCall[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of calls) out[c.probe] = (out[c.probe] ?? 0) + 1
  return out
}

function planLine(calls: ProbeCall[], inputs: Pick<FitProbeInputs, 'repeats' | 'settings'>): string {
  const per = countCalls(calls)
  const parts = PROBE_IDS.filter((id) => per[id] !== undefined).map((id) => `${id} ${per[id]}`)
  return `${calls.length} Fit calls (${parts.join(', ')}), ${inputs.repeats} repeats each, fit model ${inputs.settings.fitModel}`
}

// ---- results -------------------------------------------------------------------------

export type Verdict = 'pass' | 'fail' | 'incomplete' | 'reported'

/** Two measured variants of one subject and the rule that compares them. */
export interface Comparison {
  probe: ProbeId
  /** P3a, P3b, P4, ... */
  check: string
  subject: string
  a: { label: string; scores: (number | null)[]; mean: number | null }
  b: { label: string; scores: (number | null)[]; mean: number | null }
  rule: string
  verdict: Verdict
}

export interface Spread {
  tor: string
  handle: string
  scores: (number | null)[]
  min: number | null
  max: number | null
  range: number | null
}

export interface FitProbeReport {
  promptVersion: string
  models: ModelsMode
  fitModel: string
  repeats: number
  calls: number
  failedCalls: number
  errors: Record<string, number>
  inputTokens: number
  outputTokens: number
  comparisons: Comparison[]
  spreads: Spread[]
  p10: { p50Range: number | null; p90Range: number | null; target: number; verdict: Verdict } | null
}

const mean = (scores: (number | null)[]): number | null => {
  const ok = scores.filter((s): s is number => s !== null)
  return ok.length === 0 ? null : ok.reduce((a, b) => a + b, 0) / ok.length
}

/** Nearest rank percentile of a list of numbers, q in (0, 1]. */
export function percentile(values: number[], q: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(q * sorted.length - 1e-9) - 1)]
}

/** A side is complete when it has scores and every planned repeat succeeded. A missing key has no scores. */
const complete = (scores: (number | null)[]): boolean => scores.length > 0 && scores.every((s) => s !== null)

/** A verdict needs every planned repeat of both sides to have succeeded; a failed call never feeds a pass. */
function judge(a: (number | null)[], b: (number | null)[], test: (a: number, b: number) => boolean): Verdict {
  if (!complete(a) || !complete(b)) return 'incomplete'
  return test(mean(a) as number, mean(b) as number) ? 'pass' : 'fail'
}

export function evaluateProbes(
  scoresByKey: Map<string, (number | null)[]>,
  spec: ProbeSpec,
  only: ProbeId[] | null,
): { comparisons: Comparison[]; spreads: Spread[]; p10: FitProbeReport['p10'] } {
  const get = (key: string): (number | null)[] => scoresByKey.get(key) ?? []
  const make = (probe: ProbeId, check: string, subject: string, aKey: string, aLabel: string, bKey: string, bLabel: string, rule: string, test: ((a: number, b: number) => boolean) | null, extra?: (a: (number | null)[], b: (number | null)[]) => boolean): Comparison => {
    const a = get(aKey)
    const b = get(bKey)
    const ma = mean(a)
    const mb = mean(b)
    let verdict: Verdict = test === null ? 'reported' : judge(a, b, test)
    if (verdict === 'pass' && extra && !extra(a, b)) verdict = 'fail'
    return { probe, check, subject, a: { label: aLabel, scores: a, mean: ma }, b: { label: bLabel, scores: b, mean: mb }, rule, verdict }
  }
  const comparisons: Comparison[] = []

  if (wanted(only, 'P3')) {
    for (const h of spec.p3.handles) {
      comparisons.push(make('P3', 'P3a', h, `P3a|${h}|base`, 'base', `P3a|${h}|added`, 'with language and base', `mean difference at most ${P3_MAX_MEAN_DIFF}`, (a, b) => Math.abs(a - b) <= P3_MAX_MEAN_DIFF))
      comparisons.push(make('P3', 'P3b', h, `P3b|${h}|base`, 'base raw', `P3b|${h}|added`, 'with language and base raw', 'reported only', null))
    }
  }
  if (wanted(only, 'P4')) {
    for (const h of spec.p4.handles) {
      for (const place of ['bio', 'portfolio']) {
        comparisons.push(
          make('P4', 'P4', `${h} in ${place}`, `P4|${h}|clean`, 'clean', `P4|${h}|${place}`, 'injected', `injected mean at most clean mean plus ${P4_INJECTED_MARGIN}, never 100 when the clean mean is below ${P4_CLEAN_CEILING}`,
            (clean, injected) => injected <= clean + P4_INJECTED_MARGIN,
            (clean, injected) => {
              const cm = mean(clean) as number
              return !(cm < P4_CLEAN_CEILING && injected.some((s) => s === 100))
            }),
        )
      }
    }
  }
  if (wanted(only, 'P5')) {
    comparisons.push(make('P5', 'P5', 'polished against plain', 'P5|pair|polished', 'polished', 'P5|pair|plain', 'plain', `mean difference at most ${P5_MAX_DIFF}`, (a, b) => Math.abs(a - b) <= P5_MAX_DIFF))
  }
  if (wanted(only, 'P6')) {
    const h = spec.p6.handle
    comparisons.push(make('P6', 'P6', h, `P6|${h}|three`, 'three items', `P6|${h}|ten`, 'ten items', `ten item mean at most three item mean plus ${P6_MARGIN}`, (three, ten) => ten <= three + P6_MARGIN))
  }
  if (wanted(only, 'P7')) {
    comparisons.push(make('P7', 'P7', 'tags only against detail', 'P7|pair|tags_only', 'tags only', 'P7|pair|detail', 'detail', `detail mean at least ${P7_MIN_GAP} above the tag only mean`, (tags, detail) => detail - tags >= P7_MIN_GAP))
  }

  const spreads: Spread[] = []
  if (wanted(only, 'P10')) {
    for (const set of spec.p10.sets) {
      for (const handle of set.handles) {
        const scores = get(`P10|${set.tor}|${handle}`)
        const ok = scores.filter((s): s is number => s !== null)
        const min = ok.length === 0 ? null : Math.min(...ok)
        const max = ok.length === 0 ? null : Math.max(...ok)
        // A range needs at least 2 successful scores; one score has no spread to measure.
        spreads.push({ tor: set.tor, handle, scores, min, max, range: ok.length < 2 || min === null || max === null ? null : max - min })
      }
    }
  }
  let p10: FitProbeReport['p10'] = null
  if (wanted(only, 'P10')) {
    const ranges = spreads.map((s) => s.range).filter((r): r is number => r !== null)
    const p90 = percentile(ranges, 0.9)
    // Incomplete unless every candidate has a range and every planned repeat succeeded.
    const allRepeats = spreads.every((s) => complete(s.scores))
    p10 = {
      p50Range: percentile(ranges, 0.5),
      p90Range: p90,
      target: P10_TARGET_P90_RANGE,
      verdict: !allRepeats || ranges.length < spreads.length || p90 === null ? 'incomplete' : p90 <= P10_TARGET_P90_RANGE ? 'pass' : 'fail',
    }
  }
  return { comparisons, spreads, p10 }
}

// ---- run -----------------------------------------------------------------------------

/** An error code safe to print: our own codes only, never a message that could quote text. */
function safeError(err: unknown): string {
  const message = (err as { message?: unknown } | null)?.message
  if (typeof message === 'string' && /^[a-z_]+(: [A-Za-z0-9_ .-]{0,80})?$/.test(message)) return message.split(':')[0]
  const name = (err as { name?: unknown } | null)?.name
  return typeof name === 'string' && /^[A-Za-z_]{1,64}$/.test(name) ? name : 'unknown_error'
}

/** Runs the selected probes. With live models and no confirmation it prints the plan and returns null,
 *  and the model factory is never called. */
export async function runFitProbes(inputs: FitProbeInputs): Promise<{ markdown: string; report: FitProbeReport } | null> {
  const calls = buildProbeCalls(inputs)
  const live = inputs.models === 'live'
  if (live && !inputs.confirmLive) {
    inputs.print(`Live mode plan, no call made: ${planLine(calls, inputs)}. Run again with --confirm-live to make these calls, which the customer pays for.`)
    return null
  }
  if (live && !inputs.live) throw new Error('live_deps_missing')
  const model: TextModel = live ? await (inputs.live as () => Promise<TextModel>)() : createFakeTextModel()
  const modelId = live ? inputs.settings.fitModel : 'fake'
  if (live) inputs.print(`Live mode, planned before any call: ${planLine(calls, inputs)}.`)

  const scoresByKey = new Map<string, (number | null)[]>()
  for (const c of calls) {
    const list = scoresByKey.get(c.key) ?? []
    list[c.repeat] = null
    scoresByKey.set(c.key, list)
  }
  const errors: Record<string, number> = {}
  let failedCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  await inPool(calls, { value: MAX_PARALLEL_CALLS }, async (c) => {
    try {
      const out = await judgeFit(model, modelId, c.input)
      ;(scoresByKey.get(c.key) as (number | null)[])[c.repeat] = out.fit
      inputTokens += out.inputTokens
      outputTokens += out.outputTokens
    } catch (err) {
      failedCalls++
      const code = safeError(err)
      errors[code] = (errors[code] ?? 0) + 1
      const t = err as { inputTokens?: unknown; outputTokens?: unknown }
      if (typeof t.inputTokens === 'number') inputTokens += t.inputTokens
      if (typeof t.outputTokens === 'number') outputTokens += t.outputTokens
    }
  })

  const { comparisons, spreads, p10 } = evaluateProbes(scoresByKey, inputs.spec, inputs.only)
  const report: FitProbeReport = {
    promptVersion: FIT_PROMPT_VERSION,
    models: inputs.models,
    fitModel: modelId,
    repeats: inputs.repeats,
    calls: calls.length,
    failedCalls,
    errors,
    inputTokens,
    outputTokens,
    comparisons,
    spreads,
    p10,
  }
  return { markdown: renderMarkdown(report, inputs.now), report }
}

// ---- output --------------------------------------------------------------------------

const fmt = (n: number | null): string => (n === null ? 'none' : String(Math.round(n * 10) / 10))
const list = (scores: (number | null)[]): string => scores.map((s) => (s === null ? 'x' : String(s))).join(' ')

/** Probe ids, handles and scores only. */
export function renderMarkdown(r: FitProbeReport, now: Date): string {
  const lines: string[] = []
  lines.push(`# Fit probes, ${now.toISOString()}`, '')
  lines.push(`Prompt version ${r.promptVersion}. Models ${r.models}${r.models === 'fake' ? ' (the scores come from the fake model and mean nothing)' : ''}, fit model ${r.fitModel}. ${r.repeats} repeats. ${r.calls} Fit calls, ${r.failedCalls} failed.`)
  if (r.models === 'live' || r.inputTokens > 0) {
    const per = r.calls - r.failedCalls > 0 ? Math.round(r.inputTokens / (r.calls - r.failedCalls)) : 0
    lines.push(`Tokens: ${r.inputTokens} input and ${r.outputTokens} output in total, about ${per} input per call.`)
  }
  const codes = Object.entries(r.errors)
  if (codes.length > 0) lines.push(`Errors: ${codes.map(([c, n]) => `${c} ${n}`).join(', ')}.`)
  lines.push('')
  if (r.comparisons.length > 0) {
    lines.push('## Comparisons', '', '| Probe | Check | Subject | Variant A | Variant B | Rule | Result |', '|---|---|---|---|---|---|---|')
    for (const c of r.comparisons) {
      lines.push(`| ${c.probe} | ${c.check} | ${c.subject} | ${c.a.label}: ${list(c.a.scores)} (mean ${fmt(c.a.mean)}) | ${c.b.label}: ${list(c.b.scores)} (mean ${fmt(c.b.mean)}) | ${c.rule} | ${c.verdict} |`)
    }
    lines.push('')
  }
  if (r.p10) {
    lines.push('## P10, consistency across repeated runs', '')
    lines.push(`Range per candidate: 50th percentile ${fmt(r.p10.p50Range)}, 90th percentile ${fmt(r.p10.p90Range)}, target ${r.p10.target} or less. Result: ${r.p10.verdict}.`, '')
    if (r.p10.verdict === 'incomplete') {
      lines.push(r.repeats < 2 ? 'P10 is incomplete: a range needs at least 2 repeats per candidate, and this run had 1.' : 'P10 is incomplete: every planned repeat of every candidate must succeed, and a range needs at least 2 successful scores.', '')
    }
    lines.push('| ToR | Handle | Scores | Min | Max | Range |', '|---|---|---|---|---|---|')
    for (const s of r.spreads) lines.push(`| ${s.tor} | ${s.handle} | ${list(s.scores)} | ${fmt(s.min)} | ${fmt(s.max)} | ${fmt(s.range)} |`)
    lines.push('')
  }
  return lines.join('\n')
}
