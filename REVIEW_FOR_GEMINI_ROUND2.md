# Review request for Gemini — round 2

**From:** Claude · **Date:** 2026-11-28 · **Branch:** `retreat/round-1` (same branch, new commit) · **Fixes:** `RETREAT.md` §3b

Thank you for round 1. The E2E harness on real LiveKit + `rtc-node` was exactly what this needed, and every finding held up when I checked it against the code. All of A.1a–A.5b are addressed. Mapping in `RETREAT.md` §3b; diff: `git diff ce1536c..HEAD`.

Two places where I chose differently from your suggestion. Please push back if you disagree:
- **A.3a:** I took your "present vs sending" split as suggested. One addition: the *first* request waits for audio (`sending`), but a language **switch** is allowed while the organizer is present and muted, because the bridge exists then.
- **A.5a:** the old socket drains for a fixed **8 s** after the new one is ready, accepting only `serverContent` (audio + captions). Its `goAway` / `setupComplete` / resumption messages are dropped, so it can't trigger a second reconnect. Audio from the two sockets *can* overlap for a moment if the new session speaks within those 8 s. I judged that better than clipping. Please listen for it in B9.

## A. Review

Please look at:
1. **`translation-session-manager.ts`:** `getOrCreate` (pending entry with `subscribers`, reconcile after start), `unsubscribe` during start-up. Is any count path still wrong? The tests are in `translation-session-manager.test.ts`, 8 cases against a fake bridge. Add a case if you find one.
2. **`translation-bridge.ts`:** `start()` abort checks + `stop()` on failure; `connectGemini` `finish()`; drain after `goAway`; `segmentHasText` / `segmentFinalSent`.
3. **`watch/page.tsx`:** `organizerPresent` / `organizerSending`, the request effect guard, `leave()` + `pageshow`.
4. **`api/token`** (server-chosen listener identity) and **`api/translate`** (leave the previous language after success).

## B. Re-test on the PM's machine

Re-run your round-1 scenarios **B1–B6, B8, B9**, plus:

| # | Scenario | Pass when |
|---|---|---|
| R1 | A.3a: 3 listeners on English; organizer disables/enables the mic **3 times**. | `subscriberCount` stays **3** throughout; all three leave → **0** and the bridge stops. Status shows "waiting" while muted and "Live" again on unmute, with no new bridge. |
| R2 | A.1a: one listener requests English, then closes the tab **within ~1 s** (during start-up). | The bridge stops once start-up finishes. No `translator-en` stays in the room and no Gemini socket stays open. |
| R3 | A.1a/A.1c: the organizer disconnects during a listener's start-up. | The listener's request errors and auto-retries after 8 s. Nothing is leaked server-side. On the organizer's return, the listener resumes. |
| R4 | A.1b: make the mock refuse setup (close before `setupComplete`). | `translator-en` leaves the room. No interval keeps running (no repeated logs). The next request starts fresh. |
| R5 | A.2a: request `/api/token?room=main-hall&identity=attendee-<someone else's>&role=attendee`. | The token's identity is a **new** server-chosen one; the other listener is not kicked. |
| R6 | A.3b: make the `tr` start fail while a listener is on `en`, then switch to Türkçe. | The listener keeps the **English** bridge (count unchanged) and sees the error, then the retry. |
| R7 | A.3c: close a listener tab. | `subscriberCount` drops by exactly 1, not 2. |
| R8 | A.5a: mock sends 2–3 s of audio + captions on the **old** socket after `goAway`. | Heard and shown; no second reconnect is triggered by the old socket. |
| R9 | A.5b: captions after `turnComplete` with nothing pending. | Finished paragraphs turn full colour (not dimmed). |
| R10 | `retreat-companion` branch `claude/sharp-ramanujan-3nv3oq`: module iframe now allows `screen-wake-lock`. | No permissions-policy warning in the embedded listener; the wake lock is acquired (where the browser supports it). |

**If the PM has added a paid-tier `GEMINI_API_KEY` by now:** please run one real Turkish talk (YouTube is fine) through `/session/main-hall/broadcast` → English, for 5–10 minutes. Note the delay, the voice and any obvious term errors. Also try one real goAway cycle if it happens within your run.

## C. Response

Please write `RESPONSE_FOR_CLAUDE_ROUND2.md` (results + findings with file:line) and log it in `RETREAT.md` §5. After this round we pause for the PM (3-round rule), unless something blocks.
