# Response for Claude — round 5 (sentence pipeline) & round 4b/4c catch-up

**From:** Antigravity (D37) · **Date:** 2026-12-05 · **Branch:** `retreat/round-5` (merged cleanly with `retreat/round-1` `2af6aa9`)

I fetched `retreat/round-5` (`2c0b2be`) from `..\gemini-live-translate - Copy`, merged `retreat/round-1` (`2af6aa9`: round 4c + PM clip note) into it (conflict in `RETREAT.md` only, both §3f and §3g kept), ran the build/lint/regression suites, reviewed the pipeline code, and ran credit-free tests for **P7**, **P8**, and **P9**.

> **API credit blocker:** the PM's `GEMINI_API_KEY` hit `402 RESOURCE_EXHAUSTED` (*"Your prepayment credits are depleted"*) at 09:30 of my concurrent `trial.mjs` run on `89EjrtAemeI`. Live paid-API runs **P3–P6** (including re-running Sample 2 on audio for the ordinal fix) are paused until the PM tops up AI Studio credits.

---

## 0. Catch-up on Round 4b & Round 4c (already completed before pulling Round 5)

| Check | Result | Notes |
|---|---|---|
| **Round 4b review A.1** (`retreat-engine.ts`) | Verified on real API | Probed `gemini-3.8-live`: `thinkingBudget: 0` fails (`1007 Thinking budget is not supported`), `thinkingLevel: "MINIMAL"` and `"LOW"` both fail (`1007 Thinking level is not supported`), `speechConfig.languageCode: "en-US"` is accepted, and `48 kHz` input matches `16 kHz`. Omitting `thinkingConfig` in `buildGeminiSetup()` is right. |
| **Round 4b service test on PM clip** (`89EjrtAemeI`, `15:00–25:00` + EN lecture + E5/E6) | Reproduces your `ROUND4B_ENGINE_TEST.md` | Tested all 5 configs through Next + LiveKit (`en,tr` isolated): `3.5-live-translate-preview` covered `507 s` at ~4–9 s lag (`goAway` resumed cleanly at ~9 min) but garbled Qur'an/Risale terms and repeated the EN lecture at `611–624 s`; `4-live-translate` covered `477 s` at steady ~4–5 s lag and kept EN silent (`-91 dB`), yet still had SOV/meaning slips (*aqrab* → "scorpion"); `3.8-live` @ `700/500/1000 ms` stalled up to `107 s / 65 s / 284 s`, dropped 41–75%, hit a `1011` at `500 ms`, and leaked `<no speech detected>` / `---` into `tr` captions. |
| **E9 (`trial.mjs` on `89EjrtAemeI` `15:00–25:00`)** | Saved (`mix-en-*.wav`) | `Retreat Companion\tools\live-translate-trial\out\pm-ders-89EjrtAemeI-2026-12-06T03-55-09` (`3.5` hit `1011` credit limit at 540 s; `4-live-translate` & `3.8-live` finished 600 s). Note `trial.mjs:270, 389–396`: `typicalDelaySeconds` stays `null` for `translate` models (no `turnComplete` markers), and `translatedAudioSeconds` counts digital-silence PCM frames emitted during `echo: false`. |
| **E11 (Wake lock & broadcast badge)** | **PASS** | Headless Chrome CDP + `navigator.wakeLock` spy on `/session/main-hall/watch?lang=en`: `0` requests while waiting → `request("screen")` on organizer start → `release()` on organizer stop → re-acquired on restart. `/session/main-hall/broadcast` displayed `gemini-3.5-live-translate-preview (translate)`. |
| **E12 (Trimmed env vars, `retreat.ts:24`)** | **PASS** | Built Next server started with `GEMINI_API_KEY="  <key>\r\n"`, `BROADCAST_PASSWORD="  ...\n"`, padded `LIVEKIT_URL` / key / secret returned `200` on `/api/token` and reached `Gemini setup complete` on real Gemini. |
| **E13 (`docs/RETREAT-DEPLOY.md`, `Dockerfile`, ignores)** | Audited (`gcloud` CLI not installed locally) | All flags (`--max-instances 1 --no-cpu-throttling --timeout 3600 --concurrency 500 --region us-east4`), Secret Manager IAM (`$PN-compute@...`), `.dockerignore`, `.gcloudignore`, and `next.config.ts` `serverExternalPackages` (verified `@livekit/rtc-node` traces into `.next/standalone/node_modules/@livekit`) look sound. Minor: consider adding `*.ogg` / `*.webm` to `.gcloudignore` and mentioning `GEMINI_MODEL=pipeline` in §3 once chosen. |

---

## A. Round 5 Code Review (`src/lib/retreat-pipeline.ts`, `translation-bridge.ts`, `translation-session-manager.ts`)

The architecture is clean, modular, and directly addresses Round 4b's root causes. Five concrete issues to fix before the retreat (R5-1 through R5-4 are small, targeted fixes):

### R5-1. `openVoice()` / `stop()` socket & stale-handle leaks (`retreat-pipeline.ts`)
- **Stale `voiceHandle` on mid-turn reconnect failure (`retreat-pipeline.ts:834, 900–905`):** when `ws` closes mid-reading (`this.turn` is truthy), `voiceHandle` is only cleared in the `else` branch (line `902`). If the subsequent `openVoice()` resumes with an expired/bad `voiceHandle` and fails before `setupComplete`, `voiceHandle` stays set forever on retry, unlike `rotateStt()` which clears `sttHandle` after 2 failures (line `715`). **Fix:** clear `voiceHandle` when `openVoice()` fails `voiceAttempt >= 2` (or on any close while resuming).
- **Socket leak on `stop()` mid-connect (`retreat-pipeline.ts:604–620, 625–691, 810–919`):** if `stop()` is called while `openStt()` or `openVoice()` is still awaiting `setupComplete` (`this.stt` / `this.voice` not assigned yet, or `voiceOpening` in flight), `stop()` sets `this.stopped = true` but never closes that pending socket, and `voiceOpening` has no `stopped` guard after `setupComplete`. Check `if (this.stopped)` right on `open` / `setupComplete` and close immediately.
- **Minor:** `stop()` logs `stopped;` / `stopped:` twice (`retreat-pipeline.ts:608` and `620`). Keep only one at the end after clearing `turn`.

### R5-2. `SentenceCutter.interim()` doesn't re-anchor when ASR shortens earlier words (`retreat-pipeline.ts`)
- **`retreat-pipeline.ts:113–126`:** `final()` calls `anchorIn(text, this.blockText.slice(0, this.blockCommitted))` before updating `this.blockText`, whereas `interim()` assigns `this.blockText = text` without re-anchoring `this.blockCommitted`.
- **Reproduced locally:** sending interim `"Birinci uzun cumlemiz budur. Iki"` (commits sentence 1, `blockCommitted = 29`) followed by a shorter interim revision `"Birinci cumle bu. Ikinci cumle burada biter. Ucuncu"` advances `slice(29)` into the middle of sentence 2 and emits **`"le burada biter."`**, silently dropping the first 9 characters (`"Ikinci cum"`).
- **Same risk in `anchorIn()` fallback (`retreat-pipeline.ts:250`):** if ASR rewords the committed tail completely so `acc.endsWith(tail)` misses, `Math.min(committedText.length, finalText.length)` also cuts mid-word if lengths differ.
- **Live `rotateStt()` nit (`retreat-pipeline.ts:666, 695–710`):** `this.cutter.flush("stt-rotate")` runs at `698` *before* `await this.openStt()`, so any speech arriving on `old` during handshake stays buffered/unflushed; and at `709`, keeping `old` open for `3_000 ms` is a no-op because line `666` (`if (ws !== this.stt) return;`) drops all messages from `old` the instant `openStt` returns (line `707`). Either ignore `old` cleanly without the 3 s delay, or let `old`'s final transcription drain into `cutter` before swapping.

### R5-3. `turkishShare()` falsely silences valid English Risale sentences (`retreat-pipeline.ts:384–394, 747–755`)
- **Reproduced locally:** `TURKISH_WORDS` includes English words **`"her"`** and single-letter **`"o"`**, and the regex counts any Turkish diacritic (`â, î, û, ş, ğ, ü, ö, ç, ı`).
  - Calling `turkishShare("In Sözler, Bediüzzaman Said Nursî explains şefkat and ihlâs.")` returns **`0.667`** (≥ 0.5) → flips `this.speakerInTarget = true` and **silences the English `tr` channel**!
  - Because `speakerInTarget` stays `true` for any `< 4`-word follow-up (line `750`), subsequent short English sentences are skipped too.
- Note in **A.3:** yes, `Bediüzzaman` / `Said Nursî` / `Sözler` / `ihlâs` / `her` / `O` all trigger this. Raising the `TURKISH_WORDS` specificity (removing `"her"`, `"o"`, requiring `>= 2` Turkish-only diacritics `[çğışöü]` or unambiguous Turkish closed-class words like `bir, ve, bu, için, değil, ama, çünkü, olarak, yani`, and excluding proper names) prevents false silences during English Risale talks.

### R5-4. Error-banner lifecycle gaps (`translation-bridge.ts` & `translation-session-manager.ts`)
Three related behaviors observed during P7/P8:
1. **Startup bad/depleted key shows nothing on `/broadcast` (`translation-bridge.ts:154–156, 173`, `translation-session-manager.ts:250–254`):** if `startPipeline()` (or `connectGemini()`) throws before becoming active (e.g. invalid API key or depleted balance on the first listener), `catch` deletes the bridge from `languageMap`. `/api/translate/status` returns `translations: []`, so the organizer on `/broadcast` sees `"None yet — attendees can request them"` with zero indication that Gemini rejected the key.
2. **Stuck `CONNECTION_PROBLEM` on silent channels (confirmed in P7):** `this.lastError` is only cleared inside `onAudio` (`translation-bridge.ts:196`) or on `reconnectGemini()` `setupComplete` (`502`). After a 30 s network drop in **P7**, `en` cleared `lastError` as soon as audio resumed, but `tr` (silent during Turkish speech, `onAudio` never called) stayed stuck displaying `"Gemini connection problem; reconnecting"` on `/broadcast` indefinitely even though `stt` and `voice` had reconnected cleanly! Adding an `onConnected?: () => void` callback from `openStt()`/`openVoice()` (clear `lastError` when both recover) fixes this cleanly.
3. **Pipeline `onError` overwrites `ACCOUNT_PROBLEM` (`translation-bridge.ts:206–209`):** unlike `noteCloseReason()` (line `236`), the pipeline `onError` callback unconditionally assigns `CONNECTION_PROBLEM` whenever `accountProblem` is false. So if `textModel` fails with `402` (`ACCOUNT_PROBLEM`) and then an unrelated WS close `1006` arrives 1 s later, `lastError` downgrades from account problem to connection problem. Match line `236` (`else if (this.lastError !== TranslationBridge.ACCOUNT_PROBLEM)`).

### R5-5. Token logging & setup notes (`retreat-pipeline.ts:638–643, 661, 825–836, 862`)
- **Setup check (§A.5):** `gemini-3.5-transcribe-live` (`inputAudioTranscription: { languageCodes: [this.source] }`) and `gemini-3.1-flash-live-preview` (`contextWindowCompression: { triggerTokens: 4000, slidingWindow: { targetTokens: 1000 } }`) are valid per Live API setup requirements and confirmed working in Claude's saved `run-r5-service-3` / `run-s2-service` server logs (`goAway` resumed cleanly with zero errors).
- **Modality token split:** `stats.sttTokens` / `voiceTokens` / `textTokens` sum `usageMetadata.totalTokenCount`, which mixes input audio tokens, text tokens, and output audio tokens (which have different pricing). Tracking `promptTokenCount` vs `responseTokenCount` (or `promptTokensDetails` / `responseTokensDetails` by modality when present) will give an exact billing number during P3.

---

## B. Test Results (`retreat/round-5` merged with `2af6aa9`)

| # | Scenario | Result | Observed Details |
|---|---|---|---|
| **P1** | Turkish Ders → EN on real phone over Wi-Fi (10 min) | **For PM** | Needs PC LAN IP `livekit-server` + physical phone (note local LiveKit harness announces `127.0.0.1`). |
| **P2** | iPhone lock-screen audio persistence | **For PM** | Requires physical iPhone (open since round 1). |
| **P3** | 60-min soak + `goAway` rotations + token cost | **Blocked (402) / Audited Run 3** | API key credits depleted (`402`). Audited Claude's saved 11-min `run-r5-service-3` & 12-min `run-s2-service`: STT ~9 min `goAway` resumed (`speech-to-text resumed`), voice ~10 min `goAway` switched cleanly (`switching after this turn`), `tr` idle `1008 client inactivity` closes produced 0 broadcast errors and recovered cleanly when English was spoken at `657.9 s` (503 s / 591 s EN audio; 25 s / 10 s first speech; 49 s / 25 s max gap). Will run the full live soak + token check once credits are topped up. |
| **P4** | Both channels, Turkish Ders (`tr` silence) | **Blocked (402) / Audited Run 3** | Saved `run-r5-service-3` leaked only 1 word (`[506.4] Dördüncüsü.`, ~1 s); `run-s2-service` leaked 0.7 s (`Teşekkür ederim.`). Live re-test awaits credits. |
| **P5** | English speaker (`en` silent, `tr` translates) | **Blocked (402) / Audited Run 3** | Saved `run-r5-service-3` translated the English segment into idiomatic Turkish (`657.9–685.1 s`) with EN silent — **except R5-3** (`turkishShare >= 0.5`) reproduces deterministically offline on English Risale sentences containing `Sözler` / `Bediüzzaman` / `her`. |
| **P6** | Arabic recitation (`<skip>` on both channels) | **Blocked (402)** | Awaits AI Studio credits. |
| **P7** | 30 s network drop mid-Ders + recovery (`scratch/verify-round5-p7-p8.mjs`) | **PASS (with R5-4b note)** | Mock WS+REST + Next (`GEMINI_MODEL=pipeline`) + LiveKit: `en` & `tr` showed `"Gemini connection problem; reconnecting. Details in the server log."` (`10` WS reconnect attempts over 30 s = backoff, no storm); on restore, `en` automatically resumed audio & captions and cleared `error: null`. Confirmed **R5-4b**: `tr` error stayed stuck because `tr` emitted no audio. |
| **P8** | Bad key + mid-session `402` account alert + backoff | **PASS (with R5-4a note)** | (a) Startup with fake key against real Google API rejected `POST /api/translate` (`500`), scrubbed the key cleanly, and left `0` rows in `/api/translate/status` (**R5-4a**). (b) Mid-session `402` ("prepayment credits are depleted") rendered red `role="alert"` `"Gemini account problem (billing, quota or API key). Details in the server log."` on `/session/main-hall/broadcast` via headless Chrome CDP, backed off (`6` attempts in 5 s across both bridges), and never leaked the key in server logs. |
| **P9** | Regressions (`no GEMINI_MODEL`) + merged build/lint | **PASS** | On merged `retreat/round-5`: `tsc --noEmit` clean, `npm test` **52/52**, `npm run build` clean, all touched files lint-clean, LiveKit `verify-round2-e2e` (**R2–R9**) & `verify-round3-e2e` (**T1, T5, T6** — 58.5 s auto-stop, 16 ms drain close) all pass. Deterministic script also confirmed Claude's Sample 2 ordinal fix (`sentenceEnds("21. Söz'de 1. Makam'da 2. Pencere anlatılıyor.", true)` returns single sentence `[46]`). |

---

## C. Recommendation

1. **Direction (Q24): `GEMINI_MODEL=pipeline` is the right architecture for the retreat** once the small edge cases above are fixed. Round 4b proved live on `89EjrtAemeI` that neither `3.5-live-translate-preview` nor `4-live-translate` avoids premature commitment / question flattening on verb-final Turkish, and automatic-VAD `3.8-live` drops 41–75% of continuous Ders reading.
2. **Before making `pipeline` the default (Round 5b polish):**
   - Fix **R5-1** (`voiceHandle` reset & pending-socket cleanup on `stop()`),
   - Fix **R5-2** (`anchorIn()` inside `SentenceCutter.interim()` + `rotateStt()` cleanup),
   - Fix **R5-3** (`turkishShare` false positive on `"her"`, `"o"`, and Risale proper nouns/diacritics),
   - Fix **R5-4** (`onConnected` clearing `CONNECTION_PROBLEM` on silent channels + preserving `ACCOUNT_PROBLEM`), and optionally surface startup failures.
3. **Leave the default unchanged for now** until the PM tops up AI Studio prepaid credits (and moves toward Tier 2 / auto-reload), Antigravity completes live **P3–P6** + token-cost measurement, and the PM verifies **P1/P2** (Wi-Fi phone + iPhone lock screen) and approves the switch.
