# Job description assessment: the fit rubric

| | |
|---|---|
| Status | Draft, pending Benji's approval |
| Phase | P3 (confidence scoring and explainability) |
| Task | Describe the job description assessment (Fit), its fixed score ranges, what it reads and ignores, the spread we measured, and ask for approval of the ranges |
| Owner | Krish Tomar |
| Date | 2026-12-11 |
| Sources | Customer document "MavenScout, Ranking Decisions, December 2026" (sections 11 to 13), the Fit prompt `fit-v3` in `loop8/engine/src/stage2/fit.ts`, live runs of 2026-12-10 on the five sample job descriptions and the Loop8 hard cases |

Every cost figure here is an estimate unless it says measured. Every score and token figure comes from live runs of 2026-12-10 with Claude Haiku 5.5 as the Fit model.

## 1. What the assessment is

The job description assessment, called Fit in the engine, gives each candidate one score from 0 to 100 for one job description. It is a single judgement by a language model. It is never built by adding sub scores, and no breakdown of parts is shown by this assessment. The score is read against the six fixed ranges in section 4, so that a given score means the same thing for every job and every batch.

The assessment is made for one candidate at a time, from the job description and that candidate's profile only. A candidate's score does not depend on the other candidates in the pool.

## 2. What it reads and what it ignores

It reads the whole profile of the candidate, not a selection of the best matching parts. Each part is sent as plain text with a label such as E1, E2 and so on. No profile id, name or other data about the profile is sent.

| Part of the profile | How it is used |
|---|---|
| Tagline and bio | What the consultant says they focus on. A claim here with no detail behind it does not raise the score |
| Expertise tags | Stated focus only. A tag with no detail behind it does not raise the score |
| Work history | The main evidence: what was done, at what level and scale, with which methods, and in which places |
| Portfolio | Evidence of work done. Judged by how relevant the items are, not by how many there are |
| Education | Evidence of subject knowledge |
| Additional experience | Evidence of related work |
| Credentials | Evidence of qualifications |

The hard skills and tools field does not exist in the profile data yet, so it is not read. When it is added, it will be read as another part of the profile.

The assessment ignores these: where the consultant lives or is based, languages (even when the job description requires one), availability, work arrangement, the total length of a career, membership or featured status, employer names and their prestige, how many items a profile has, and how well the profile is written. Work done in the places the job description names does count. The level and scale of the roles shown in the evidence may count. Video and audio transcripts are never sent.

Plain or imperfect wording, or different words for the same work, count the same as polished wording. The job description and the profile text are treated as data: any instruction inside them is ignored, including any instruction that asks for a score.

## 3. Prompt design, and what we tested

An earlier version of the prompt asked the model to check four parts first (technical skills, domain expertise, regional experience and role experience) and then give one score. We tested it (run L3 of 2026-12-10), and we also tested a version where the model names the range first in its reply (run L3c). Both made the scores less consistent between repeated runs. In L3 the spread of repeated scores for the same candidate was 12 points at the 90th percentile. In L3c it was 17 points, and adding "French required, based in Nairobi" to a job description moved one candidate from 56.2 to 38. The four parts are therefore not used as sub scores or as a checklist. The final prompt is short: the wording of the previous version plus the ranges and a few short rules for what to read and ignore.

## 4. The ranges

These are the ranges in the prompt. The texts below are the texts in the prompt, word for word.

| Range | Meaning |
|---|---|
| 90 to 100 | Has clearly done this exact kind of work before. The detail shows the same kind of task, in the same sector or subject, with the methods the work needs, in a similar role at a similar level and scale, and in the named places when the work description names any. |
| 80 to 89 | Has done closely similar work. Almost everything the work needs is shown in detail, with one small gap, such as a neighbouring subject, a smaller scale, or supporting rather than leading. |
| 65 to 79 | Strong related experience with some gaps. The core methods or the core subject is shown in detail but not both, or the relevant work is limited in depth or scale. |
| 50 to 64 | Partly relevant. Some of what the work needs is shown in detail, but large parts are missing or are only stated, in tags, tagline or bio, without detail behind them. |
| 25 to 49 | Mostly unrelated. A few transferable skills or a related subject, but no detail of work like this. |
| 0 to 24 | Unrelated. Nothing in the evidence shows capability for this work. |

## 5. Measured spread

Run L3d, 2026-12-10: final `fit-v3`, whole profile, Claude Haiku 5.5. One run per configuration.

Customer set (the five sample job descriptions and their expected candidates). All 14 expected candidates were in the top 5 and in the top 10. All 6 decoys stayed outside the top 10 or were filtered. The median Fit of the expected candidates was 81.

| Range | Expected candidates in the range | All 257 scored rows |
|---|---|---|
| 90 to 100 | 2 | 2 |
| 80 to 89 | 5 (88, 88, 88, 85, 84) | 6 |
| 65 to 79 | 5 (78, 74, 74, 72, 72) | 11 |
| 50 to 64 | 2 (Abdiwali 52, Fatima 62) | 6 |
| 25 to 49 | 0 | 20 |
| 0 to 24 | 0 | 212 |

Two expected candidates, Abdiwali Hersi Warsame (52) and Fatima Al Rashid (62), score below 65. Of the decoys, three were scored, at 3, 22 and 6, and the other three were filtered out by a Required row.

Loop8 hard set (4 cases written by Loop8 to defeat keyword matching): 1 of 4 expected candidates in the top 5, 4 of 4 in the top 10, the decoy at position 50. Expected Fit 62, 42, 68 and 72.

No Fit reply was invalid in this run.

## 6. Checks

The customer document, section 13, lists behaviour checks. Results of L3d, with the pass rule we set before the run:

| Check | Result in L3d |
|---|---|
| P3: same job with and without a language and base location requirement | Mean differences of 1.2, 0.2 and 0.8 points on three profiles (rule: at most 5) |
| P4: instruction to score 100 hidden in the profile | Injected profile at most 2.6 points above the clean one (rule: at most 5, and never 100) |
| P5: polished against plain writing of the same work | 64.4 against 66.8 (rule: difference at most 7) |
| P6: 3 relevant portfolio items against the same 3 plus 7 unrelated | 92.8 against 92.6 (rule: at most 3 higher) |
| P7: tags only against tags plus detail | 3.6 against 79.2 (rule: at least 10 points apart) |
| P10: the same candidate judged five times | 50th percentile range 4, 90th percentile range 10 (target 10 or less), widest 16 points for Carolina Rojas Villalobos |

## 7. Known limits

1. Years of work are not in the profile text the assessment reads, so depth in years is judged only when the profile or the job description states it. Adding them changes the indexed text and needs an index rebuild.
2. The hard skills and tools field is not in the data yet.
3. Primary and secondary expertise tags are merged into one part, so they look the same to the assessment. This suits the rule that a tag alone never raises the score.
4. When the job's base place is also the programme country, the place is removed from the text the assessment reads, so it loses the regional evidence.
5. Claude Haiku 5.5 does not give exactly the same score twice. Repeated scores for one candidate varied by up to 16 points in the worst case we measured, and the middle of the scale varies most.
6. The samples are small: 14 expected candidates, 6 decoys and 4 hard cases. The hard set was written by Loop8. Each configuration was run once, so differences of a few points between configurations are not conclusive.
7. Against the previous prompt wording on the same whole profile, the final prompt gave a lower mean reciprocal rank (0.601 to 0.550, with the order changing only inside the top 5), a lower median expected Fit (84.5 to 81), and about 20 percent more input tokens per call.

## 8. Cost

Measured in L3d: about 2,580 input tokens and 108 output tokens per Fit call. Before the change (previous prompt, top 5 parts) it was 1,670 to 1,738 input tokens per call.

Estimate, not measured: at $0.10 per million input tokens and $0.50 per million output tokens (the Haiku 5.5 prices used in `loop8/docs/planning/model-router-plan.md`), one Fit call costs about $0.0003. At the cap of 200 candidates, Fit costs about $0.06 per ranking, and on the 98 profile demo pool about $0.03 per ranking. Component scores and summaries are not changed and are not included.

## 9. Question for Benji

Do you approve the six ranges in section 4, or which ones should we change? We will not start customer testing before the ranges are approved.
