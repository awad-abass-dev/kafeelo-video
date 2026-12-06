# Wiring video into the kafeelo repo

Four changes. Nothing else in the repo moves, and nothing here touches the site.

## 1. Database (Supabase SQL editor, once)
Run `supabase/video-2026-12-06.sql`. It only adds: the `ya_video` table and five functions.
Then set the worker key, which the render worker uses instead of any personal credential:

    insert into public.ya_private (k, v) values ('video_worker', '<long random string>')
      on conflict (k) do update set v = excluded.v;

Keep that same string for the GitHub secret `VIDEO_WORKER_KEY`.

## 2. `lib/video.js`
Copy `integration/kafeelo/lib/video.js` to `lib/video.js`. It uses the repo's own `sbRpc`,
so it inherits the same Supabase key and the same error shape as the rest of `lib/`.

## 3. `api/telegram.js`
Import, next to the other lib imports:

    import { videoRequest, startVideo, videoQueuedText, videoBusyText, videoLimitText, videoFailText } from '../lib/video.js';

Insert after `if (!text) return;` and before `const t0 = Date.now();`:

    const vid = videoRequest(text);
    if (vid) {
      const r = await startVideo({ session, platform: 'telegram', chat: chatId, minutes: vid.minutes, voice: vid.voice, topic: vid.topic });
      const reply = r.ok ? videoQueuedText(r.minutes) : (r.reason === 'busy' ? videoBusyText() : r.reason === 'limit' ? videoLimitText() : videoFailText());
      await send(token, chatId, reply);
      return;
    }

## 4. `api/whatsapp.js`
Same import path, inserted after `if (!text) return;` and before the `// Model first, send second` comment:

    const vid = videoRequest(text);
    if (vid) {
      const r = await startVideo({ session, platform: 'whatsapp', chat: from, minutes: vid.minutes, voice: vid.voice, topic: vid.topic });
      await readP;
      const reply = r.ok ? videoQueuedText(r.minutes) : (r.reason === 'busy' ? videoBusyText() : r.reason === 'limit' ? videoLimitText() : videoFailText());
      const sent = await sendText(phoneId, token, from, reply);
      return { ok: sent.ok, error: sent.error, timing: { video: r.ok ? 'queued' : r.reason } };
    }

## Env vars to add in Vercel
- `VIDEO_GITHUB_TOKEN` — fine-grained, Contents: write on `awad-abass-dev/kafeelo-video` only.
- `VIDEO_WORKER_KEY` — the same random string you put in `ya_private`.
- `VIDEO_REPO` — optional, defaults to `awad-abass-dev/kafeelo-video`.

## Why this shape
- The video check is deterministic and runs before the model: a request for a video never
  depends on the model choosing to act, and costs no tokens.
- The bot answers "بجهز" immediately, and the worker sends the file later through its own
  channel credentials. The 60 second Vercel limit is never in the path.
- The cap in `ya_video_new` (one in flight, three a day) is a PLACEHOLDER, not a price.
  The live product already has a real credit balance and a movement ledger: the account page
  renders `account.balance` and `account.ledger` (each movement has kind, delta, created_at),
  with kinds topup, subscription, plan, usage, trial and adjustment. A video should be a
  `usage` movement, charged through the same path as everything else. That code is in the
  deployed build and not in this repo, so the exact function signature has to be read from
  the deployment before the cap is replaced.
