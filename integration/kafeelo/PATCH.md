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

## Open items
1. **Refund on failure.** The charge happens before the render, so a render that fails leaves the
   customer charged. Nothing in the repo exposes a server-gated refund. Until one exists, a failed
   render needs a manual credit adjustment, or a `ya_spend` reversal function.
2. **Is 25 credits per request or per minute?** `ya_spend` charges one `ya_actions.credits` value
   per call, so a per-minute price needs either one action code per duration or a loop of calls.
   The code uses a single action code (`VIDEO_ACTION`, default `video`) until that is settled.
