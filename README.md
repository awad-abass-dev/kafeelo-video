# kafeelo-video

Render worker for Kafeelo videos. A customer asks the bot for a video; this repo renders it and
sends the file back on the same channel. No manual step.

## Flow

1. The bot webhook (in the private `kafeelo` repo) sees a video request, creates a `ya_video`
   row, charges the account with `ya_spend`, then dispatches `event_type: render` with the row id.
   It answers the customer immediately. The charge happens here, before any render, so an account
   with no balance is refused while the render costs nothing. This worker never charges.
2. `.github/workflows/render.yml` starts, fetches the row, renders 1080p, sends the file on
   Telegram or WhatsApp, and closes the row.
3. On any failure the workflow tells the customer in their own channel, marks the row failed, and
   reports the outcome to the site, which owns the refund (see `integration/kafeelo/PATCH.md`).

## Files

- `job.mjs` — `fetch` / `deliver` / `fail` against the `ya_video` table over Supabase RPC.
- `build.mjs` — validates the scene plan, makes the voice, sets frame counts from the real audio.
- `make-plan.mjs` — request to validated scene JSON (stub, groq, cloudflare, gemini).
- `schema.mjs` — the only shape a scene plan may take. Rejects unknown keys and out-of-range values.
- `prompt.md` — the Egyptian-Arabic script prompt.
- `index.jsx` — 1920x1080 composition (`V`). `brand.jsx` — 1080x1080 (`Brand`).
- `tts/index.mjs` — voice switch: `edge` | `none` | `gemini` (paid tier only).
- `supabase/video-2026-12-06.sql` — the `ya_video` table and its five functions.
- `integration/kafeelo/` — the drop-in `lib/video.js` and the exact patch for the bot webhooks.
- `test/job-paths.mjs` — offline tests for every job path. `test/credit-paths.mjs` — the
  charge-at-request path, including the ok-but-charged-zero trap. `test/request-parse.mjs` — the
  phrasings that start a video and the mentions that must not. `test/*.json` — sample plans.

## Secrets and variables

| Name | Where | What |
| --- | --- | --- |
| `SB_URL` | repo secret | Supabase project URL |
| `SB_KEY` | repo secret | the site's publishable key (same one the app uses) |
| `VIDEO_WORKER_KEY` | repo secret | matches `ya_private` row `video_worker` |
| `TELEGRAM_BOT_TOKEN` | repo secret | the Kafeelo bot |
| `WHATSAPP_TOKEN` | repo secret | WhatsApp Cloud API token |
| `WHATSAPP_PHONE_ID` | repo secret | WhatsApp phone number id |
| `TTS_PROVIDER` | repo variable | `edge` (default), `none`, or `gemini` |

Run `node job.mjs check` to see every secret by name with present or missing, without printing
any value. The workflow runs it first, so a missing secret fails in seconds and says which one.

This repo is public: never put customer text in a workflow input or a log line.

## Where to start reading

`docs/HANDOFF.md` holds the goal, the constraints, the live facts, every RPC call with its exact
parameters, the decisions already made, and the smoke test that needs no charge.

## Credits

The webhook charges with `ya_spend(p_server, p_phone, p_action, p_model, p_channel, p_ref)` and
treats `charged > 0` as the only success. An inactive or missing `ya_actions` row returns
`ok: true` with `charged: 0`; the webhook closes the job as `billing` rather than render free.
`p_ref` is the `ya_video` row id, so every usage movement traces back to one video.

The request check is deterministic and needs an ask or a subject, not just the word "فيديو": a
passing mention must never cost a customer credits.

The price is flat, not per minute: one `ya_actions` row, code `video`, 25 credits per video inside
the 1 to 10 minute cap. That row is inactive until the price is published, and while it is inactive
every request is refused as `billing` by design, because nothing may be charged at 0.

## Measured

19.88 s, 1080x1080, h264 + aac, 1.4 MB, 79 to 81 seconds of total job time on the free
public-repo runner (4 vCPU), including installs, Egyptian TTS and the render.
