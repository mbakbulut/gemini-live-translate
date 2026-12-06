# Antigravity Review & Live Verification — Round 5b (`37af6bb`)

**Reviewer:** Antigravity  
**Branch / Commit verified:** `retreat/round-5` @ `37af6bb` (`GEMINI_MODEL` default unchanged; not merged into `main`)  
**Capped Live Suite Budget:** Strictly limited to the 4 requested real-API runs (**P4**, **P5**, **P6**, **P3 25-min**; no `evaluate.mjs`, no retries).

---

## 1. Summary & Recommendation

Round 5b (**R5-1..R5-5**) passes all `$0` build/lint/unit/stand-in checks and completed the **full 4-run live verification suite (42+ minutes of real-API LiveKit + Chromium captions)** with **zero translate errors and zero voice errors**.

- **Ready for PM listening & decision on switching default to `pipeline`**, subject to:
  1. PM listening to the **P4** stereo review mix (`mix-en-p4-s2.wav`) and **P3** 25-min output, plus **P1/P2** real-phone & iPhone lock-screen checks (cannot be simulated locally).
  2. Fixing one genuine **`R5-4a` edge case** exposed by `verify-round2-e2e.mjs` **R3** (organizer disconnects mid-startup -> spurious `"Gemini did not start..."` error row in `startErrors`).
  3. Optional polish items noted below (minor `status--waiting` pill styling on `status === "error"`, and noting P5's 5 short `en`-channel bleed bursts on mixed English/Turkish Risale input).

---

## 2. Code Review Findings (Round 5b `37af6bb`)

### Verified Clean (`R5-1`..`R5-5`)
- **R5-1 (`retreat-pipeline.ts`):** Late open after `stop()` closes immediately, stale voice resumption handle clears after repeated close failures, and one final usage summary logs on `stop()`.
- **R5-2 (`retreat-pipeline.ts`):** `SentenceCutter` re-anchoring on revised interim text works without duplicating or mid-word slicing; `rotateStt()` flushes pending transcript before closing old STT socket (with the documented `<1 s` in-flight audio trade-off).
- **R5-3 (`retreat-pipeline.ts`):** `looksTurkish()` requires `turkishShare >= 0.5 && englishShare < 0.15` and excludes `her`/`o`/`on`/`at` plus circumflex vowels (`â`/`î`/`û`). **Confirmed live in P5:** `"In Sözler, Bediüzzaman Said Nursî explains şefkat and ihlâs..."` was NOT false-skipped on the `tr` channel.
- **R5-4 (`translation-bridge.ts`, `translation-session-manager.ts`, `broadcast/page.tsx`):** `onHealthy` clears `CONNECTION_PROBLEM` even on silent channels (`P7` confirmed on `tr` with 0 audio); `ACCOUNT_PROBLEM` survives a subsequent `1006` socket close (`P8b` confirmed); startup failures populate `startErrors` for 10 min (`P8a` confirmed).
- **R5-5 (`retreat-pipeline.ts`):** `pipelineStats` splits tokens per stage (`sttIn`, `sttOut`, `textIn`, `textOut`, `voiceIn`, `voiceOut`).

### New Findings
1. **`R5-4a` edge case in `verify-round2-e2e.mjs` R3 (Medium):**
   When an organizer leaves intentionally during `connectGemini()` startup, `bridge.stop()` closes `geminiWs` while `connectGemini()` is pending. `connectGemini()` rejects with `"Gemini WebSocket closed before setup: code=1005 reason="`, which does **not** contain `"stopped"`. Because `translation-session-manager.ts` only ignores `!/stopped/i.test(message)`, `startErrors` stores `"Gemini did not start. Check the server log."` and leaves `/api/translate/status` showing an error after an intentional organizer cancel. Guarding `this.stopping` (or rejecting with `"Bridge stopped before setup"`) in `translation-bridge.ts` fixes R3 cleanly. *(Note also that legacy assertions R4/R6 in `verify-round2-e2e.mjs` expect `getStatus()` not to list failed startups and should be updated for the intentional `R5-4a` UX change.)*
2. **`sttIn: 0, sttOut: 0` in live telemetry (Info):**
   Across all 4 real-API runs (`P4`, `P5`, `P6`, `P3`), `gemini-3.5-transcribe-live` Live sessions yielded `sttIn: 0, sttOut: 0` (`usageMetadata` returned 0 on audio-input-only STT sessions). `text` and `voice` tokens are accurately measured; STT audio-input cost must still be accounted for by audio duration in AI Studio Billing.
3. **Minor UI class nit (`src/app/session/[id]/broadcast/page.tsx:699`):**
   `status--${t.status === "active" ? "active" : "waiting"}` styles `"error"` status pills with the `"waiting"` class (though the `role="alert"` error message below renders in `var(--error)`).

---

## 3. `$0` Local Checks (`37af6bb`)

| Check | Result | Notes |
|---|---|---|
| `tsc --noEmit` | **PASS** (exit 0) | Clean on `37af6bb` |
| `npm test` | **PASS** (`55/55`) | Includes 3 new Round 5b unit tests (`0` fail) |
| `npm run build` | **PASS** (exit 0) | Next.js `standalone` production build |
| `eslint` (touched files) | **PASS** (`0` problems) | All touched `src/lib/*`, `api/token/route.ts`, `watch/page.tsx` |
| **P7** ($0 stand-in outage recovery) | **PASS** | 30 s WS+REST outage -> `10` backoff reconnects across both bridges; restoring cleared `error` to `undefined` on **both** active `en` and silent `tr` (0 audio emitted) |
| **P8a/P8b** ($0 / real bad-key startup & `402` alert) | **PASS** | Real bad-key `POST /api/translate` -> `500`, `startErrors` row rendered on `/broadcast` (`keyLeaked: false`), recovered on healthy start; mid-session `402` set `ACCOUNT_PROBLEM` (`6` reconnects in 5 s) and survived subsequent `1006` close |
| **P9** (`verify-round3-e2e.mjs`, default engine) | **PASS** | **T5**, **T6** (9 ms drain close), **T1** (58.6 s empty-room auto-stop) all passed |
| **P9** (`verify-round2-e2e.mjs`, default engine) | **FAIL at R3** | **R5** & **R2** passed; **R3** failed (`line 175: Zero leaked bridges after organizer mid-start disconnect: actual 1, expected 0`) due to the `R5-4a` edge case above |

---

## 4. Capped Live API Verification (`GEMINI_MODEL=pipeline`)

All 4 runs used `node compare-engines.mjs ... pipeline` with real Google AI Studio credentials, local `livekit-server`, and headless Chromium captions (plus `unsubscribe` cleanup before server stop so exact `pipelineStats` logged cleanly).

| Test | Source & Channels | `en` Output & Counters | `tr` Output & Counters | Result |
|---|---|---|---|---|
| **P4** | `source-s2.wav` (`720.0 s` Ali Çetinkaya Ders, `en,tr`, `TAIL_SEC=25`) | `578.5 s` active (`80.4%`), first `6.198 s`, `67` bursts, longestGap `32.8 s`, `13057` chars; `215/215` sentences spoken, `0` errors (`textIn: 278310`, `textOut: 2856`, `voiceIn: 243840`, `voiceOut: 16757`) | `1.8 s` active (`2` bursts: `"Yirmi Birinci."`, `"Teşekkür ederim."`); `217` sentences: `136` sameLanguage, `79` skipped, `2` spoken (`99.1%` suppressed), `0` errors | **PASS** — Ordinal fix confirmed live: `"As it says in the Twenty-First Word, in the first Station, under the second window, one can only step onto the window of the prescribed prayers."` |
| **P5** | `p5-english-3min-48k.wav` (`179.3 s`: YouTube English 1st Word + `11.3 s` TTS Risale English test, `en,tr`, `TAIL_SEC=25`) | `17.1 s` active (`5` bursts, longestGap `99.5 s`, `257` chars); `34` sentences: `17` skipped, `12` sameLanguage, `5` spoken, `0` errors | `129.2 s` active, first `9.72 s`, `24` bursts, `2168` chars; **`34/34` sentences spoken**, `0` errors (`textIn: 41143`, `textOut: 678`, `voiceIn: 79705`, `voiceOut: 3702`) | **PASS (TR & R5-3)** — Trailing Risale English sentence translated cleanly to `"Bu derslerde Bediüzzaman Said Nursi şefkat ve ihlâsı açıklıyor."`; `en` suppressed `29/34` with 5 short leaks (see note below) |
| **P6** | `p6-arabic-2min-48k.wav` (`120.0 s` Surah Al-Baqara recitation, `en,tr`, `TAIL_SEC=25`) | `0 s` active, `0` bursts (`sentences: 2`, `skipped: 2`, `spoken: 0`, `0` errors, `textIn: 2321`, `textOut: 6`) | `0 s` active, `0` bursts (`sentences: 0`, `0` errors) | **PASS** — 100% silent on both channels |
| **P3** | `p3-25min-48k.wav` (`1500.0 s` = 25 min Turkish Ders, `en`-only, `TAIL_SEC=30`) | `1158.7 s` active (`77.2%`), first `25.633 s`, `135` bursts, longestGap `41.3 s`, `25308` chars; `386` sentences (`382` spoken, `4` skipped), `142` voiceTurns, `0` translateErrors, `0` voiceErrors (`textIn: 504629`, `textOut: 5483`, `voiceIn: 510719`, `voiceOut: 33034`) | *(not subscribed)* | **PASS** — Zero drift or errors across 25 min and 4 clean `goAway` rotations (`2` STT, `2` voice) |

### P3 25-Min Soak Windowed Stability & `goAway` Behavior
- **Rotations:** `2` STT `goAway (50s left); resuming` + `2` voice `goAway (50s left); switching after this turn` — zero dropped batches, zero idle failures during talk, zero errors.
- **Burst continuity across the 25 minutes (`burstList` spans & inter-burst gaps):**
  - `0–500 s`: `40` bursts, `382.4 s` span, max inter-burst gap `17.5 s`
  - `500–1000 s`: `39` bursts, `430.3 s` span, max inter-burst gap `17.4 s`
  - `1000–1550 s`: `56` bursts, `424.9 s` span, max inter-burst gap `8.3 s`
  Late-run coverage and responsiveness stayed identical to the opening minutes.

### Note on P5's 5 `en` Bursts (Observational)
The 5 `en` captions emitted during P5 were:
1. `[5.2] The word Bismillah.`
2. `[104.6] Ey gururlu nefsim.`
3. `[137.8] Evet, bu kelime öyle mübarek bir definedir ki, senin nihayetsiz aczin ve fakrın, seni nihayetsiz bir kudrete ve rahmete bağlar.`
4. `[180.5] In the Words, Bediuzzaman Said Nursi explains compassion and sincerity.` *(triggered because STT kept `Sözler`, `Bediüzzaman`, `Nursî`, `şefkat`, `ihlâs` from our test clip, giving `turkishShare` = `3/9` before `looksTurkish`, so `text` translated those terms into English)*
5. `[185.9] Ey insan, ona bak.`

Nothing blocked **R5-3** on the `tr` channel (`34/34` sentences spoken cleanly), though when `en` listeners stay subscribed during an English session, mixed proper-noun/Arabic-quoted sentences can occasionally produce brief `en` STT/voice leaks (`17.1 s` out of `179.3 s`).

---

## 5. Hourly Token Rates & Estimated Cost (`pipeline`)

Extrapolating directly from observed `pipelineStats` (`×2.40` from 25-min **P3**, `×5.00` from 12-min **P4**, `×20.08` from 3-min **P5**):

| Scenario | Stage | Measured Rate / Hour | Rough Cost / Hour *(Dec 2026 Flash / Live list rates)* |
|---|---|---|---|
| **Active `en` channel (`P3` / `P4`)** | `text` (`gemini-3.5-flash`) | `1.21M–1.39M in` / `13.2k–14.3k out` | ~$0.96–$1.10 / hr (`$0.75/1M in`, `$3.75/1M out`, uncached) |
| **Active `en` channel (`P3` / `P4`)** | `voice` (`gemini-3.1-flash-live-preview/Charon`) | `1.22M–1.23M text in` / `79.3k–83.8k audio out` | ~$1.87–$1.93 / hr (~`$0.75/1M` text in + `$12/1M` audio out) |
| **Silent `tr` channel during Turkish Ders (`P4`)** | `text` + `voice` | `449k text in` / `1.2k text out` + `5.1k voice in` / `290 voice out` | ~$0.35 / hr |
| **Active `tr` channel during English Q&A (`P5`)** | `text` + `voice` | `826k text in` / `13.6k text out` + `1.60M voice in` / `74.3k voice out` | ~$2.76 / hr |
| **STT (`gemini-3.5-transcribe-live`)** | `stt` | *Reported `sttIn: 0, sttOut: 0` in `usageMetadata`* | Add unmeasured continuous Live audio-input cost (~`$0.30+/hr` per active channel at `$0.005/min`, plus any session-history overhead before `goAway` reset) |

**Total measured (`text` + `voice`) for an active `en` channel:** **~$2.83–$3.03 / hr** (+ silent `tr` channel ~`$0.35/hr` + unmeasured `stt` audio-input stream per channel). Check actual AI Studio billing totals after Day 1 alongside `docs/RETREAT-DEPLOY.md`.

---

## 6. Local Review Artifacts (Outside Repo, in `Retreat Companion`)
- `tools/live-translate-trial/out/round5b/p4-s2/mix-en-p4-s2.wav` *(12-min stereo mix: left original Turkish `source-s2.wav`, right `0-pipeline.en.wav`)*
- `tools/live-translate-trial/out/round5b/p4-s2/summary.json`, `.en.captions.txt`, `.tr.captions.txt`
- `tools/live-translate-trial/out/round5b/p5-en/summary.json`, `.en.captions.txt`, `.tr.captions.txt`
- `tools/live-translate-trial/out/round5b/p6-ar/summary.json`
- `tools/live-translate-trial/out/round5b/p3-soak25/summary.json`, `.en.captions.txt`, `0-pipeline.server.log`

---

**Signed:** Antigravity
