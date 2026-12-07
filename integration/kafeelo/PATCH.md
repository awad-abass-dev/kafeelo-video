# Wiring video into the kafeelo repo

Four changes. Nothing else in the repo moves, and nothing here touches the site.

## Checklist, in order
1. `ya_actions` row for the video action, `active = true`. Without it `ya_spend` returns ok:true
   and charges nothing, and the webhook will refuse every request as `billing`. That refusal is
   the correct behaviour, not a bug: it is what stops a free video.
2. `ya_private` row `video_worker` (SQL in step 1 below). The value is in the user's vault as
   "Kafeelo video worker key".
3. GitHub secrets on `awad-abass-dev/kafeelo-video`: `SB_URL`, `SB_KEY`, `VIDEO_WORKER_KEY`,
   `TELEGRAM_BOT_TOKEN`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`. The same `VIDEO_WORKER_KEY` goes
   into the Vercel env for the webhook.
4. Vercel envs for the site: `VIDEO_GITHUB_TOKEN`, `VIDEO_WORKER_KEY`, and optionally
   `VIDEO_REPO`, `VIDEO_ACTION`, `VIDEO_MODEL`.
5. Copy `lib/video.js` and `lib/credit.js`, then the two webhook hunks below.

## 1. Database (Supabase SQL editor, once)
Run `supabase/video-2026-12-06.sql`. It only adds: the `ya_video` table and five functions.
Then set the worker key, which the render worker uses instead of any personal credential:

    insert into public.ya_private (k, v) values ('video_worker', '<long random string>')
      on conflict (k) do update set v = excluded.v;

Keep that same string for the GitHub secret `VIDEO_WORKER_KEY`.

## 2. `lib/video.js` and `lib/credit.js`
Copy `integration/kafeelo/lib/video.js` to `lib/video.js` and
`integration/kafeelo/lib/credit.js` to `lib/credit.js`. Both use the repo's own `sbRpc`, so
they inherit the same Supabase key and the same error shape as the rest of `lib/`.

`lib/credit.js` calls `ya_spend(p_server, p_phone, p_action, p_model, p_channel, p_ref)` with
`SERVER_TOKEN`, charges with `p_ref` set to the video row id, and treats `charged > 0` as the
only success signal, because an inactive `ya_actions` row returns ok:true and charges nothing.

## 3. `api/telegram.js`
Import, next to the other lib imports:

    import { videoRequest, startVideo, videoQueuedText, videoBusyText, videoLimitText, videoFailText } from '../lib/video.js';
    import { creditText } from '../lib/credit.js';

Insert after `if (!text) return;` and before `const t0 = Date.now();`:

    const vid = videoRequest(text);
    if (vid) {
      // gate.phone is the account phone for this Telegram chat, which is what the ledger keys on.
      const r = await startVideo({ session, platform: 'telegram', chat: chatId, phone: gate.phone,
        minutes: vid.minutes, voice: vid.voice, topic: vid.topic });
      const reply = r.ok ? videoQueuedText(r.minutes)
        : r.reason === 'busy' ? videoBusyText()
        : r.reason === 'limit' ? videoLimitText()
        : r.reason === 'insufficient' ? creditText.insufficient(r.need, r.balance)
        : r.reason === 'billing' ? creditText.failed()
        : videoFailText();
      await send(token, chatId, reply);
      return;
    }

## 4. `api/whatsapp.js`
Same import path, inserted after `if (!text) return;` and before the `// Model first, send second` comment:

    const vid = videoRequest(text);
    if (vid) {
      // On WhatsApp the chat id IS the phone number, so the ledger keys straight off it.
      const r = await startVideo({ session, platform: 'whatsapp', chat: from, phone: from,
        minutes: vid.minutes, voice: vid.voice, topic: vid.topic });
      await readP;
      const reply = r.ok ? videoQueuedText(r.minutes)
        : r.reason === 'busy' ? videoBusyText()
        : r.reason === 'limit' ? videoLimitText()
        : r.reason === 'insufficient' ? creditText.insufficient(r.need, r.balance)
        : r.reason === 'billing' ? creditText.failed()
        : videoFailText();
      const sent = await sendText(phoneId, token, from, reply);
      return { ok: sent.ok, error: sent.error, timing: { video: r.ok ? 'queued' : r.reason } };
    }

## Env vars to add in Vercel
- `VIDEO_GITHUB_TOKEN` — fine-grained, Contents: write on `awad-abass-dev/kafeelo-video` only.
- `VIDEO_WORKER_KEY` — the same random string you put in `ya_private`. The webhook needs it too,
  to close a row whose charge failed; otherwise that row would block the chat with "busy".
- `VIDEO_REPO` — optional, defaults to `awad-abass-dev/kafeelo-video`.
- `VIDEO_ACTION` — optional, defaults to `video`; must match the `ya_actions` code.
- `VIDEO_MODEL` — optional, defaults to `motion-v1`; recorded on the usage movement.
- `SERVER_TOKEN` — already set in the site; `ya_spend` checks it against `ya_private`.

## Why this shape
- The video check is deterministic and runs before the model: a request for a video never
  depends on the model choosing to act, and costs no tokens.
- The bot answers "بجهز" immediately, and the worker sends the file later through its own
  channel credentials. The 60 second Vercel limit is never in the path.
- The charge is `ya_spend` at request time, before the render, so a customer with no balance is
  refused while it costs nothing. The row id is the `p_ref`, so a movement traces back to the video.
- The cap in `ya_video_new` (one in flight, three a day) stays as a spam guard, not as a price.
  The price is the `ya_actions` row, so changing the price is a row update, never a deploy.
- The live product already has the ledger: the account page renders `account.balance` and
  `account.ledger`, and `ya_spend` writes the movement. A video is a `usage` movement with the
  video row id as its ref.

## The price

Flat, not per minute: one `ya_actions` row, code `video`, 25 credits, charged once per video
whatever its length, inside the 1 to 10 minute cap. Per-minute tiers can come later, once a few
videos have run and there is evidence of what one is worth. The row was created **inactive** on
purpose, because activating it publishes the price on the pricing page.

Consequence, so nobody debugs the wrong thing: while that row is inactive `ya_spend` charges 0, and
the webhook refuses every request as `billing` by design. That is the guard working, not a bug. To
prove the pipeline before the price is published, create a row directly and dispatch it (see
`docs/HANDOFF.md`), which exercises render and delivery without touching the price.

## Site endpoint: the plan

The site holds the model key, so the worker asks the site to write the plan and never holds a key
itself. `PLAN_PROVIDER=site` makes the plan step call this.

    POST /api/video/plan
    content-type: application/json
    x-video-hook: <SITE_HOOK_KEY>

    {"job_id": "<uuid>", "topic": "<the customer's words>", "minutes": 2, "voice": "eg"}

Answer 200 with the plan in the shape `ya_video_set_scenes` takes:

    {"title": "...", "voice": "eg", "gender": "female", "scenes": [
      {"type": "title|bullets|stat|quote|outro", "text": "...", "sub": "...", "items": ["..."], "voice": "<what the narrator says>"}
    ]}

The worker validates the answer before using it and rejects it if the scene count is outside three
to five per minute, if a scene type is unknown, or if any text is too long. It also overwrites the
outro handle with the real bot handle, so a model cannot print a wrong one on a customer's screen.
Any non-200 answer fails the plan step and the run log carries the status and the body.

## Site endpoint: refunds for a charged render that failed

The worker cannot refund: it has no server credential and no ledger write. It reports the outcome
and the site decides. Two env vars on the worker repo switch it on (`SITE_HOOK_URL`,
`SITE_HOOK_KEY`); until both are set the worker logs "site hook not configured" and nothing else
changes.

Request, exactly as `job.mjs` sends it:

    POST <SITE_HOOK_URL>
    content-type: application/json
    x-video-hook: <SITE_HOOK_KEY>

    {"job_id": "<uuid>", "outcome": "delivered" | "failed", "stage": "<stage>",
     "platform": "telegram" | "whatsapp", "minutes": 3}

`stage` is `done` on a delivery, or the failure stage: `plan`, `tts`, `render`, `deliver`,
`dispatch`, `default`, `unauthorized`, `credit`, `billing`. The body carries no chat id, no phone
and no text; the site already holds the row.

Refund rule, in the site: refund when `outcome` is `failed` and `stage` is not one of
`unauthorized`, `credit`, `billing`. Those three mean no charge was taken. Every other stage means
the request-time charge stands and the customer got nothing.

Requirements on the site side:
- Authenticate with `x-video-hook` against a value in the site's env, and reject without it.
- Idempotent by `job_id`: the worker retries a failed job, so the same outcome can arrive twice. A
  refund is written only if no `adjustment` movement already exists for that ref.
- Write the refund as `ya_credit` with a positive delta and kind `adjustment`, with the ref set to
  the `job_id`, so the movement pairs with the `usage` movement the charge wrote.
- Read the charged amount from the ledger for that ref, never from the request body.
- Answer 200 with `{ok:true}`, or 409 when it was already processed. Any other status makes the
  worker log the failure and carry on; the customer's delivery is never undone by a hook error.

## Delivery: POST SITE_DELIVER_URL

The site sends the file on the row's own chat, because it holds the channel tokens. The worker names
the run and nothing else:

    POST <SITE_DELIVER_URL>
    x-video-worker: <VIDEO_WORKER_KEY>
    Authorization: Bearer <VIDEO_WORKER_KEY>

    {"id": "<job id>", "run_id": "<github run id>", "artifact_id": "<optional>",
     "platform": "telegram" | "whatsapp", "minutes": 3, "bytes": 1234567}

Answer 200 with `{ok:true, message_id:"..."}` and the worker closes the row with that message id. The
answer is logged verbatim, status plus body, so the run log carries the site's own account of what it
did.

**The worker needs no channel token when the site delivers.** `SITE_DELIVER_URL` set means the site
posts the file, so a Telegram job runs with no `TELEGRAM_BOT_TOKEN` on this repo. Before 2026-12-07 the
fetch step demanded the channel token anyway and stopped two real Telegram rows at stage `fetch` with
`missing secret(s): TELEGRAM_BOT_TOKEN`, while the site could have delivered both. The token is only
required when `SITE_DELIVER_URL` is unset and the worker sends directly.

**A failure the site accepted is the site's message to send.** When the hook takes the failure report,
the site closes the row, settles the credit and tells the customer, and the worker sends nothing. The
worker only notifies the customer directly when the hook is unset or refused the report, and only if
it holds that channel's token.

**409 means the site is already sending this job** (`{"ok":false,"error":"in_progress"}`). The worker
waits and retries: three attempts at 0 s, 5 s and 15 s, configurable with `SITE_DELIVER_RETRY_MS`.
Before that, a single 409 failed a run whose video was fine (2026-12-06 14:54). 408, 429 and 5xx are
retried the same way; any other status is a real refusal and stops at once, because the site keys the
call on the job id and a repeat is safe there.

## Speech: POST /api/video/tts (route live; worker calls it per scene, switch still held)

The worker holds no speech key, same as the plan step. It calls the site once per scene.

Request, `x-video-hook` auth, same secret as the other two endpoints:

    {"text": "<the scene's voice line, verbatim>", "voice": "eg" | "sd",
     "gender": "female" | "male", "style": "<optional delivery note, may be empty>"}

Response: 200 with the audio bytes as the body, `Content-Type: audio/wav` or `audio/mpeg`. The
worker writes the bytes straight to disk and reads the duration with ffprobe, so any format ffmpeg
can decode works. A non-2xx status is reported as `tts endpoint <status>: <first 200 chars>` and the
job fails at stage `tts`; an empty body is an error too, never a silent silent clip.

Notes for the site side:
- `voice` is the language choice, not a voice id: `eg` is Egyptian, `sd` is Standard Arabic as the
  fallback for Sudanese. Pick the Gemini voice for each inside the endpoint, and honour `gender`.
- `style` is where a natural-delivery instruction goes, for example asking for an ordinary speaking
  voice rather than an announcer. The worker sends whatever the plan carries, or `TTS_STYLE`.
- One call per scene, up to 15 per job, and the texts are short (a few hundred characters each).
  Sequential is fine; the worker waits on each one.
- Keep the response under a few hundred KB per scene. The worker does not stream.

Worker side, already in place: `TTS_PROVIDER=site` selects it, `SITE_TTS_URL` must be set,
`SITE_HOOK_KEY` or `VIDEO_WORKER_KEY` is the auth. `TTS_PROVIDER=edge` remains the free fallback,
`none` renders on-screen text only.

### Spoken length: what the plan is measured against

Character count alone does not predict duration. On edge-tts ar-EG-SalmaNeural the same 809
characters came out as 79 s of long sentences and 137 s of short ones, because every full stop is a
pause. Six clips between 18 s and 137 s fitted to 11.4 characters per second of speech, plus 1.1 s
per full stop and 0.13 s per Arabic comma, predicting every clip within 1.4 s.

So `schema.mjs` estimates the spoken seconds of a plan, and the planning budget is about **540
characters per spoken minute** (so 1,080 for two minutes, not the old 1,400). A plan written at the
old 700 a minute passes the old rule and renders about 1.5x long.

The estimate is **reported, never refused**. It used to be a hard validation error, and on
2026-12-06 14:46 that killed a real row four seconds short of the band: `INVALID plan [ 'spoken length
~92s outside 96-156s for 2 min' ]`. A customer who paid for a video gets the video and the log says
how far off it is. Structural problems (unknown scene key, wrong scene count, text too long) are still
fatal, because those cannot render at all.

The estimate is checked before a render. After the render, `build.mjs` measures the audio that
exists and logs it (`speech length: 59.1s for 1 min requested (515 chars, 523 chars/min, 0.98x)`),
annotates the run when it is outside the same band, and writes it into `speech.json`. It never fails
a job and never cuts audio to fit: a paid customer getting a slightly long video beats getting
nothing.

### What the worker does when the endpoint refuses (tts/speak.mjs)

The route runs on a free tier, so `tts_429` after a short burst is expected, not exceptional. A paid
job must still come back with audio:

- Calls are paced (`TTS_MIN_INTERVAL_MS`, default 6000) so a burst never leaves the runner. Only the
  `site` provider is paced; free edge-tts has no quota and is not slowed down.
- A 408, a 429 or any 5xx is retried with exponential backoff (`TTS_BACKOFF_MS`, default 10000,
  doubling, `TTS_BACKOFF_MAX_MS` cap, 25% jitter) up to `TTS_MAX_ATTEMPTS` (default 4). A
  `Retry-After` header, or `retry_after` in the body, wins over the backoff.
- A 4xx that is not 408 or 429 is a bad request and falls back at once instead of burning minutes.
- When the endpoint has refused for good, the fallback (`TTS_FALLBACK_PROVIDER`, default edge)
  speaks that scene and every later one, so the run degrades in voice instead of failing.
- Each scene records the provider that spoke it in `speech.json`, and the step summary prints
  `speech: site 6/8, edge 2/8 (fallback 2/8 = 25%)`, so the fallback rate is visible afterwards.
- Logs carry status and code only, never the response body: the run log of a public repo is public
  and a body can echo the scene's text.

### Open: the shape may become one call per video

The free tier allows ten requests per day per model, which a per-scene client spends on two videos.
The site is expected to accept a single narration (up to 2,500 characters) and the worker to split
the returned audio into scenes on character-proportional boundaries snapped to the nearest silence.
The retry and fallback rules above still apply, but the attempt budget has to drop to one retry,
because each attempt spends a tenth of the day. Not written yet: waiting on the site's confirmed
body. Until then `TTS_PROVIDER` stays `edge`.
