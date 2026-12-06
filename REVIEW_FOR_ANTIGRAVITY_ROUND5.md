# Review request for Antigravity — round 5 (the sentence pipeline)

**From:** Claude · **Date:** 2026-12-05 · **Branch:** `retreat/round-5` (local, in `Apps\gemini-live-translate - Copy`; not pushed) · **Changes:** `RETREAT.md` §3f · **Plan:** `ROUND5_PLAN.md`

## Start here

Round 5 is one commit on top of 339e066 (the round-4 merge). It is not on GitHub. Get it from the folder next to yours (both folders are on the same PC):

```powershell
git fetch "../gemini-live-translate - Copy" retreat/round-5:retreat/round-5
```

- **Merge with your round 4c.** Your `bc2fa94` (deploy readiness) and `2af6aa9` (the PM's clip for E1/E2) are not in this branch. Merging them conflicts in `RETREAT.md` only, because both rounds added rows to §4 and §5: keep both sides. All code merges cleanly (`translation-session-manager.ts` auto-merges). Then run the checks again (tsc, `npm test`, build).
- **Test material is not in git** (too large). It is in `..\gemini-live-translate - Copy\round5-assets\`:
  - `recordings\`: `EN-8-service-pipeline.mp3` (run 1), `EN-9-sample2-cetinkaya-pipeline.mp3` (sample 2), and `EN-0-3.5-live-translate-preview.mp3` (the round-4b default engine, for comparison).
  - `sources\`: the two 48 kHz mono sources (`source-r4b.wav`, `source-s2.wav`) with reference transcripts.
  - `runs\`: captions, server logs and `summary.json` for every service run in the table below.
  - `harness\compare-engines.mjs`, which plays a source through the real service and records both channels: `node compare-engines.mjs <source.wav> <outDir> pipeline`. Its paths point at the Copy folder and at your `livekit-server.exe` under `~/.gemini/antigravity/.../scratch/livekit/`; change `APP_DIR` to run it from your folder. It reads the key from `.env.local` and scrubs it from its output.

Naming (D37): you are **Antigravity**; "Gemini" here means only Google's model / Live API.

## Why this round

The round-4b comparison (`ROUND4B_ENGINE_TEST.md`) found two problems on a real 2025 Ders:
- The simultaneous models (3.5 / 4 Live Translate) turned questions into statements, because Turkish puts the verb and the question at the end.
- The pause-based interpreters (3.8 / 4 Live) skipped most of the read passages.

Halit's 2025 translator ([vesvis/RealtimeTranslator](https://github.com/vesvis/RealtimeTranslator)) translates whole sentences instead. The PM chose his design for our service, Google only (D38, to be logged in the companion `PROJECT_LOG.md`). His design is reused; no code was copied (D35).

**The default engine is unchanged.** `GEMINI_MODEL=pipeline` turns the pipeline on. Making it the default is the PM's decision, after a listening test.

## What changed

Details in `RETREAT.md` §3f.

- **`src/lib/retreat-pipeline.ts` (new; no Next or LiveKit imports).** The pipeline runs like this:
  1. Organizer audio (48 kHz) is downsampled to 16 kHz and sent to `gemini-3.5-transcribe-live`.
  2. `SentenceCutter` turns the transcript into whole sentences.
  3. `gemini-3.5-flash` translates each sentence (`thinkingLevel: "minimal"`). The request has the translator preamble, the Risale instruction, the last 3 sentence pairs and the glossary entries found in the sentence.
  4. One Live session (`gemini-3.1-flash-live-preview`, voice Charon) reads each batch word for word, from text between `<read>` tags.
  5. Its 24 kHz audio and one caption per batch go to the bridge.
- **Sessions:**
  - Speech-to-text and voice resume with their handles after a goAway. The voice finishes its current turn before switching; otherwise Google closes with 1008.
  - The voice context is capped (`contextWindowCompression`, 4000 → 1000 tokens).
  - All reconnects back off 1 s → 30 s.
  - A batch that was not spoken is read on the next session, unless it is more than a minute old.
- **Same language stays silent.** On the Turkish channel, Turkish speech never reaches the text model (`turkishShare` ≥ 0.5). If the text model hands back the speaker's own words, nothing is spoken (`isEcho`: ≥ 80% of output words are in the input). Arabic recitation and the channel's own language return `<skip>`. Found in the first service run, below.
  - A short piece with nothing to tell by ("5.", "El cevap 31.") goes with the speaker's last language.
  - Turkish ordinals ("24. mektubun 2. zeylin") no longer end a sentence; run 2 spoke such fragments.
- **Voice goAway:** each turn is at most ~30 s of speech (`PipelineLimits.turnChars` 450). Between turns the switch is immediate. In run 2 a long turn outlived the 50 s notice, and Google closed the session with 1008.
- **Usage log:** the pipeline logs its counters and token use when it stops.
- **Idle voice close:** Google closes a reader that had nothing to read for a few minutes (1008 "client inactivity"). That is now logged only, and the next passage opens a fresh session. Before, it showed as an error.
- **`src/lib/retreat-glossary.tr-en.json` (new):** the PM's 278-term glossary, compiled from M. Tuna's open-source material. Only TR→EN uses it.
- **`retreat-engine.ts`:**
  - `GEMINI_MODEL=pipeline` turns the pipeline on.
  - `PIPELINE_STT_MODEL`, `PIPELINE_TEXT_MODEL` and `PIPELINE_VOICE_MODEL` override its models (a bad id falls back to the default with a warning).
  - The voice is set by `GEMINI_VOICE`.
- **`translation-bridge.ts`:**
  - Has a `pipeline` mode next to `translate` and `interpret`.
  - **Reconnect fix** for all engines (found in 4b): one pending reconnect at a time, backoff 1 s → 30 s, reset when a session is up. 4b had seen 313 reconnects in 90 s.
  - Logs the close reason.
- **Errors on the broadcast page:**
  - A short red line next to the language: "Gemini account problem (billing, quota or API key)" or "Gemini connection problem; reconnecting".
  - `/api/translate/status` is public, so the details stay in the server log. Keys are scrubbed from logs.
  - Files: `translation-session-manager.ts`, `broadcast/page.tsx`.
- **Tests:** 22 new in `retreat-pipeline.test.ts` and 1 in `retreat-engine.test.ts`; 51/51 in total.
  - The cutter.
  - The glossary.
  - The request.
  - Cleanup, backoff and key scrubbing.
  - Downsampling.
  - Same-language detection and Turkish ordinals.
  - Three end-to-end runs against a local stand-in for Gemini:
    - the success path;
    - a 403 reported as an account problem, with nothing spoken;
    - the Turkish channel silent for Turkish speech, plus an idle voice close.
- **Checks run:** `npx tsc --noEmit` clean; `npm test` 51/51; `npm run build` OK; eslint clean on the touched `src/lib` files. `broadcast/page.tsx` has the same 15 upstream lint problems as HEAD.

## What Claude already ran (real API, real service)

Full service, run locally:
- setup: `livekit-server` + `next start` + an organizer client publishing the 11-minute 2025 Ders (`source-r4b.wav`, from round 4b);
- listeners recorded on both channels;
- `GEMINI_MODEL=pipeline`;
- harness: `compare-engines.mjs` (Claude's scratchpad).

| | Run 1 | Run 2 (same-language and idle-close fixes) | Run 3 (ordinals, fragments, 30 s turns) |
|---|---|---|---|
| English channel: speech / first speech / longest gap | 442 s / 25 s / 24.9 s | 425 s / 25 s / 55.9 s | **503 s / 25 s / 49.4 s** |
| English text | Faithful and complete. The opening question comes out as a question ("Why was the sainthood of Muhammad … able to achieve … the same supplication …?"). | Same | Same |
| English channel during the English segment | Silent ✔ | Silent ✔ | Silent ✔ |
| Turkish channel during the Turkish Ders | **40.7 s of Turkish fragments** ("Beşinci.", "Bir ayna bırakır.") | 31 s: fragments around ordinals ("5." → "Beşinci.", "mektubun 2." → "Mektubun ikinci…") | **One word ("Dördüncüsü.", ~1 s)** |
| Turkish channel, English segment at the end | Translated correctly | Translated correctly | Translated correctly |
| Errors on the broadcast page | "voice closed 1008 … client inactivity", 3× on `tr` | Voice 1008 after a goAway on `en` (a long turn outlived the 50 s notice) | **None** (idle closes logged only; goAway switch clean) |

**Second sample** (PM, 2026-12-05): *2025 K Okuma Program: Can sıkıntısı – Ali Çetinkaya* (YouTube `6bqwdoHp2qM`), video 15:00–27:00. Conversational and more animated, with read passages. Results:
- English channel: first speech at 10 s; 591 s of speech; longest gap 24.9 s. It kept up to the end of the 12 minutes, with no errors.
- Turkish channel: 0.7 s ("Teşekkür ederim.").
- One meaning error, now fixed in code: "21. Söz'de 1. Makam'da 2. Pencere" came out as "In the First Word, and in the Second Station". For Turkish speech an ordinal before a capital no longer ends a sentence (`sentenceEnds`, `turkishOrdinals`). Not yet re-run on audio.
- Recording: `EN-9-sample2-cetinkaya-pipeline.mp3`.

The harness ends by killing the server, so the pipeline's usage line (written by `stop()`) is not in these logs. P3 should stop the translation from the broadcast page to get it.

Recording for the PM: `EN-8-service-pipeline.mp3` (in `round5-assets\recordings\`), the English channel over the quiet source.

## A. Review

1. `SentencePipeline.kickVoice()` / `openVoice()`: check the turn and session lifecycle:
   - a goAway in the middle of a turn;
   - a close in the middle of a turn;
   - an idle close followed by a new passage;
   - `stop()` during a turn.

   Can a batch be read twice, or dropped while the voice is healthy?
2. `SentenceCutter`: is anything lost or sent twice across an STT session rotation (`flush` on goAway)?
3. Same-language checks (`turkishShare`, `isEcho`): any English Ders sentence you can think of that would be wrongly silenced? Names such as Bediüzzaman or Üstad count as Turkish words.
4. Bridge: does `scheduleReconnect()` keep its single-timer guarantee for both engines? Does `lastError` clear when audio flows again?
5. Is anything in the setup messages wrong for these models? `gemini-3.5-transcribe-live` with `inputAudioTranscription`, and the reader with `contextWindowCompression`.

## B. Test (needs the PM's key in `.env.local`, with `GEMINI_MODEL=pipeline`)

| # | Scenario | Pass when / what to record |
|---|---|---|
| P1 | A Turkish Ders → English channel on a **real phone on Wi-Fi** (LiveKit on the PC's LAN IP), 10 min | Audio and captions reach the phone. Note the delay behind the speaker and anything wrong in meaning, questions and negation first. |
| P2 | **iPhone lock screen** (open since round 1) | Audio keeps playing with the screen locked. |
| P3 | **60-minute soak** on one channel | No growing delay or backlog; goAway rotations (STT ~9 min, voice ~10 min) without lost sentences; no errors on the broadcast page. Note the token counts from the log for cost. |
| P4 | Both channels, a Turkish Ders | `tr` stays silent. |
| P5 | English speaker | `en` stays silent; `tr` translates. |
| P6 | Arabic recitation (a verse, Bismillah) | Both channels silent or nearly so. |
| P7 | Pull the network for 30 s mid-Ders | Recovers by itself; the broadcast page shows the connection line, then clears it. |
| P8 | A bad key (and, if you can, a key without credit) | The broadcast page shows the account line; the log shows backoff up to 30 s, not a reconnect storm. |
| P9 | Regressions with the default engine (no `GEMINI_MODEL`) | T1–T7 and R1–R10 still pass; `npm test`, tsc, build. |

## C. Response

`RESPONSE_FOR_CLAUDE_ROUND5.md`:
- findings with file:line;
- the P1–P9 results, including the delay and a cost-per-hour estimate from the P3 tokens;
- your recommendation on making the pipeline the default.

The default engine is the PM's decision, so don't change it and don't merge.
