// Fit probes (src/eval/fit-probes.ts). Run from loop8/engine:
//
//   npm run fit-probes                                    fake models (default), no model call
//   npm run fit-probes -- --models=live                   prints the planned live calls only, no read of secrets, no call
//   npm run fit-probes -- --models=live --confirm-live    the Fit model of FIT_MODEL, customer paid
//   npm run fit-probes -- --repeats=5 --only=P3,P4        repeats per call (1 to 10, default 3) and a probe subset
//
// Live mode needs FIT_MODEL (for example claude-haiku-5-5) in the environment, and the model keys as the
// engine README describes. Reads the demo seed profiles, the sample ToRs, the hard-case fixtures and
// samples/fit-probes from disk. Writes loop8/internal/fit-probes-<timestamp>.md.
// Handles, probe ids and scores only: no profile, JD or secret text is printed.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadSettings } from '../src/core/settings'
import { REFERENCE_DATE, normalizeDemoProfile } from '../src/eval/compare'
import type { RawDemoProfile } from '../src/eval/compare'
import { parseFitProbeArgs, profileLookup, resolveInside, runFitProbes } from '../src/eval/fit-probes'
import type { ProbeSpec } from '../src/eval/fit-probes'
import { loadHardCases } from '../src/eval/hard-cases'
import type { HardProfile } from '../src/eval/hard-cases'

const ROOT = resolve(process.cwd(), '..', '..')
const SAMPLES = join(ROOT, 'docs', 'samples')
const PROFILES_DIR = join(ROOT, 'scripts', 'demo-seed', 'profiles')
const PROBES_DIR = join(process.cwd(), 'samples', 'fit-probes')
const INTERNAL = join(ROOT, 'loop8', 'internal')

async function loadDemoProfiles(): Promise<RawDemoProfile[]> {
  const files = readdirSync(PROFILES_DIR).filter((f) => f.endsWith('.mjs')).sort()
  const all: RawDemoProfile[] = []
  for (const f of files) {
    const mod = (await import(pathToFileURL(join(PROFILES_DIR, f)).href)) as { default: RawDemoProfile[] }
    all.push(...mod.default)
  }
  return all
}

/** The fixtures of samples/fit-probes: every json file except probes.json, the file name is the handle. */
function loadProbeFixtures(): HardProfile[] {
  return readdirSync(PROBES_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'probes.json')
    .sort()
    .map((f) => {
      const p = JSON.parse(readFileSync(join(PROBES_DIR, f), 'utf8')) as HardProfile
      if (`${p.handle}.json` !== f) throw new Error('fixture_handle_mismatch')
      return p
    })
}

async function main(): Promise<void> {
  const args = parseFitProbeArgs(process.argv.slice(2))
  const spec = JSON.parse(readFileSync(join(PROBES_DIR, 'probes.json'), 'utf8')) as ProbeSpec
  const demo = (await loadDemoProfiles()).map((p) => normalizeDemoProfile(p, REFERENCE_DATE))
  const profile = profileLookup(demo, loadHardCases().map((f) => f.demo), loadProbeFixtures())
  const now = new Date()
  const result = await runFitProbes({
    spec,
    // Every file named in probes.json must stay inside docs/samples.
    readJd: (file) => readFileSync(resolveInside(SAMPLES, file), 'utf8'),
    profile,
    settings: loadSettings(process.env),
    models: args.models,
    confirmLive: args.confirmLive,
    repeats: args.repeats,
    only: args.only,
    // Loaded only in live mode after the confirm check, so a fake run builds no AWS or Anthropic client.
    live: async () => (await import('../src/models/create-text-model')).createRoutedTextModel(),
    now,
    print: (line) => console.log(line),
  })
  if (result === null) return
  console.log(result.markdown)
  mkdirSync(INTERNAL, { recursive: true })
  const out = join(INTERNAL, `fit-probes-${now.toISOString().replace(/[:.]/g, '-')}.md`)
  writeFileSync(out, result.markdown)
  console.log(`Wrote ${out}`)
}

main().catch((err) => {
  const message = (err as { message?: unknown } | null)?.message
  console.error(`FAIL: ${typeof message === 'string' && /^[a-z_]+(: [A-Za-z0-9_ .-]{0,80})?$/.test(message) ? message : 'unknown_error'}`)
  process.exit(1)
})
