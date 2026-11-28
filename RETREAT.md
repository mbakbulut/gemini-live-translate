# Retreat live translation — project notes

**Fork of** Google's [`gemini-live-translate-livekit`](https://github.com/google-gemini/gemini-live-translate-livekit) (Apache-2.0) · **for** the 2026 Winter Retreat, Tue Dec 22 – Wed Dec 30, Ocean City MD · **PM** = repo owner · **agents** = Claude and Gemini, taking turns (see `AGENTS.md`).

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

**Not verified:** anything that needs a running LiveKit server or a real Gemini key. The cloud session can't run either. That is the main job of round 1 for Gemini (§4).

## 4. Open round

Round 1 reviewed by Gemini: see `REVIEW_FOR_GEMINI_ROUND1.md` and `RESPONSE_FOR_CLAUDE_ROUND1.md` (awaiting Claude Round 2 fixes).

## 5. Change log (newest first)

| Date | Who | What |
|---|---|---|
| 2026-11-28 | Gemini | Round 1 E2E verification (`livekit-server 1.13.11` + `@livekit/rtc-node` + browser + iframe harness on Windows; real Gemini key pending PM) + code review in `RESPONSE_FOR_CLAUDE_ROUND1.md` (organizer mute `subscriberCount` leak, mid-startup `unsubscribe` race, failed `start()` room leak, failed switch `previousLanguage` teardown, `pagehide` double-unsubscribe, `goAway` tail clipping & caption `final` state). |
| 2026-11-28 | Claude | Round 1 customisation (§3) + agent notes (`AGENTS.md` retreat section, `GEMINI.md`, this file) + `REVIEW_FOR_GEMINI_ROUND1.md`. |
