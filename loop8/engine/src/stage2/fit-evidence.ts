// The Fit evidence of one candidate: every capability fragment of the profile, in
// the fixed profile order, as type and text only. Fit labels them E1, E2 and so on
// (see buildFitPrompt), so no id and no metadata ever reaches the prompt.
// Pure: no IO, no model call. Trimming uses the similarity of each fragment to this
// job description and never anything about other candidates, so a candidate's
// evidence does not depend on the pool.

import type { FitInput } from './fit'

/** The fragment type order of toFragments (src/index/fragments.ts). */
export const EVIDENCE_ORDER: readonly string[] = [
  'tagline',
  'bio',
  'portfolio',
  'work_history',
  'education',
  'additional_experience',
  'credential',
  'expertise_tags',
]

/** Total characters of fragment text one Fit call may carry: about 5,000 tokens at 4 characters per
 *  token (an estimate). The largest demo profile is about 4,900 characters, so this never fires on it. */
export const MAX_FIT_EVIDENCE_CHARS = 20_000

/** Characters one fragment may carry. A longer fragment is cut to this length before any trimming, so one
 *  oversized bio cannot push the rest of the profile out of the budget. */
export const MAX_FIT_FRAGMENT_CHARS = 5_000

export interface EvidenceItem {
  fragment: { fragmentId: string; type: string; text: string }
  similarity: number
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Orders the fragments by type (unknown types last, input order kept inside a type). First every
 *  fragment longer than maxFragmentChars is cut to that length. Then, when the text is over the budget,
 *  it drops the lowest similarity first until it fits. A tie drops the larger fragment id first, the
 *  reverse of the search order. Returns `trimmed`, the number of fragments that were cut or dropped (a
 *  fragment that was cut and then dropped counts once).
 *  Fragments with no text are never dropped and never counted: dropping them frees no budget.
 *  Never returns an empty list when some input fragment has text. If trimming would drop every
 *  fragment with text (for example one fragment longer than the budget), the fragment with the
 *  highest similarity is kept, cut to maxChars characters, and returned alone; it counts as trimmed,
 *  because its text was cut. The fragments without text are not returned in that case. */
export function fitEvidence(
  all: EvidenceItem[],
  maxChars: number = MAX_FIT_EVIDENCE_CHARS,
  maxFragmentChars: number = MAX_FIT_FRAGMENT_CHARS,
): { fragments: FitInput['fragments']; trimmed: number } {
  const rank = (type: string): number => {
    const i = EVIDENCE_ORDER.indexOf(type)
    return i < 0 ? EVIDENCE_ORDER.length : i
  }
  const ordered = all
    .map((item, index) => ({ item, index, text: item.fragment.text.slice(0, maxFragmentChars) }))
    .sort((x, y) => rank(x.item.fragment.type) - rank(y.item.fragment.type) || x.index - y.index)
  const trimmedIdx = new Set<number>()
  for (const o of ordered) if (o.text.length < o.item.fragment.text.length) trimmedIdx.add(o.index)
  let total = ordered.reduce((sum, o) => sum + o.text.length, 0)
  const dropped = new Set<number>()
  const worstFirst = ordered
    .filter((o) => o.text.length > 0)
    .sort((x, y) => x.item.similarity - y.item.similarity || cmp(y.item.fragment.fragmentId, x.item.fragment.fragmentId))
  if (total > maxChars) {
    for (const o of worstFirst) {
      if (total <= maxChars) break
      dropped.add(o.index)
      trimmedIdx.add(o.index)
      total -= o.text.length
    }
  }
  if (worstFirst.length > 0 && dropped.size === worstFirst.length) {
    const o = worstFirst[worstFirst.length - 1]
    const f = o.item.fragment
    return { fragments: [{ fragmentId: f.fragmentId, type: f.type, text: o.text.slice(0, maxChars) }], trimmed: trimmedIdx.size }
  }
  const fragments = ordered
    .filter((o) => !dropped.has(o.index))
    .map((o) => ({ fragmentId: o.item.fragment.fragmentId, type: o.item.fragment.type, text: o.text }))
  return { fragments, trimmed: trimmedIdx.size }
}
