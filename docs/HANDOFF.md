# Handoff: everything this work needs, in one file

Written for whoever picks this up next. Read this, then `integration/kafeelo/PATCH.md`, then the
code. Nothing here depends on a conversation.

## The goal, in the user's words

A customer messages the Kafeelo bot ("يا كافيلو اعمل لي فيديو ٣ دقايق عن كذا") on WhatsApp or
Telegram and gets a finished motion-graphics MP4 back on the same channel, with no manual step by
Awad, and the credits deducted from their balance.

## Constraints from Awad (not negotiable, still in force)

- Do not deploy to the live site, and do not touch it. The private repo auto-deploys on push, so a
  push there is a deploy.
- No spending, no foreign card, free tiers only. Prices are quoted in EGP.
- Nothing goes live until a clip has come back through a customer-style request.

## The live facts (verified, with how to re-verify)

- Live site: https://sanad-gilt-nine.vercel.app
- Supabase project: `feiedpycjfeoczvqwoal`, URL `https://feiedpycjfeoczvqwoal.supabase.co`
- Publishable (anon) key, public and safe to use: `sb_publishable_bupie1xv-lsnEKoxHn9_ew_L8A59KyC`
- The live deployment is AHEAD of the private GitHub repo. The deployed `/api/chat` already handles
  `{kind:'account', action:'view'}` and returns balance, ledger and top-ups; the repo main branch
  does not. Treat live behaviour as the truth and the repo as history.
- The account page renders `account.balance` and `account.ledger`; every movement has kind, delta
  and created_at, with kinds topup, subscription, plan, usage, trial, adjustment.
- `ya_spend` exists, is callable with the anon key, and refuses a wrong server token: POST returns
  HTTP 400, code P0001, message "forbidden". Verified by probe.
- Render cost, measured on the free public runner: 79 to 81 s of job time for a 19.88 s 1080x1080
  h264+aac clip of 1.4 MB, including installs and Egyptian TTS.
- Channel caps: Telegram bot upload 50 MB, WhatsApp Cloud API video 16 MB.
- Groq's Services Agreement §3.1/§4.2/§5.1/§6.3(c) allows commercial use on the Free tier, unlike
  the Gemini free tier. That is why the script model default is Groq.

## Database objects (already created live)

`supabase/video-2026-12-06.sql` was executed on the live project. It is additive only.

Table `ya_video`: id, session, platform ('telegram'|'whatsapp'), chat, topic, minutes (1..10),
voice ('eg'|'sd'), status ('queued'|'rendering'|'delivered'|'billing_pending'|'done'|'failed'),
scenes, stage, error, message_id, created_at, updated_at. RLS on, no anon access to the table.

Functions, all `security definer`, all with `execute` granted to anon:

| Function | Params | Who calls it | Notes |
| --- | --- | --- | --- |
| `ya_video_new` | p_session, p_platform, p_chat, p_topic, p_minutes, p_voice | webhook | anon-callable, caps itself: 1 in flight and 3 a day per chat, minutes clamped 1..10 |
| `ya_video_get` | p_key, p_id | worker | worker key only; moves queued to rendering |
| `ya_video_set_scenes` | p_key, p_id, p_scenes | worker | worker key only |
| `ya_video_done` | p_key, p_id, p_message_id | worker | worker key only, idempotent |
| `ya_video_fail` | p_key, p_id, p_stage | worker and webhook | worker key only; never un-delivers a delivered row |
| `ya_spend` | p_server, p_phone, p_action, p_model, p_channel, p_ref | webhook | checks p_server against `ya_private` |

`ya_video_new` is anon-callable, so anyone with the public key can create a row. The worker
therefore refuses any chat that is not an active account (`ya_gate2` for WhatsApp, `ya_gate_tg2`
for Telegram) before it renders, and never messages an unverified chat.

### The trap that shapes the whole billing path

`ya_spend` returns `ok:true` with `charged:0` when the `ya_actions` row for the action is missing or
inactive. A charge is only real when `charged > 0`. Every caller in this repo treats anything else
as a loud failure. The worker itself never charges; the webhook charges once per request, with
`p_ref` set to the `ya_video` row id, so a movement traces back to one video.

### The ledger keys on the account phone

WhatsApp: the chat id IS the phone number. Telegram: the chat is `tg:<chat>` and the account phone
comes from `ya_accounts.tg_chat_id`, which `ya_gate_tg2` already returns as `gate.phone`. Passing
the chat id as `p_phone` on Telegram would charge nothing and look like a success.

## What is in this repo

| File | What it is |
| --- | --- |
| `job.mjs` | the worker: `check` (preflight), `fetch`, `deliver`, `fail` |
| `.github/workflows/render.yml` | `workflow_dispatch` and `repository_dispatch` (type `render`) |
| `build.mjs`, `make-plan.mjs`, `schema.mjs`, `prompt.md` | plan, validate, voice, render |
| `index.jsx`, `brand.jsx` | 1920x1080 and 1080x1080 compositions |
| `tts/index.mjs` | voice switch: edge (default), site (`/api/video/tts`), none |
| `tts/speak.mjs` | pacing, backoff retries, fallback, per-scene provider record |
| `supabase/video-2026-12-06.sql` | the table and functions above (already live) |
| `integration/kafeelo/lib/video.js` | drop-in for the private repo: request parser, startVideo, customer texts |
| `integration/kafeelo/lib/credit.js` | drop-in: `spendForVideo` over `ya_spend`, and the credit messages |
| `integration/kafeelo/PATCH.md` | install checklist, the two exact webhook hunks, the refund endpoint contract |
| `test/job-paths.mjs` | 25 offline groups: every job path plus the site hook |
| `test/tts-resilience.mjs` | 13 offline groups: pacing, retry, fallback, summary |
| `test/schema-speech.mjs` | the spoken-length band, edge cases included |
| `test/tts-providers.mjs` | the provider seam against a fake endpoint |
| `test/credit-paths.mjs` | 9 groups: the charge path, including the ok-but-charged-zero trap |
| `test/request-parse.mjs` | 15 cases: phrasings that start a video, mentions that must not |
| `test/plan-site.mjs` | 5 groups: the planner client against a stand-in for the site endpoint |
| `scripts/smoke.mjs` | one-command pipeline smoke test: creates a row, dispatches it, never charges |
| `.github/workflows/render.yml` | also keeps the rendered clip as a workflow artifact for 7 days |

Run every offline test with
`for t in test/*.mjs; do node "$t" || break; done` (all of them but `test/plan-site.mjs` need no
network, no key and no customer; `plan-site` runs against a local stand-in).

## Env vars, and where each one goes

Worker repo secrets (`awad-abass-dev/kafeelo-video`): `SB_URL`, `SB_KEY` (the publishable key),
`VIDEO_WORKER_KEY`, `TELEGRAM_BOT_TOKEN`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`.
Optional variables: `TTS_PROVIDER`, `TTS_FALLBACK_PROVIDER`, `SITE_HOOK_URL`, `SITE_HOOK_KEY`,
`SITE_TTS_URL`, `TTS_MAX_ATTEMPTS`, `TTS_BACKOFF_MS`, `TTS_MIN_INTERVAL_MS`. All of them are
wired into the workflow with defaults, so switching voice is one repo variable.

Vercel envs for the site (private repo): `VIDEO_GITHUB_TOKEN` (fine-grained, Contents: write on
`awad-abass-dev/kafeelo-video` only), `VIDEO_WORKER_KEY` (the webhook closes rows too), optionally
`VIDEO_REPO`, `VIDEO_ACTION` (default `video`), `VIDEO_MODEL` (default `motion-v1`). `SERVER_TOKEN`
is already set on the site.

Supabase `ya_private`: row `video_worker` with the same random string as `VIDEO_WORKER_KEY`. The
value lives in Awad's vault as "Kafeelo video worker key". Never copy it into this repo, a log line
or a report.

`node job.mjs check` prints every name with present or missing and no value; the workflow runs it
first, so a missing secret fails in seconds and names itself.

## Where the plan comes from

The worker never holds a model key. `PLAN_PROVIDER=site` makes the plan step call
`POST /api/video/plan` on the product's own host, with the same shared secret as the outcome hook,
and store the answer with `ya_video_set_scenes`. The contract is in `integration/kafeelo/PATCH.md`.
The stub provider stays behind a guard: it refuses unless the row's session starts with `smoke:`,
so a customer can never receive placeholder text.

## Decisions already made

1. Flat price, not per minute, for v1: one `ya_actions` row, code `video`, 25 credits, charged once
   per video whatever its length. Per-minute tiers can come later. The row was created inactive on
   purpose, because activating it publishes the price on the pricing page and that is Awad's call.
2. Charge at request time, before the render, so a customer with no balance is refused while the
   render costs nothing.
3. Refunds are the site's job, not the worker's: the site holds the server credentials and can call
   `ya_credit` with a positive delta and kind `adjustment`. The worker reports the outcome to the
   site endpoint in `PATCH.md`; until that endpoint exists, a failed render leaves the row at stage
   `dispatch` with the charge standing. That is acceptable only while the action row is inactive,
   because nothing can be charged yet.
4. The request check is deterministic and needs an ask or a subject, not just the word فيديو. A
   passing mention of a video must never cost a customer credits.
5. Arabic-Indic digits at large sizes read wrong on screen (٥ looks like a circle, ٠ like a dot).
   Use Western digits on screen and Arabic words in the voice track.

## Consequence of the inactive action row, worth knowing before testing

While `ya_actions.code = 'video'` is inactive, `ya_spend` charges 0, and the webhook therefore
refuses every request as `billing` by design. So a customer-style request cannot produce a video
until that row is active. To prove the pipeline without touching the price, create a row directly
and dispatch it yourself (below). The charge is the only hop that needs the row active.

## Smoke test, no charge, no price change

`scripts/smoke.mjs` does steps 1 and 2 below in one command:

    SB_KEY=<publishable key> GITHUB_TOKEN=<contents:write token> \
      node scripts/smoke.mjs --chat <chat id> --topic "القهوة" --minutes 1 \
        --confirm-notified --window-open "inbound at 13:22"

Add `--dry-run` to see the two requests without sending them. Two hard gates: `--confirm-notified`
(the owner has been told a test clip is coming; an unexplained video on a real customer channel
reads as a glitch) and, on WhatsApp, `--window-open <evidence>` (the target has messaged the bot
recently, so the 24 hour window is open). The evidence text is recorded on the row's session.

WhatsApp delivery only works inside the 24 hour customer service window, which opens when the user
messages the business (Meta, "Service messages"; Twilio reports the closed window as error 63016).
So the target must have messaged the bot shortly before the run, or the job fails at `deliver`. The
same steps by hand:

1. Create a row with the anon key:
   POST `https://feiedpycjfeoczvqwoal.supabase.co/rest/v1/rpc/ya_video_new` with
   `{p_session, p_platform:'whatsapp', p_chat:'<a chat id you control>', p_topic:'<the subject>', p_minutes:1, p_voice:'eg'}`.
2. Dispatch the worker: POST `https://api.github.com/repos/awad-abass-dev/kafeelo-video/dispatches`
   with `{event_type:'render', client_payload:{job_id:'<id>'}}` and a Contents: write token.
   `workflow_dispatch` returns 403 without the Actions permission; `repository_dispatch` works with
   Contents only.
3. Watch the run and the row: it should reach `done` with a message id, and the file should arrive
   on the row's channel. A row created this way is not charged, because nothing called `ya_spend`.

## Still open

- Whether the `ya_actions` video row exists and its exact credits value. From outside, check with
  `select code, credits, active from ya_actions where code = 'video';`
- The site refund endpoint (`POST /api/video-hook`, spec in `PATCH.md`). Until it exists,
  `SITE_HOOK_URL` and `SITE_HOOK_KEY` stay unset and the worker logs "site hook not configured".
- Repo secrets and Vercel envs: being installed by the site-build agent, which has the GitHub login
  and can mint a token with Secrets write. A Contents-only token returns 403 on `actions/secrets`.
- The private repo patch is not applied, because it would deploy the live site.
