<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Retreat fork — read this first (Claude and Antigravity)

This is the Risale-i Nur Winter Retreat's fork of Google's `gemini-live-translate-livekit`
(retreat Dec 22–30, 2026, Ocean City MD). Start with **`RETREAT.md`**: what was changed from
upstream and why, the open review round, and the rules below in more detail.

- **Product decisions come only from the PM** (the repo owner). They are recorded in the
  companion app's log: `mbakbulut/retreat-companion` → `PROJECT_LOG.md` §3 (D33–D37 are about live
  translation). Unclear → ask there (§4), don't build.
- **Names:** the coding agent that works with Claude is **Antigravity**. **Gemini** in this repo always means
  Google's model / Live API that does the translating (PM, D37). Files and log rows from rounds 1–3 still say
  "Gemini" for the agent; new ones say Antigravity.
- **Two agents, one implementer at a time.** Claude and Antigravity take turns: the implementer writes
  `REVIEW_FOR_ANTIGRAVITY_ROUND<N>.md` / `REVIEW_FOR_CLAUDE_ROUND<N>.md`, the reviewer answers with
  `RESPONSE_FOR_<AGENT>_ROUND<N>.md` (rounds 1–3 used `REVIEW_FOR_GEMINI_ROUND<N>.md`). Log every
  change in `RETREAT.md` §5.
- Keep retreat code in `src/lib/retreat*.ts` and stay close to upstream elsewhere (easier merges).
- English and Turkish only; guest-page labels follow the app language `?lang=` (D29), never the
  listening language. Wording: "Main Hall" / "Ana Salon", never "ballroom" / "balo salonu" (D28).
- Default-deny: organizer actions need `BROADCAST_PASSWORD` (header `x-broadcast-password`);
  production refuses to broadcast without it. No recordings (D33).
- Checks before handing back: `npx tsc --noEmit`, `npm test`, `npm run build`, and lint clean for
  the files you touched (upstream itself does not pass `npm run lint`).
