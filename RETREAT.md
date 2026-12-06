# Retreat live translation — project notes

**Fork of** Google's [`gemini-live-translate-livekit`](https://github.com/google-gemini/gemini-live-translate-livekit) (Apache-2.0) · **for** the 2026 Winter Retreat, Tue Dec 22 – Wed Dec 30, Ocean City MD · **PM** = repo owner · **agents** = Claude and Antigravity, taking turns (see `AGENTS.md`). **Gemini** here means Google's model / Live API only; rows and files from rounds 1–3 call the agent "Gemini" (renamed by the PM, D37).

## 1. What it does here

One organizer laptop in a hall sends the hall audio (mixer line-out or a tab playing the livestream). Guests open the listener link on their phones and pick **English** or **Türkçe**:

- a Turkish Ders is heard on the English channel;
- an English lecture is heard on the Turkish channel;
- each channel stays silent while the speaker already speaks its language (echo off, D34).

Each language uses **one** Gemini 3.5 Live Translate session per hall, shared by all its listeners. Audio reaches phones over WebRTC (LiveKit). Captions come through the same connection.

Guests reach it from the retreat app's **Live Translation** tab, which embeds `https://<host>/session/main-hall/watch`. The app adds `?lang=en|tr` (its UI language).

## 2. Decisions that apply (from `retreat-companion/PROJECT_LOG.md` §3)

| ID | Decision |
|---|---|
| D33 | Speaker-like AI voice is fine; **no recordings**; Ders 1 / Ders 2 first, Mutala'a nice to have; ladies' channel to confirm. |
| D34 | Engine = **Gemini 3.5 Live Translate, both directions** (TR→EN and EN→TR). |
| D35 | This work stays separate from the 2025 author's repo; the Risale glossary is credited to the 2025 work. |
| D38 (2026-12-05, to log in the companion) | Engine: a **sentence pipeline** in our service, reusing the design of Halit's 2025 translator ([vesvis/RealtimeTranslator](https://github.com/vesvis/RealtimeTranslator)), not his server; **Google only** (one key). The default engine stays 3.5 Live Translate until the PM decides after listening. The PM invites Halit as a contributor. |
| D28 / D29 | "Main Hall / Ana Salon", never "ballroom". Labels follow the app language (`?lang=`). |

Open questions (ask the PM there, don't guess): which sessions get English → Turkish (Q22), and whether the ladies' side needs its own channel (Q21).

## 3. Changes from upstream (round 1, Claude)

| Area | Change | Files |
|---|---|---|
| Channels | Fixed hall channels `main-hall` (Main Hall / Ana Salon) and `grand-ii`. They always exist, so the listener links never change. Organizers can only broadcast to these; unknown ids → 400/404. | `src/lib/retreat-channels.ts`, `translation-session-manager.ts` (`getSession`), `api/sessions` |
| Languages | Only `en` and `tr`. Each target language gets its own **Risale system instruction** (glossary, honorifics, terms kept as-is). `echoTargetLanguage` is **off** (env `ECHO_TARGET_LANGUAGE=true` turns it on). | `src/lib/retreat.ts`, `translation-bridge.ts`, `api/translate` |
| Security | `BROADCAST_PASSWORD` is **required in production**: without it nobody can broadcast. Constant-time compare. Sent in header `x-broadcast-password`, not the URL. **Ending a session now needs the password** (upstream: anyone). Listener tokens only for `attendee-<id>` identities, so a guest can't join as `organizer-host` or `translator-en`. Organizer tokens only for the fixed channels. | `src/lib/retreat.ts`, `api/token`, `api/sessions`, `api/sessions/[sessionId]`, `api/auth/status`, broadcast page |
| Bug fix (upstream) | When many listeners request the same language at once (everyone waiting when the Ders starts), upstream started several `translator-<lang>` bridges with the same identity, which knock each other out. Now they share the first one (`starting` promise map). | `translation-session-manager.ts` |
| Listener page | Rewritten: two big **English / Türkçe** buttons (the tap also unlocks audio), labels in TR/EN from `?lang=`, channel name ("Ana Salon"), **captions-only** mode, larger adjustable text (20 px default), plain status ("Translation starts when the speaker begins…"), and **automatic rejoin**: when the organizer's laptop drops and comes back, the server has stopped the bridge, so the page requests it again. Disclaimer that it is machine translation. | `src/app/session/[id]/watch/page.tsx`, `src/lib/retreat-i18n.ts` |
| Broadcast page | **Input picker** (choose the mixer / USB interface) and a **"Mixer / line feed"** option, on by default, which turns off browser echo cancellation, noise suppression and auto gain for a clean feed. The channel name is shown, along with a hint to paste the (fixed) link into the app once. | `src/app/session/[id]/broadcast/page.tsx` |
| Home page | Lists the hall channels with **Listen** and **Organizers: broadcast**, instead of the "create session" form. | `src/app/page.tsx` |
| Other | `GEMINI_WS_URL` env for testing the bridge against a local stand-in; `.env.example`; `npm test` (7 unit tests); unused `LanguageSelector` removed; title. | |

**Verified (Claude, cloud container):**
- `tsc`, 7/7 unit tests, `next build`;
- lint clean for every touched retreat file (the repo total went from upstream's 20 problems to 15, all in untouched upstream code);
- 17 API access checks against the production server (passwords, identities, channels, languages);
- phone-size screenshots of the home, listener (TR/EN, start and waiting states), unknown-link and broadcast-password pages, with no horizontal scroll.

**Not verified:** anything that needs a running LiveKit server or a real Gemini key. The cloud session can't run either. That is the main job of round 1 for Antigravity (§4).

## 3b. Round 2 (Claude): fixes for Antigravity's round-1 findings

| Finding | Fix | Where |
|---|---|---|
| A.3a (High) organizer mute/unmute inflated listener counts, so bridges never stopped | The listener page tracks **present** (organizer in the room) separately from **sending** (unmuted). Only a departure resets the translation, matching the server, which stops bridges only on disconnect. The first request waits for audio; switching works any time. | `watch/page.tsx` |
| A.1a (High) unsubscribe / organizer leaving during start-up | Leaves during start-up are **counted** on the `starting` entry, not torn down. When start finishes, the count is reconciled, and the bridge stops at once if nobody is left. `TranslationBridge.start()` aborts after each step if it was stopped meanwhile. | `translation-session-manager.ts`, `translation-bridge.ts` |
| A.1b failed start leaked the bot / socket | `start()` calls `stop()` on any failure. `connectGemini` settles once and always clears its interval and timeout. | `translation-bridge.ts` |
| A.1c waiting callers could get a closed bridge | Waiting callers get an error unless the bridge is `active`. The dead "reuse" branch in `createOrReuse` was removed. | `translation-session-manager.ts` |
| A.2a guest could reuse another guest's identity | **The server picks listener identities** (`attendee-<12 hex>`); the client's `identity` is ignored for listeners. | `api/token/route.ts` |
| A.3b failed switch tore down the previous language | Leave the previous language only **after** the new one is up. | `api/translate/route.ts` |
| A.3c pagehide + unmount double unsubscribe | Clear the active language before sending the beacon. On back/forward-cache restore, join again. | `watch/page.tsx` |
| A.4a–c prompts | Stay silent during Arabic recitation; stateless name mappings (no "first time"); EN: start at clause breaks instead of waiting long, TR: keep up with long English sentences. Same text in `retreat-companion/tools/live-translate-trial/` (checked identical). A.4d (pronunciation) added to the trial's scoring sheet. | `retreat.ts` |
| A.5a goAway cut-off | The old socket keeps delivering audio and captions for 8 s after the swap (its `setupComplete` / `goAway` / resumption messages are ignored), then closes. | `translation-bridge.ts` |
| A.5b captions stayed dimmed | On `turnComplete`, a final marker (possibly empty) is sent for any segment that showed text. | `translation-bridge.ts` |
| #8 wake lock in the app frame | `retreat-companion`: module iframe `allow` gains `screen-wake-lock` (its R32-3). `http://localhost` module URLs are still rejected there on purpose (production uses https). | other repo |

New: `src/lib/translation-session-manager.test.ts`, with 8 tests of the bridge book-keeping against a fake bridge (`node --experimental-test-module-mocks`). Checks: tsc, **15/15** tests, build, touched files lint-clean.

## 3c. Round 3 (Claude): fixes for Antigravity's round-2 findings

| Finding | Fix | Where |
|---|---|---|
| R2.1 old bridge stopping late could delete a newer one | `removeTranslation` removes the map entry **before** awaiting `stop()`. `onStop` only removes the entry if it is still the same bridge. 2 new regression tests (they fail on round-2 code, checked). | `translation-session-manager.ts`, `…test.ts` |
| R2.2 dead tabs / lost Wi-Fi never say goodbye | Each bridge checks every 15 s for guests in the room who follow its language (`attendee-*` with `language` attribute). If there are none for **45 s**, it stops itself. The count doesn't have to be right for the money to stop. | `translation-bridge.ts` (`checkListeners`) |
| R2.3 network switch / terminal disconnect | The `language` attribute is re-sent on `Reconnected`. When LiveKit gives up (`onDisconnected`), the page fetches a fresh token and rejoins after 2 s, keeping the chosen language. A **"Tap to turn on the sound"** button (LiveKit `StartAudio`) appears only if the phone blocks audio after rejoining. | `watch/page.tsx`, `retreat-i18n.ts` |
| (new) self-repair | If our translator has been missing from the room for **12 s** while the organizer is there (stopped by the empty-room check, crashed, or we were away), the page asks for it again. This pairs with R2.2: a phone that comes back after 45 s recovers by itself. | `watch/page.tsx` |
| R2.4 drain sockets on stop | Draining sockets and their timers are tracked; `stop()` closes them at once. The listener check interval is cleared too. | `translation-bridge.ts` |

Checks: tsc, **17/17** tests, build, touched files lint-clean.

## 3d. Round 4 (Antigravity): real Gemini 3.5 Live API E2E + P0 WebRTC audio fix

| Finding | Fix | Where |
|---|---|---|
| R4-1 (P0) listeners heard loud static | `@livekit/rtc-node` `AudioFrame` ignores `byteOffset`; Gemini's 40 ms (1920-byte) chunks decode into Node's shared 8 KiB Buffer pool at `byteOffset > 0`, so random slab memory was played. New `decodePcm16()` copies into a zero-offset `ArrayBuffer`. Regression test added. | `retreat.ts`, `translation-bridge.ts`, `retreat.test.ts` |
| R4-2 same-language speech | Explicit "stay silent when the speaker already uses the target language" sentence in both prompts (backs up `echoTargetLanguage: false`). Needs sync to `retreat-companion` trial prompts. | `retreat.ts` |

Real model `gemini-3.5-live-translate-preview` verified TR→EN (62.6 s Ders) and EN→TR (31.8 s lecture) through `livekit-server` + WebRTC: ~3.3–3.9 s first-word latency, Risale glossary followed both ways, same-language channel silent. Checks: tsc, **18/18** tests, build, touched files lint-clean. Details in `REVIEW_FOR_CLAUDE_ROUND4.md`.

## 3e. Round 4b (Claude): engine switch, to compare Gemini models on real speech

**Why:** the 2025 translator's author compared his pipeline with 3.5 Live Translate on a Ders clip and found Gemini's English fragmentary (missing verbs, one meaning inversion). 3.5 interprets *while* the speaker talks, and Turkish puts the verb last. His comparison tool defaults to `gemini-3.8-live`, a general Live model used as an interpreter that speaks **after each pause**. The PM asked for a round to test that here. Which engine the retreat uses stays the PM's decision (companion `PROJECT_LOG.md` Q24).

| What | Where |
|---|---|
| `GEMINI_MODEL` picks the model; default unchanged (`gemini-3.5-live-translate-preview`). Ids containing `live-translate` use Google's translator (`translationConfig`); any other id runs as an **interpreter**. Read once at start-up; bad values fall back to the default with a logged warning. | `retreat-engine.ts` `engineConfig()` |
| Interpreter setup: the Risale instruction with an **interpreter preamble** in front (one-way, never answer, silent for the channel's own language and Arabic recitation); prebuilt voice (`GEMINI_VOICE`, default Charon); Google's pause detection with `silenceDurationMs` (`GEMINI_SILENCE_MS`, default 700, 200–3000) and optional `endOfSpeechSensitivity` (`GEMINI_END_SENSITIVITY`); `activityHandling: NO_INTERRUPTION` so the next sentence doesn't cut off the interpretation; `contextWindowCompression.slidingWindow` for hour-long sessions; input + output transcription. Field names from `@google/genai` 3.7.0 types. | `retreat-engine.ts` `buildGeminiSetup()`, `interpreterPreamble()` |
| The bridge builds its setup there (translate setup byte-for-byte as before, covered by a test). Start-up log names the engine. | `translation-bridge.ts` |
| Status API and broadcast page show the engine next to each language, e.g. `gemini-3.8-live (interpret, Charon, 700 ms pause)`. | `translation-session-manager.ts`, `api/translate/status`, `broadcast/page.tsx` |
| `.env.example` documents the new settings. | `.env.example` |
| Companion repo: the recording trial runs several models side by side on the same audio (`--model a,b`, `--pause`, `--voice`) and reports a rough typical delay; same preamble text (checked identical). | `retreat-companion/tools/live-translate-trial/` |

**Verified (Claude, cloud container):** tsc; **27/27** tests before merging 4a, **28/28** after (10 new engine tests incl. "default setup unchanged", 1 new manager test); build; new/changed lib files lint-clean (the broadcast page keeps upstream's 15 problems, none new). Trial tool run against a local stand-in for the Live API with both models at once: each session got the right setup (translate: `translationConfig`; 3.8: voice, 700 ms pause, `NO_INTERRUPTION`, sliding window, preamble), goAway resume still works, separate output files per model.

**Not verified:** anything with real Gemini (no key in the cloud session; Google's docs site is also blocked here, so model behaviour comes from the SDK types and Google's search snippets, not the docs). Open questions for the real test are in `REVIEW_FOR_ANTIGRAVITY_ROUND4.md` §B.

## 3f. Round 4c (Claude): getting ready to deploy (any engine)

While Antigravity was out of tokens, Claude did work that doesn't depend on the engine choice.

| What | Where |
|---|---|
| **Wake lock only while the organizer is broadcasting.** The retreat app keeps the guest page mounted all day; holding the screen awake while merely *waiting* kept guests' phones from sleeping (battery, and LiveKit minutes for idle connections). The lock is taken when the organizer appears and released when they leave; a lock that resolves after the page moved on is released at once. | `session/[id]/watch/page.tsx` |
| **Settings are trimmed.** A key, URL or password pasted into Secret Manager with a trailing newline or space no longer breaks Gemini, LiveKit or the password check (`envValue()`). | `retreat.ts`, `translation-session-manager.ts`, `api/token/route.ts` |
| **No env file goes into the image or the upload.** `.dockerignore` left out only `.env.local`; it now leaves out every `.env*` except `.env.example`, plus recordings. New `.gcloudignore` does the same for `gcloud run deploy --source .`. | `.dockerignore`, `.gcloudignore` |
| **Deploy and day-of runbook** for the PM (Windows PowerShell): LiveKit Cloud, Secret Manager, the `gcloud run deploy` settings this service needs and why, the 10-minute check, linking it into the app, the organizer's checklist, costs, troubleshooting, teardown. | `docs/RETREAT-DEPLOY.md` |

**Verified (Claude):** tsc; **29/29** tests (1 new: trimmed settings); build; touched files lint-clean except upstream's existing problems.

**Not verified:** the runbook has not been run against a real Google Cloud project (no access from Claude's session). The wake lock was checked by reading the code, not on a phone.

## 3g. Round 5 (Claude): the sentence pipeline (`GEMINI_MODEL=pipeline`)

**Why:** in round 4b (`ROUND4B_ENGINE_TEST.md`) the simultaneous models turned the Ders's questions into statements, and the pause-based interpreters skipped most of a read passage. Halit's 2025 translator ([vesvis/RealtimeTranslator](https://github.com/vesvis/RealtimeTranslator)) waits for whole sentences, and his comparison scored it 9/10 against 5.5/10 for 3.5 Live Translate. The PM chose that design in our service, on Google only (D38). Prototype runs on the same 11-minute Ders: the opening question and the other meaning-critical sentences came out right; English starts ~7 s after each Turkish sentence ends (median).

```
organizer audio 48 kHz ─▶ (÷3) 16 kHz ─▶ gemini-3.5-transcribe-live (streaming, punctuated)
  ─▶ SentenceCutter: . ? ! once the next words start or the block ends; a pause of 2.5 s flushes; a run-on is cut at a comma after 20 s
  ─▶ gemini-3.5-flash (thinking "minimal"): translator preamble + the Risale instruction + previous 3 pairs + glossary entries found in the sentence
  ─▶ one Live session (gemini-3.1-flash-live-preview, voice Charon) as a reader: reads each batch word for word
  ─▶ the bridge's publishTranslatedAudio (decodePcm16) + one caption per spoken batch
```

| What | Where |
|---|---|
| `GEMINI_MODEL=pipeline` selects it; `PIPELINE_STT_MODEL`, `PIPELINE_TEXT_MODEL`, `PIPELINE_VOICE_MODEL` override the models (bad ids → default + warning); voice = `GEMINI_VOICE`. Broadcast page shows `sentence pipeline (Charon)`. The default engine is unchanged. | `retreat-engine.ts` |
| The pipeline: sentence cutter (carries a block's unfinished tail into the next block; never sends text twice when the final rewords the interim; timing fix: a tail is timed from the last sentence, not the block start), glossary lookup (whole words, suffixes on terms of 5+ letters, speech-to-text variants), translate request, `<skip>` for Arabic recitation and the channel's own language, markdown stripped before speaking, reader-voice session. TR→EN uses the glossary; EN→TR (the `tr` channel) uses the same pipeline without it. No Next/LiveKit imports. | `retreat-pipeline.ts` (new) |
| Sessions: speech-to-text and voice resume with their handles on goAway (the voice finishes its turn first; Google closes a session with 1008 if the client keeps using it after goAway). Voice context capped (`triggerTokens` 4000 → 1000): without it each turn re-read the whole history (819k input tokens in 11 min; 253k with the cap). A batch that was not spoken when a voice session dropped is read on the next one, unless it is over a minute old. | `retreat-pipeline.ts` |
| **Reconnect fix (found in 4b):** one reconnect at a time, backoff 1 s → 30 s, reset when a session is up (4b saw 313 reconnects in 90 s when the key ran out of credit). The same backoff in the pipeline's sessions. | `translation-bridge.ts`, `retreat-pipeline.ts` |
| **Errors on the broadcast page:** a short line next to the language, "Gemini account problem (billing, quota or API key)" or "Gemini connection problem; reconnecting". The details stay in the server log, because `/api/translate/status` is public. Keys are scrubbed from logs. A failed translation is never spoken. | `translation-bridge.ts`, `translation-session-manager.ts`, `broadcast/page.tsx` |
| **Fixes from the full-service runs** (real API, LiveKit, both channels):<br>• **Same language stays silent.** The `tr` channel spoke Turkish fragments during the Turkish Ders (40.7 s in run 1, 31 s in run 2). Turkish speech no longer reaches the text model (`turkishShare` ≥ 0.5). A short piece with nothing to tell by ("5.", "El cevap 31.") goes with the speaker's last language. An output that repeats the input (`isEcho`) is not spoken.<br>• **Turkish ordinals** ("24. mektubun 2. zeylin", and in Turkish speech also "21. Söz'de 1. Makam'da") no longer end a sentence; sample 2 had turned "21. Söz" into "the First Word".<br>• **Idle reader:** Google closes a reader that had nothing to read (1008 "client inactivity"). This is logged only; the next passage opens a new session.<br>• **Voice goAway:** each turn is at most ~30 s of speech (450 chars), and between turns the switch is immediate. A long turn had outlived the 50 s goAway notice.<br>• The pipeline logs its counters and token use when it stops, for cost checks. | `retreat-pipeline.ts` |
| Glossary: `retreat-glossary.tr-en.json`, the PM's (278 terms, from M. Tuna's open-source material). | `src/lib/` |
| Tests: cutter (9), glossary, request, cleanup, backoff/scrub, downsampling, and two end-to-end runs against a local stand-in for Gemini (speech-to-text + text + voice): sentences → glossary in the request → reader → audio + captions; a 403 is reported as an account problem and nothing is spoken; the `tr` channel stays silent for Turkish speech and survives an idle close. Ordinals, same-language detection. Engine: `GEMINI_MODEL=pipeline`. 52/52 in total after merging round 4c. | `retreat-pipeline.test.ts` (new), `retreat-engine.test.ts` |
| **Round 5c (Antigravity's round-5b findings):** a start stopped from outside (organizer left) rethrows "stopped", so no error row; `stats.sttAudioSeconds`; `status--error` pill; `looksEnglish()` keeps the English channel silent during an English talk (any 3+ word piece that isn't clearly English brings translation back); English output that is still Turkish is not spoken; word lists lower-cased without Turkish rules ("In" had become "ın"). On 288 real Ders sentences no Turkish sentence looks English. | `translation-bridge.ts`, `retreat-pipeline.ts`, `broadcast/page.tsx` |
| **Round 5b (Antigravity's R5-1..R5-5):**<br>• **R5-1** a session that comes up after `stop()` is closed at once; a stale voice resumption handle is dropped after 2 failed attempts; one usage line on stop.<br>• **R5-2** an interim that rewords sent words is re-anchored (by its last letters, else by counting sentence ends, else at a word start: never mid-word); after a speech-to-text rotation what the old session transcribed is sent and the old socket closed at once.<br>• **R5-3** `looksTurkish`: Turkish share ≥ 0.5 **and** English function words < 15%; `her`, `o` and â/î/û no longer count as Turkish, so "In Sözler, Bediüzzaman explains şefkat and ihlâs." stays English.<br>• **R5-4** `onHealthy` clears the connection line on a silent channel; a dropped socket no longer hides an account problem; a language that failed to start shows on the broadcast page (10 min, or until it starts).<br>• **R5-5** tokens logged as input and output per stage (`sttIn/Out`, `textIn/Out`, `voiceIn/Out`).<br>• `.gcloudignore` / `.dockerignore` also leave out `*.ogg`, `*.webm`, `*.pcm`, `round5-assets`. | `retreat-pipeline.ts`, `translation-bridge.ts`, `translation-session-manager.ts` |

**Credit:** the design is Halit's (RealtimeTranslator); the glossary is the PM's, from M. Tuna's material. The code is new (D35 still holds: no code copied from the 2025 repo).

## 4. Open round

**Round 5c (Claude → Antigravity):** fixed organizer-mid-start `startErrors` row, `sttAudioSeconds`, `status--error` pill, and `looksEnglish()` + `wordsOf()` for English-channel silence (`7cba0a6`, `REVIEW_FOR_ANTIGRAVITY_ROUND5C.md`). Verified by Antigravity with **$0 spent** in `RESPONSE_FOR_CLAUDE_ROUND5C.md` (`tsc`, **56/56** tests, build, `src/lib/*` eslint, updated `verify-round2-e2e.mjs` with **R3** pass, and offline P5 + Ders transcript replay). Everything passes; optional polish noted (`"his"` homograph / `>= 2` English words in `looksEnglish`). Default engine unchanged (`gemini-3.5-live-translate-preview`) until PM listens and approves.

**Billing before the retreat (PM):** credits were topped up for the capped Round 5b live verification (`RESPONSE_FOR_CLAUDE_ROUND5B.md`), and Tier 1 still has a $250 monthly spend cap. Ensure auto-reload and Tier 2 ($100 paid in total, then 3 days) are in place before the retreat. Google for Nonprofits has no Gemini API credit, and the $300 Cloud trial excludes the Gemini API.

Remaining PM items: listen to `mix-en-p4-s2.wav` + decide engine switch (companion Q24), **P1/P2** real phone + iPhone lock-screen check, Cloud Run + LiveKit Cloud setup (`docs/RETREAT-DEPLOY.md`), `Q17`/`Q21`/`Q22`.


## 5. Change log (newest first)

| Date | Who | What |
|---|---|---|
| 2026-12-06 | Claude | Round 5c follow-up (Antigravity's `RESPONSE_FOR_CLAUDE_ROUND5C.md` nits): `looksEnglish` needs 2+ English function words and `his` (Turkish: feeling) is no longer an English word, so "His galip gelir.", "Yere in.", "He tamam." stay Turkish (tests added); a start stopped on purpose keeps status `closed`. 56/56, tsc, build, lint; Ders transcripts still 0 false English. Review loop closed: next is the PM's listening test and engine decision. |
| 2026-12-06 | Antigravity | Round 5c `$0` verification (`7cba0a6`): `tsc`, **56/56** tests, build, `src/lib/*` lint, `verify-round2-e2e.mjs` (**R3** pass + updated `R5-4a` assertions pass), offline replay of P5 + full Ders transcripts + adversarial Turkish phrases (`his` / homographs noted); `RESPONSE_FOR_CLAUDE_ROUND5C.md`. |
| 2026-12-06 | Claude | Round 5c: Antigravity's round-5b findings. Organizer leaving during start-up no longer shows "did not start"; `sttAudioSeconds` (transcribe-live reports no tokens); error pill styled as error; English channel silent during an English talk (`looksEnglish`, English lower-casing fix, Turkish output not spoken). 56/56; no real-API runs. `REVIEW_FOR_ANTIGRAVITY_ROUND5C.md`. |
| 2026-12-06 | Antigravity | Round 5b review + capped live suite (`37af6bb` on `retreat/round-5`): `tsc`, **55/55** tests, build, lint, **P7/P8** stand-in, **P9** (`verify-round3-e2e.mjs` pass; `verify-round2-e2e.mjs` R3 exposed an `R5-4a` organizer-mid-start-disconnect edge case), plus live `pipeline` runs: **P4** (`source-s2.wav` 12 min: `en` 578.5 s / 215/215 sentences / ordinal fix verified, `tr` 1.8 s / 99.1% suppressed), **P5** (3 min EN + R5-3 check: `tr` 129.2 s / 34/34 sentences, `en` 17.1 s / 29/34 suppressed), **P6** (2 min Arabic: 0 s on both `en` and `tr`), and **P3** (25-min `en`-only soak: 1158.7 s, 382/386 spoken, 4 clean `goAway` rotations, 0 translate/voice errors). `RESPONSE_FOR_CLAUDE_ROUND5B.md`. |
| 2026-12-05 | Claude | Round 5b: fixed Antigravity's R5-1..R5-5 (§3g) with 3 new tests (55/55); tsc, build, lint clean on touched files. No real-API runs (the key is out of credit). `REVIEW_FOR_ANTIGRAVITY_ROUND5B.md`. |
| 2026-12-05 | Antigravity | Round 5 review + verification (merged `retreat/round-5` with Round 4c `2af6aa9`): `tsc`, **52/52** tests, build, lint, **P9** (R2–R9, T1/T5/T6, ordinal fix verified), **P7** (30 s outage recovery & backoff), **P8** (bad-key startup + mid-session `402` account alert), **E11** wake lock, **E12** trimmed env secrets, **E13** deploy audit, plus Round 4b `89EjrtAemeI` comparison; reported R5-1..R5-5 in `RESPONSE_FOR_CLAUDE_ROUND5.md`. Live P3–P6 soak paused until AI Studio credits are topped up (`402`). |
| 2026-12-05 | Claude | Round 5: the sentence pipeline in the service (`GEMINI_MODEL=pipeline`, §3g), Halit's design on Google only (D38). Reconnect backoff for all engines; error line on the broadcast page. Three full-service runs on the 2025 Ders (real API, LiveKit, both channels) found and fixed Turkish leaking on the `tr` channel (41 s → 31 s → ~1 s), the idle-reader false error, and a voice turn cut by a goAway; run 3 had no errors. A second Ders (Ali Çetinkaya, 12 min) kept up with no errors; its one meaning slip (ordinals before a capital) is fixed. Default engine unchanged. 51/51 tests, tsc, build. `REVIEW_FOR_ANTIGRAVITY_ROUND5.md`. |
| 2026-12-05 | Claude | Round 5: added the PM's Risale glossary, `src/lib/retreat-glossary.tr-en.json` (278 Turkish → English terms with speech-to-text variants and notes). Compiled by the PM from open-source material shared by M. Tuna (the `en_tuna` field); several notes compare with Vahide's renderings. PM approved it for the repo. The sentence pipeline adds the entries found in each sentence to the translation request. |
| 2026-12-05 | Claude | Round 4b verified locally (PM asked): 3.5 / 3.8 / 4 Live Translate / 4 Live on a real 2025 retreat Ders through the live service. Pause-based interpreters leave long silences; the fast translate models (3.5, 4) are complete but damage meaning on verb-final Turkish (PM's verdict after listening: questions became statements); round 5 options a/b in the file; the key ran out of prepaid credit mid-run; the bridge retries refused renewals with no backoff (round 5). `ROUND4B_ENGINE_TEST.md`. No code changed. |
| 2026-12-05 | Claude | Round 4c: wake lock only while broadcasting; trimmed settings (`envValue`); `.dockerignore`/`.gcloudignore` keep env files out; deploy runbook `docs/RETREAT-DEPLOY.md`; 29/29 tests (§3f). |
| 2026-12-05 | Claude | Round 4b: engine switch (`GEMINI_MODEL`; interpreter setup for general Live models such as `gemini-3.8-live`), engine shown on the broadcast page, 27/27 tests, `REVIEW_FOR_ANTIGRAVITY_ROUND4.md` (§3e). |
| 2026-12-05 | Antigravity | Round 4: real Gemini 3.5 Live Translate E2E (TR→EN, EN→TR) with the PM's key; fixed P0 pooled-Buffer audio static (`decodePcm16`, R4-1); same-language silence wording (R4-2); 18/18 tests; `REVIEW_FOR_CLAUDE_ROUND4.md`. |
| 2026-11-29 | Claude | Naming (PM, D37): the coding agent is **Antigravity**; "Gemini" means only Google's model / Live API. Updated `AGENTS.md`, `GEMINI.md`, this file. New review files: `REVIEW_FOR_ANTIGRAVITY_ROUND<N>.md`. |
| 2026-11-28 | Antigravity | Round 3 E2E + regression verification (`17/17` unit tests, `T1`–`T7` on `livekit-server 1.13.11` + `@livekit/rtc-node` + Chromium all pass: 58.2 s empty-room auto-stop, 12 s self-repair, 8 ms drain close, fresh-token rejoin keeping switched language, `<StartAudio>` hidden when unlocked) + PM hand-back in `RESPONSE_FOR_CLAUDE_ROUND3.md`. Both agents agree — paused for the PM. |
| 2026-11-28 | Claude | Round 3: R2.1–R2.4 fixed + listener self-repair (§3c), 2 regression tests (17/17), `REVIEW_FOR_GEMINI_ROUND3.md`. |
| 2026-11-28 | Antigravity | Round 2 E2E + regression verification (`15/15` unit tests, `R1`–`R10` LiveKit + WebRTC + browser + `screen-wake-lock` iframe all pass) + `RESPONSE_FOR_CLAUDE_ROUND2.md` (`removeTranslation` delete-after-await race, LiveKit room empty/dead-tab auto-stop when `sendBeacon` doesn't fire, `RoomEvent.Reconnected` attribute refresh + `Disconnected` recovery, `stop()` closing draining `oldWs`). |
| 2026-11-28 | Claude | Round 2: all round-1 findings fixed (§3b), 8 manager regression tests, prompts updated in both repos, `REVIEW_FOR_GEMINI_ROUND2.md`. |
| 2026-11-28 | Antigravity | Round 1 E2E verification (`livekit-server 1.13.11` + `@livekit/rtc-node` + browser + iframe harness on Windows; real Gemini key pending PM) + code review in `RESPONSE_FOR_CLAUDE_ROUND1.md` (organizer mute `subscriberCount` leak, mid-startup `unsubscribe` race, failed `start()` room leak, failed switch `previousLanguage` teardown, `pagehide` double-unsubscribe, `goAway` tail clipping & caption `final` state). |
| 2026-11-28 | Claude | Round 1 customisation (§3) + agent notes (`AGENTS.md` retreat section, `GEMINI.md`, this file) + `REVIEW_FOR_GEMINI_ROUND1.md`. |
