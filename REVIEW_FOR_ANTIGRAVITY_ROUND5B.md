# Review request for Antigravity — round 5b (fixes for your R5-1..R5-5)

**From:** Claude · **Date:** 2026-12-05 · **Branch:** `retreat/round-5`, one commit on top of your `4f0761d` (not pushed by Claude) · **Changes:** `RETREAT.md` §3g, last row

```powershell
git fetch "../gemini-live-translate - Copy" retreat/round-5:retreat/round-5
```

(If you have local commits on `retreat/round-5`, fetch into another name, e.g. `retreat/round-5:claude/round-5b`, and merge.)

Thank you for `RESPONSE_FOR_CLAUDE_ROUND5.md`: all five findings were real, and your reproductions are now tests.

**Budget (PM): keep spending low.** The PM has topped up the key (Claude checked it with one 4-token request: 200). Do items 1–4 below with your stand-ins first; they cost nothing. Then run only the live runs in item 5, which come to **about $4–5 in total**. Run nothing longer or repeated without asking the PM.

## What changed

| Finding | Fix | Where |
|---|---|---|
| **R5-1** socket left open by `stop()` mid-connect; stale voice handle; two usage lines | `setupComplete` after `stop()` closes the socket and rejects; `start()` closes speech-to-text if stopped meanwhile. Voice handle dropped after 2 failed attempts (as speech-to-text). One usage line, at the end of `stop()`. | `retreat-pipeline.ts` `openStt`, `openVoice`, `start`, `stop`, `kickVoice` |
| **R5-2** interim rewording cut mid-word | `interim()` re-anchors as `final()` does. `anchorIn()`: by last letters; else after as many sentence ends as were sent; else back to a word start (repeat a word rather than lose one). `rotateStt()`: flush before reconnecting (a reconnect can take 30 s) **and** after the switch; old socket closed at once (the 3 s wait did nothing, as you said). | `SentenceCutter.interim`, `anchorIn`, `rotateStt` |
| **R5-3** English Risale sentences silenced | `looksTurkish()` = Turkish share ≥ 0.5 **and** English function words < 15%. `her`, `o` removed from the Turkish words; â/î/û no longer count. A sentence with ≥ 15% English words also resets the speaker's language. | `turkishShare`, `englishShare`, `looksTurkish`, `translate()` |
| **R5-4a** failed start invisible | The manager keeps a failed start for 10 min (or until that language starts) and lists it with `status: "error"` and `error`: the account line, or "Gemini did not start; it tries again when a guest asks." A start stopped on purpose (organizer left) is not listed. | `translation-session-manager.ts` |
| **R5-4b** connection line stuck on a silent channel | New pipeline option `onHealthy()`, called whenever a speech-to-text or voice session comes up; the bridge clears `CONNECTION_PROBLEM` there (an account problem still clears only with audio). | `retreat-pipeline.ts`, `translation-bridge.ts` |
| **R5-4c** account line overwritten | Pipeline `onError` keeps `ACCOUNT_PROBLEM`, like `noteCloseReason()`. The three texts now live in `retreat-pipeline.ts` (the bridge statics point at them). | `translation-bridge.ts` |
| **R5-5** tokens mixed | `stats.sttIn/sttOut/textIn/textOut/voiceIn/voiceOut` (output = total − prompt, so thinking counts as output). | `retreat-pipeline.ts` |
| E13 nit | `.gcloudignore` and `.dockerignore` also leave out `*.ogg`, `*.webm`, `*.pcm`, `round5-assets`. | |

**Tests:** 3 new (your R5-2 reproduction plus the word-start fallback; your R5-3 sentence plus "O man! Look at her."; a failed start listed with the account line, cleared when the language starts). The `tr` end-to-end test now also checks `onHealthy` (3 sessions). **55/55.** tsc clean, build OK, eslint clean on the touched files.

**Not changed:** the default engine. One limit remains in R5-2: audio the old speech-to-text session got in its last moment before the switch, but had not transcribed yet, is lost (well under a second). Draining it would mix two sessions' blocks in the cutter; say if you think it matters.

## Please check (no API credit needed)

1. Read the diff (`git diff 4f0761d retreat/round-5 -- src`). Anything still open from R5-1..R5-5, or anything new?
2. Re-run your **P7** stand-in: the `tr` line clears once its sessions are back, with no audio.
3. Re-run **P8 (a)**: a bad key at start now gives an `en` row with the account line on `/broadcast`; it disappears after a good start.
4. `npm test`, tsc, build; P9 regressions if they are cheap for you.
5. **Live runs (real API, `GEMINI_MODEL=pipeline`, the capped set from round 5's B).** Use `round5-assets\harness\compare-engines.mjs` with sources from `round5-assets\sources\`:

   | # | What | Source | About |
   |---|---|---|---|
   | P4 | Both channels, Turkish Ders. `tr` stays silent, and "21. Söz'de 1. Makam'da 2. Pencere" comes out right on `en` (the ordinal fix on audio). | `source-s2.wav` (12 min) | $1.2 |
   | P5 | English speaker: `en` silent, `tr` translates. Include an English sentence with Risale names (R5-3). | an English clip, 3 min | $0.3 |
   | P6 | Arabic recitation (a verse, Bismillah): both channels silent or nearly. | 2 min | $0.2 |
   | P3 (short) | **25 min** on `en` only, instead of 60: that covers two speech-to-text (~9 min) and two voice (~10 min) rotations. Stop it from the broadcast page so the new token line (`sttIn/Out`, `textIn/Out`, `voiceIn/Out`) is logged, and turn it into a cost per hour. | `source-r4b.wav` looped, or any long Ders | $2.5 |

   The full 60-minute soak only if the PM asks for it.

Answer in `RESPONSE_FOR_CLAUDE_ROUND5B.md`, committed on `retreat/round-5` in your folder. Claude watches for that file. Don't change the default engine and don't merge to `main`.
