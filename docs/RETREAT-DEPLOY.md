# Retreat live translation: deploy and run it (Dec 22–30, 2026)

For the PM and whoever runs the laptop at the mixer. Written by Claude (round 4c) on top of Google's
`docs/tutorial_cloud_run.md`. Commands are for **Windows PowerShell**. Prices are estimates from
published list prices in December 2026: check the providers' pages before budgeting.

**Not yet tried end to end on Cloud Run** (Claude's session can't reach Google Cloud). Antigravity or
the PM: do the first deploy at least a week before the retreat, and note anything that differed here.

## 0. What you need

| Thing | Where | Notes |
|---|---|---|
| Google Cloud project **with billing** | console.cloud.google.com | Use the same project as the paid-tier Gemini key (AI Studio shows the project next to the key). |
| `gcloud` CLI | `winget install Google.CloudSDK`, then reopen PowerShell | `gcloud auth login` once. |
| LiveKit Cloud project | cloud.livekit.io | Delivers the audio to phones. **Ship plan** (about $50/month, 150,000 connection-minutes included, then about $0.0005/min); the free plan's 5,000 minutes run out within the first Ders. Downgrade again after the retreat. |
| This repo on your machine | `Apps\gemini-live-translate`, branch `retreat/round-1` (or `main` once you merge it) | Deploy from the branch you decided on. |

## 1. LiveKit Cloud (once)

1. Create a project (any name, e.g. `retreat-2026`).
2. **Settings → Keys → Create key.** Note the **URL** (`wss://<project>.livekit.cloud`), the **API key** and the **API secret**.
3. Billing: choose the Ship plan before Dec 22.

## 2. Google Cloud (once)

```powershell
gcloud config set project YOUR_PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com
```

**Secrets.** Create them in the console (Security → **Secret Manager** → Create secret) and paste each value. That avoids PowerShell adding line breaks. The service trims stray spaces and newlines anyway.

| Secret name | Value |
|---|---|
| `gemini-api-key` | the paid-tier Gemini key |
| `livekit-api-key` | from LiveKit step 2 |
| `livekit-api-secret` | from LiveKit step 2 |
| `broadcast-password` | the organizers' password (share it in person, not in a group chat) |

Let Cloud Run read them:

```powershell
$PN = gcloud projects describe (gcloud config get-value project) --format="value(projectNumber)"
foreach ($s in "gemini-api-key","livekit-api-key","livekit-api-secret","broadcast-password") {
  gcloud secrets add-iam-policy-binding $s --member="serviceAccount:$PN-compute@developer.gserviceaccount.com" --role="roles/secretmanager.secretAccessor"
}
```

## 3. Deploy

From the repo folder (on the branch you decided on):

```powershell
gcloud run deploy retreat-live-translate `
  --source . `
  --region us-east4 `
  --allow-unauthenticated `
  --min-instances 0 `
  --max-instances 1 `
  --concurrency 500 `
  --cpu 1 --memory 1Gi `
  --timeout 3600 `
  --no-cpu-throttling `
  --set-secrets "GEMINI_API_KEY=gemini-api-key:latest,LIVEKIT_API_KEY=livekit-api-key:latest,LIVEKIT_API_SECRET=livekit-api-secret:latest,BROADCAST_PASSWORD=broadcast-password:latest" `
  --set-env-vars "LIVEKIT_URL=wss://YOUR-PROJECT.livekit.cloud"
```

Why these settings:
- `--max-instances 1`: all listeners of a language **must** share one Gemini session, and the sessions live in that one server's memory. Never raise it.
- `--no-cpu-throttling` and `--timeout 3600`: the translators run between requests, so the CPU must stay on.
- `--concurrency 500`: when the Ders starts, everyone taps at once.
- `us-east4` (Virginia) is the region closest to Ocean City.
- `.gcloudignore` keeps `.env.local` (your key) out of the upload.

**Engine (Q24):** to deploy with the pause-based interpreter instead of the default, add `GEMINI_MODEL=gemini-3.8-live` to `--set-env-vars` (comma-separated). Switching later doesn't need a rebuild:

```powershell
gcloud run services update retreat-live-translate --region us-east4 --update-env-vars GEMINI_MODEL=gemini-3.8-live
```

(`--remove-env-vars GEMINI_MODEL` goes back to 3.5 Live Translate.) Each update restarts the service, which drops anyone listening, so do it between sessions.

**During the retreat days** (Dec 22–30), keep one instance warm so the first Ders of the day doesn't wait for a cold start (about $1.70 a day):

```powershell
gcloud run services update retreat-live-translate --region us-east4 --min-instances 1
```

and set it back to `0` after Dec 30.

## 4. Check it (10 minutes)

The deploy prints a URL like `https://retreat-live-translate-xxxx.us-east4.run.app`.

1. Open `<URL>/` on the laptop: it lists Main Hall and Grand II.
2. Open `<URL>/session/main-hall/broadcast` and enter the password. The page shows the channel.
3. On a phone: `<URL>/session/main-hall/watch?lang=tr`. Tap **English**, then play a Turkish Ders from YouTube into the laptop mic.
   - Within a few seconds the phone says "Canlı · English", plays the voice and shows captions.
   - The broadcast page lists the language, the listener count and the engine.
4. **iPhone lock screen (B7):** while listening, lock the iPhone for 2 minutes. Does the sound keep playing? If it stops, does it come back when you unlock (maybe after "Sesi açmak için dokunun")? Tell Claude/Antigravity either way.
5. Logs if something is off: Cloud Run → `retreat-live-translate` → **Logs** (or `gcloud run services logs read retreat-live-translate --region us-east4 --limit 100`). Look for `[TranslationBridge:en]` lines.

## 5. Put it in the app

In the retreat app: `/admin` → **Modules** → **Live Translation** → URL:

```
<URL>/session/main-hall/watch
```

The app adds `?lang=` (labels in the guest's app language) by itself. The tab appears for guests once a real URL is set (R21-1). Grand II's link is `<URL>/session/grand-ii/watch` (Q21: is a ladies' channel needed?).

## 6. On the day (laptop at the mixer)

1. **Before the Ders (10 min):**
   - Connect the mixer's line out to the laptop (USB audio interface or line-in).
   - Laptop on power, sleep off.
   - Open `<URL>/session/main-hall/broadcast`, choose the input, tick **Mixer / line feed**, and start.
2. **Test:** one phone on English. The broadcast page shows the listener and "active".
3. **Announce:** "Live translation: open the retreat app → Live Translation. Use headphones."
4. **During:**
   - Leave the broadcast page open and in front. Muting the mic between parts is fine: guests keep their place.
   - If the laptop or the page dies, reopen the broadcast page. Guests' pages reconnect by themselves within ~15 s.
5. **After:** **End broadcast**. Each language's translator stops when the organizer leaves or its last listener leaves, so Gemini isn't billed while nobody listens.

## 7. Costs (rough, for 9 days)

| Item | Estimate |
|---|---|
| Gemini, 3.5 Live Translate | ~$2.20 per hour per language channel (~$0.037/min). E.g. 2 Ders × 1.5 h × 9 days × 1 language ≈ **$60**. |
| Gemini, 3.8 Live (if chosen) | ~$1.40 per hour per channel (~$0.023/min) ≈ **$40** for the same. |
| LiveKit Cloud | Ship plan $50. Each connected phone counts per minute. E.g. 100 listeners × 3 h/day × 9 days = 162,000 min, which is about 12,000 min over, so **≈ $56**. Check the usage page after day 1. |
| Cloud Run | ~$0.07/hour while an instance runs (1 vCPU, 1 GiB, CPU always on). With min-instances 1 for 9 days ≈ **$16**. |

Pages only count as connected while open. Since round 4c, the guest page no longer keeps the screen on while it is only waiting for the next session, so phones sleep (and disconnect) between Ders as usual.

## 8. If something goes wrong

| Symptom | Likely cause | Fix |
|---|---|---|
| Broadcast page: "Incorrect password" | wrong password, or the secret holds something else | Check the `broadcast-password` secret's latest version. |
| Broadcast page: "Broadcasting is disabled: BROADCAST_PASSWORD is not set on the server." | the `broadcast-password` secret is missing or not attached | Section 2, then redeploy with `--set-secrets` as in section 3. |
| "LiveKit credentials not configured" | a LiveKit secret or `LIVEKIT_URL` is missing | Section 2 and 3. |
| Guests stuck on "Translation starts when the speaker begins" | broadcast page not started, or the mic is muted | Start or unmute it on the laptop. |
| Guests see "Starting translation…" for long, logs show a Gemini error | key invalid, out of quota, or a model id typo | Logs → the `Gemini` line; check the key's project billing and `GEMINI_MODEL`. |
| Static / noise instead of a voice | an old build without the round 4a fix | Redeploy from `retreat/round-1` at or after `838eb6c`. |
| Everything worked, now nothing | a new deploy is rolling out, or the instance restarted | Wait 30 s; guest pages repair themselves. Roll back: Cloud Run → Revisions → send 100 % traffic to the previous one. |

## 9. After the retreat

- `--min-instances 0`, or delete the service (`gcloud run services delete retreat-live-translate --region us-east4`).
- Downgrade LiveKit to the free plan.
- Rotate the broadcast password.
- Keep or delete the Gemini key.
