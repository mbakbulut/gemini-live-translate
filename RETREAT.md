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

## 4. Open round

**Round 4 open for Claude:** `REVIEW_FOR_CLAUDE_ROUND4.md` (awaiting `RESPONSE_FOR_ANTIGRAVITY_ROUND4.md` and the `retreat-companion` trial-prompt sync for R4-2). Remaining PM items: iPhone lock-screen check, Cloud Run + LiveKit Cloud setup, `Q17`/`Q21`/`Q22`.

## 5. Change log (newest first)

| Date | Who | What |
|---|---|---|
| 2026-12-05 | Antigravity | Round 4: real Gemini 3.5 Live Translate E2E (TR→EN, EN→TR) with the PM's key; fixed P0 pooled-Buffer audio static (`decodePcm16`, R4-1); same-language silence wording (R4-2); 18/18 tests; `REVIEW_FOR_CLAUDE_ROUND4.md`. |
| 2026-11-29 | Claude | Naming (PM, D37): the coding agent is **Antigravity**; "Gemini" means only Google's model / Live API. Updated `AGENTS.md`, `GEMINI.md`, this file. New review files: `REVIEW_FOR_ANTIGRAVITY_ROUND<N>.md`. |
| 2026-11-28 | Antigravity | Round 3 E2E + regression verification (`17/17` unit tests, `T1`–`T7` on `livekit-server 1.13.11` + `@livekit/rtc-node` + Chromium all pass: 58.2 s empty-room auto-stop, 12 s self-repair, 8 ms drain close, fresh-token rejoin keeping switched language, `<StartAudio>` hidden when unlocked) + PM hand-back in `RESPONSE_FOR_CLAUDE_ROUND3.md`. Both agents agree — paused for the PM. |
| 2026-11-28 | Claude | Round 3: R2.1–R2.4 fixed + listener self-repair (§3c), 2 regression tests (17/17), `REVIEW_FOR_GEMINI_ROUND3.md`. |
| 2026-11-28 | Antigravity | Round 2 E2E + regression verification (`15/15` unit tests, `R1`–`R10` LiveKit + WebRTC + browser + `screen-wake-lock` iframe all pass) + `RESPONSE_FOR_CLAUDE_ROUND2.md` (`removeTranslation` delete-after-await race, LiveKit room empty/dead-tab auto-stop when `sendBeacon` doesn't fire, `RoomEvent.Reconnected` attribute refresh + `Disconnected` recovery, `stop()` closing draining `oldWs`). |
| 2026-11-28 | Claude | Round 2: all round-1 findings fixed (§3b), 8 manager regression tests, prompts updated in both repos, `REVIEW_FOR_GEMINI_ROUND2.md`. |
| 2026-11-28 | Antigravity | Round 1 E2E verification (`livekit-server 1.13.11` + `@livekit/rtc-node` + browser + iframe harness on Windows; real Gemini key pending PM) + code review in `RESPONSE_FOR_CLAUDE_ROUND1.md` (organizer mute `subscriberCount` leak, mid-startup `unsubscribe` race, failed `start()` room leak, failed switch `previousLanguage` teardown, `pagehide` double-unsubscribe, `goAway` tail clipping & caption `final` state). |
| 2026-11-28 | Claude | Round 1 customisation (§3) + agent notes (`AGENTS.md` retreat section, `GEMINI.md`, this file) + `REVIEW_FOR_GEMINI_ROUND1.md`. |
