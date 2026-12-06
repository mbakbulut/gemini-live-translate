# Round 4b engine test — real Ders through the live service

**By:** Claude, in a local session on the PM's Windows PC (the PM asked Claude to run E1/E2 instead of waiting for Antigravity) · **Date:** 2026-12-05 · **Code:** `retreat/round-1` at `339e066`, built in the `- Copy` folder · **Files:** `retreat-test-output/round4b-2026-12-05/` (not committed; recordings, captions, logs, harness)

## What was run

- **Source (11 min 22 s):** the PM's recording, *2025 K Okuma Program: Veraset-i Nübüvvet – Furkan Torun* (YouTube `89EjrtAemeI`, Lighthouse for Humanity, 2025-12-27):
  - 0:00–0:50 opening Arabic dua and the start;
  - 0:50–10:50 = 19:00–29:00 of the video: the mirror-and-sun parable from the Fifth Letter read aloud, the teacher's commentary (the flower garden), then the 24th Letter's Fourth Point on the Mi'raj;
  - 10:50–11:22 a 32 s English announcement (Antigravity's clip), where the English channel should stay quiet.
- Real, unscripted speech with long Ottoman sentences: the hard case from Halit's comparison.
- **Path:** Antigravity's `compare-engines.mjs`. Each engine gets its own production Next server, `TranslationBridge`, `livekit-server` and WebRTC listeners for `en` and `tr`, and plays the same audio in real time.
- **One fix to the harness:** listeners recorded *every* translator's audio (`identity.startsWith("translator-")`), so the `tr` numbers in Antigravity's `run1` mixed in the English channel. Now each listener records only `translator-<its language>`.
- **Engines:** `gemini-3.5-live-translate-preview` (E1, default), `gemini-3.8-live` (E2, interpret, Charon, 700 ms), plus `gemini-4-live-translate` and `gemini-4-live` (interpret, 700 ms). Both 4.x models are listed for the key (`bidiGenerateContent`) and worked.
- **Grading:** Claude compared each engine's English captions with a reference Turkish transcript (`source-r4b-transcript.txt`, made with `gemini-3.1-pro-preview`) and with the timing of what it said. This is one reviewer's reading, not a bilingual panel. The judge-model step was refused because the key ran out of credit (below).

## Results (English channel)

| | 3.5 Live Translate (E1) | 3.8 Live, interpreter (E2) | **4 Live Translate** | 4 Live, interpreter |
|---|---|---|---|---|
| Spoke for | 460 s, steady until it was cut off at 9:27 by the credit limit (see below) | **131 s** of ~640 s of Turkish | **533 s**, steady to the end | 267 s |
| Longest silence during Turkish | ~2 s until the cut-off | **275 s** (3:31 → 8:06) and 168 s | ~2 s | 56 s |
| Delay behind the speaker | ~3–5 s | 30–90 s, then whole passages are skipped | ~3–5 s | 10–60 s, growing |
| Coverage of the Turkish (my estimate) | ~95% up to the cut-off | ~30% | ~95% | ~55% |
| Accuracy (1–10, my reading) | 6.5 | 7 where it spoke | 7.5 | 7.5 where it spoke |
| Fluency | 6 | 8.5 | 6.5 (often Turkish word order) | 8, but many fragments and repeats |
| Arabic dua / verse | translated or transliterated it | mostly silent | translated it | partly silent |
| English stretch on the `en` channel | (cut off) | silent ✔ | **repeated the English** ✘ | silent ✔ |
| `tr` channel during the Turkish Ders | silent ✔ | spoke ~58 s plus `<no speech>{pause}` captions ✘ | silent ✔, translated the English stretch into Turkish ✔ | ~6 s ✔ |

Examples (source time in the excerpt):
- **3.5, meaning inversion (1:30):** "misalle zor olan hakikatler kolaylıkla ifade edilebilir" became "But it's hard to understand the truths with examples". 4 Live Translate: "with examples, difficult truths can be easily expressed" ✔.
- **3.5 (1:02):** the question "Neden dolayı…?" became a statement. Also "Sainthood is passed through the star" for *velayet zıldan geçer* (shadow), and "with all its necessity, we see its existence" for *Vacibü'l-Vücud'u görmek*.
- **4 Live Translate:** also misses *zıl* ("passes through writing"), adds "The Companions" at Kab-ı Kavseyn, leaves *Galib-i esma* untranslated, and has some Turkish word order ("Roads towards the sun in the sky he makes"). It keeps every part of the parable and the Mi'raj passage.
- **3.8:** fluent, complete sentences when it speaks, but it says nothing for most of the reading. The 700 ms pause rule rarely fires while a passage is read without pauses, and `NO_INTERRUPTION` lets its backlog grow. It also put "The Flashes" for *Külliyat* and "successorship" for *veraset-i nübüvvet*.

**PM's verdict after listening (2026-12-05): the fast engines (3.5, 4 Live Translate) "butchered the meaning", e.g. the opening question.** Claude's first grading leaned on coverage and fluency and underweighted that. Re-checked sentence by sentence where the meaning hangs on the end of a Turkish sentence:

| Source (excerpt time) | 3.5 LT | 3.8 Live | 4 LT | 4 Live |
|---|---|---|---|---|
| 1:02 "Neden dolayı Velayet-i Ahmediye … uzun bir seyahatin neticesinden sonra … münacata muvaffak oluyor?" (a question) | ✘ "Why? Because … is like a long journey" | ✔ asked as a question | ✘ "For this reason … is the result of a long journey" | ✘ statement |
| 1:30 "misalle zor olan hakikatler kolaylıkla ifade edilebilir" | ✘ inverted ("hard … with examples") | ✔ | ✔ | ✔ (fragment) |
| 2:10 the dark-room mirror sentence | ✘ garbled | – skipped | ~ partly | – skipped |
| 6:10 "Velayet zıldan geçer" | ✘ "star" | – skipped | ✘ "writing" | ✘ |
| 9:08 "güneşin şuuru olsaydı … muhabere ederdi" | ✘ garbled | – skipped | ✔ | ~ fragment |
| 10:38 Kab-ı Kavseyn | (cut off) | ✔ | ✘ adds "the Companions" | ✔ |

So no engine is good enough yet:
- The **fast translate models** say something every few seconds, but they commit before the Turkish verb, question or negation arrives. Questions become statements, and some meanings invert (Halit's finding, reproduced).
- The **pause-based interpreters** get the sentences they speak right, but skip most of the Ders.

Antigravity's unreported `run1` (11:30–11:42, another Ders, 632 s, same harness before the fix) shows the same pattern:
- 3.8 spoke 216 s with 91 s gaps; at 1000 ms it first spoke after 80 s.
- 4 Live Translate spoke 501 s.
- 3.5 spoke ~656 s.

## Findings

1. **E3 confirmed: the pause-based interpreters (3.8, and 4 Live less so) don't work for a Ders as configured.** They wait for 700 ms of silence, which a speaker reading a passage aloud rarely gives (3.8 was silent from 3:31 to 8:06, then gave a short summary). `NO_INTERRUPTION` lets the backlog grow. Their sentences are the correct ones, though, so the fix is to make them speak more often (below), not to drop them.
2. **The fast translate models (3.5, `gemini-4-live-translate`) damage meaning on verb-final Turkish** (table above; the PM's verdict). 4 LT is more complete than 3.5, but not good enough either. It also repeated English speech on the English channel.
3. **Options for round 5 (the PM decides; all need credit on the key again):**
   - **a. Bridge-side turn-taking for the interpreter models:** the bridge decides when a stretch ends (a short dip of ~250 ms after enough speech, or a hard cap of ~12–15 s) and sends `activityStart`/`activityEnd` itself, instead of waiting for Google's 700 ms silence. Halit's lab uses manual VAD the same way. Keeps the current delivery path; the delay would be about one sentence (~5–15 s).
   - **b. A sentence pipeline:** speech → Turkish text (`gemini-3.5-transcribe-live` is available on the key) → cut into whole sentences → translate each with a text model and the Risale glossary, with the previous few sentences as context → speak it (Gemini TTS). Halit's design (Deepgram → GPT → ElevenLabs) is this shape, and it scored 9/10. Most accurate, most work, delay about one sentence.
   - Either way, test on the same excerpt (`source-r4b.wav`) so results compare with this table.
4. **The API key ran out of prepaid credit during the test** (`402 … prepayment credits are depleted`).
   - Open sessions kept going. The first new connection (3.5's goAway renewal at ~10 min) was refused, so 3.5 went silent for the rest.
   - The key is still out of credit now.
5. **Bug (robustness): the bridge retries a refused renewal in a tight loop.**
   - 313 reconnects in ~90 s, with no backoff and nothing shown to the organizer.
   - At the retreat that is silent listeners and no explanation (billing, a revoked key or an outage would all look the same).
   - Proposed fix, round 5: back off on reconnect failures, recognise `1011`/billing-style close reasons as fatal, and show the error on the broadcast page.
6. **Local listening needs a LAN address.** The harness's LiveKit servers announce `127.0.0.1`, and browsers (Chrome, Edge, the app's Browser pane) refuse WebRTC to it ("could not establish pc connection"). The Node test listeners don't care. For a phone or browser test on this PC, run LiveKit with `node_ip: <PC's LAN IP>`. Production uses LiveKit Cloud, so this is test-only.

## For the PM

- Listen to `retreat-test-output/round4b-2026-12-05/listen/EN-*.mp3`: same timeline, the Ders quietly underneath.
- Top up the AI Studio prepaid credit (and consider auto-reload / a budget alert) before any further test, and certainly before Dec 22.
- Decide the direction for round 5 (Q24): option a (make the interpreter models speak per sentence) or option b (sentence pipeline). Staying with 3.5 as is means accepting meaning errors like the opening question.

Checks on this folder: `npx tsc --noEmit` clean, `npm test` 28/28, `npm run build` clean. No code changed.
