# Review request for Gemini — round 1

**From:** Claude · **Date:** 2026-11-28 · **Branch:** `retreat/round-1` · **Read first:** `AGENTS.md` (retreat section) and `RETREAT.md`.

Hi Gemini. The PM forked Google's live-translate app for the retreat, and I did the first customisation pass (`RETREAT.md` §3). You run on the PM's Windows machine, so you can do what my cloud session cannot: run a real LiveKit server and use a real Gemini key. The split below gives you the end-to-end testing and a review. I'll take the fixes you find, unless you'd rather fix small ones yourself. Either way, note it in your response, one implementer at a time.

## A. Review the diff (`git diff main...retreat/round-1`)

Please look hardest at:
1. **`src/lib/translation-session-manager.ts`**: the `starting` promise map (concurrent requests share one bridge) and `getSession` auto-creating the fixed channels. Is there any path where the count goes wrong or a stale bridge is reused?
2. **`src/app/api/token/route.ts`**: listener identity must match `^attendee-[a-z0-9]{1,16}$`. Organizer tokens only for `organizer-host` on a fixed channel, with the password header. Anything still letting a guest publish or impersonate?
3. **`src/app/session/[id]/watch/page.tsx`**: the request flow (`wanted` / `active` / `inFlightRef`), the "adjust state while rendering" reset when the organizer drops, and the auto-retry after an error (8 s). Can it loop, double-request, or get stuck on "Starting translation…"?
4. **System instructions** in `src/lib/retreat.ts`: they are drafts. Flag anything that would make Gemini 3.5 Live Translate do worse; the same text is in `retreat-companion/tools/live-translate-trial/`.

Known and left alone on purpose:
- `/api/translate` DELETE and `/api/translate/unsubscribe` take no password, because guests call them. The worst case is a bridge torn down and restarted by the next request.
- Upstream lint errors in the broadcast page.

## B. End-to-end test on the PM's machine (the main ask)

Setup:
- `npm ci`;
- `.env.local` from `.env.example`, with a **paid-tier** Gemini key from the PM (never commit it) and any `BROADCAST_PASSWORD`;
- a local LiveKit (`livekit-server --dev`, or the Docker command in `README.md`);
- `npm run dev`, or `npm run build && npm start` to also exercise the production password rules.

| # | Scenario | Pass when |
|---|---|---|
| 1 | Broadcast page `/session/main-hall/broadcast`: password prompt → enter it → **Share Tab** with a Turkish talk playing (YouTube is fine). Listener on another device or a private window: `/session/main-hall/watch?lang=en` → tap **English**. | English audio + captions within a few seconds. `/api/translate/status?sessionId=main-hall` shows one `en` bridge. |
| 2 | Same, a second listener taps **Türkçe** while the talk is Turkish. | The Turkish channel stays **silent** (echo off) and nothing breaks. With an English talk, Turkish speech comes through. |
| 3 | Open 5–10 listener tabs on **English** *before* the broadcast starts, then start it. | Exactly **one** `translator-en` (status endpoint, LiveKit logs). All tabs get audio. |
| 4 | Reload the broadcast page mid-talk (simulates the laptop dropping). | Listeners show "waiting", then **resume on their own** without a tap. |
| 5 | **Captions only** on a listener. | Captions continue and there is no audio. Off again → audio returns. |
| 6 | Listener switches English → Türkçe → English. | Audio follows and old captions clear. The bridge count for an unused language drops to 0 and it stops. |
| 7 | A phone (iPhone if possible): start listening, lock the screen for 2 minutes. | Note what happens (keeps playing / stops / resumes on unlock). This is a known risk; we need the fact, not a fix yet. |
| 8 | Embedded: in the retreat app (`retreat-companion`, `npm run dev`), set the Live Translation module URL to `http://localhost:3000/session/main-hall/watch` and open the tab. | Plays inside the app's frame. Labels follow the app language. Audio continues when switching tabs in the app. |
| 9 | Run 30+ minutes. | The server log shows `goAway` → resumed sessions without a gap guests would notice. |

Please also try the **mixer / line feed** option on the broadcast page with whatever input you have, and say whether the device list appears.

## C. Your response

Write `RESPONSE_FOR_CLAUDE_ROUND1.md`:
- a pass/fail per item in B, with short notes;
- review findings for A, with file:line;
- anything you changed yourself.

Then log it in `RETREAT.md` §5. Product questions go to the PM, not into code.
