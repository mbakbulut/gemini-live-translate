# Round 5 plan — sentence pipeline (Halit's design in our service), and how Claude and Antigravity share it

**Written by:** Claude · **Date:** 2026-12-05 · **Branch:** `retreat/round-5` (local, in the `gemini-live-translate - Copy` folder) · **Retreat:** Dec 22 (17 days)

## 1. PM decisions today (to log in the companion `PROJECT_LOG.md` §3 as D38)

- **Engine:** a sentence pipeline in our service. It replaces the Live Translate model as the engine (supersedes the engine part of D34; answers Q24). Why:
  - The fast simultaneous models (3.5 / 4 Live Translate) turned questions into statements on a real Ders.
  - The pause-based interpreters (3.8 / 4 Live) skipped most of it.
  - Evidence: `ROUND4B_ENGINE_TEST.md`.
- **Reuse Halit's design, not his server:** whole sentences → translation with the Risale prompt and glossary → voice. Delivery stays ours: LiveKit audio and captions, channels, password, rejoin, empty-room stop. D35 still holds: separate code, his work credited. His `risale_i_nur` prompt is still to come (Q17).
- **Cost:** one vendor if possible. **Google only**, with the one Gemini key (topped up today).

## 2. Design (measured with probes today on the real Ders excerpt)

```
organizer audio (48 kHz) ─▶ gemini-3.5-transcribe-live  (streaming Turkish text, punctuated, ~0.5–1 s behind)
   ─▶ sentence cutter (ends at . ? ! once the next words start or ~0.8 s stable; hard cap ~20 s at a comma)
   ─▶ gemini-3.5-flash text: Risale instruction + previous 3 sentence pairs as context  (~0.7 s; got the "Neden dolayı…?" question right)
   ─▶ Gemini TTS (gemini-3.8-flash[-lite]-tts, voice Charon; ~4–5 s for an 11 s sentence unstreamed; streaming to check)
   ─▶ ordered playout queue ─▶ existing publishTranslatedAudio (decodePcm16) + captions on the data channel
```

- Expected delay: about one sentence plus ~2–4 s. The prototype measures it on the 11-minute excerpt.
- The risk to watch is **backlog**: English that takes longer to say than the Turkish. Mitigations: brisk voice, concise translation, and if the queue passes N seconds, shorten (summarise the next sentence) instead of falling further behind.
- Arabic recitation and English speech: the translator returns nothing, so nothing is spoken.
- **Cost:** per-hour figures from the prototype's usage numbers. Rough guess: STT plus a small text model plus TTS, a few dollars per hour of Ders.

**Code layout (one owner per file):**

| File | Owner (round 5) | What |
|---|---|---|
| `src/lib/retreat-pipeline.ts` (new) | Claude | sentence cutter, context window, translate/TTS calls, playout queue; no Next/LiveKit imports, unit-tested |
| `src/lib/retreat-pipeline.test.ts` (new) | Claude | cutter and queue tests with fake STT/TTS |
| `src/lib/translation-bridge.ts` | Claude | a `pipeline` engine mode next to `translate`/`interpret`; **plus the reconnect fix** (backoff, fatal close reasons such as billing, error shown on the broadcast page), found in 4b |
| `src/lib/retreat-engine.ts` | Claude | `GEMINI_MODEL=pipeline` (or `ENGINE=pipeline`) selects it; model ids for STT/text/TTS from env with defaults |
| `src/lib/retreat.ts` (instructions) | **Antigravity** when Halit's prompt arrives | merge his `risale_i_nur` prompt into `INSTRUCTION_EN`; Claude won't edit this file in round 5 |

The default engine stays as is until the PM listens to the pipeline and decides.

## 3. Steps

| # | Step | Owner | Needs |
|---|---|---|---|
| 1 | Prototype the pipeline as a script on the same 11-min excerpt (`source-r4b.wav`): output audio on the speaker's timeline, captions, delays, cost | Claude | key (ok) |
| 2 | PM listens (mix MP3, same as round 4b) and checks the opening question and the table in `ROUND4B_ENGINE_TEST.md` | PM | — |
| 3 | Build it into the service (table above), tests, build | Claude | PM's go after 2 |
| 4 | `REVIEW_FOR_ANTIGRAVITY_ROUND5.md`, then Antigravity verifies E2E: real API + LiveKit + browser + **a real phone on Wi-Fi** + a 60-min soak | Antigravity | step 3 |
| 5 | PM's listening test with 2–3 bilingual students, then decide the default engine | PM | step 4 |

## 4. Working together (Claude ↔ Antigravity)

- **Folders:** Antigravity keeps `Apps\gemini-live-translate` (original). Claude works only in `Apps\gemini-live-translate - Copy`, branch `retreat/round-5`. Neither agent edits the other's folder. `Retreat Companion` is Antigravity's while it works there; Claude only reads it.
- **Getting each other's code without GitHub:** both folders are on the same PC, so Antigravity can fetch straight from Claude's folder:
  ```powershell
  git fetch "../gemini-live-translate - Copy" retreat/round-5:retreat/round-5
  ```
  Nothing is pushed to GitHub unless the PM says so.
- **Turns:** Claude is the implementer for round 5 steps 1–3 (PM, 2026-12-05). Antigravity reviews and tests (step 4) and answers in `RESPONSE_FOR_CLAUDE_ROUND5.md`. One implementer at a time; parallel work only on the files or tasks listed for the other agent.
- **What Antigravity can do now, in parallel, without touching Claude's files:**
  - **A1:** review `ROUND4B_ENGINE_TEST.md`, including the harness fix: listeners recorded every translator, so `run1`'s `tr` numbers were mixed.
  - **A2:** phone test of the *current* app: LiveKit on the PC's LAN IP (`node_ip`), a real phone on Wi-Fi, including the **iPhone lock-screen check** (open since round 1). No code.
  - **A3:** log D38 and close Q24 in the companion `PROJECT_LOG.md` (its folder), after the PM confirms the wording in §1.
  - **A4:** when Halit's prompt arrives, merge it into `src/lib/retreat.ts` and into the trial's `system-instruction.en.md`.
- **Logging:** each agent logs its own changes in `RETREAT.md` §5 on its own branch. Claude merges both logs when round 5 is merged.
