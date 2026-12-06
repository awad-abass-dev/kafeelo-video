// Local stand-in for Supabase REST + Telegram Bot API, used only to test job.mjs offline.
import http from 'node:http';
const PORT = 8799;
const job = {id: 'job-1', status: 'queued', chat_id: 555, platform: 'telegram', minutes: 3,
  scenes: JSON.parse(process.env.SCENES_JSON || '{"title":"t","scenes":[]}')};
const log = [];
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const u = new URL(req.url, 'http://x');
  log.push(`${req.method} ${u.pathname}${u.search} bytes=${body.length}`);
  const json = (o, code = 200) => { res.writeHead(code, {'Content-Type': 'application/json'}); res.end(JSON.stringify(o)); };
  if (u.pathname === '/rest/v1/video_jobs' && req.method === 'GET') return json([job]);
  if (u.pathname === '/rest/v1/video_jobs' && req.method === 'PATCH') { Object.assign(job, JSON.parse(body.toString())); return json(null, 204); }
  if (u.pathname === '/rest/v1/rpc/deduct_video_credits') { job.credits_deducted = true; return json({ok: true}); }
  if (u.pathname.startsWith('/bot')) {
    const method = u.pathname.split('/').pop();
    const s = body.toString('latin1');
    const chat = /name="chat_id"\r\n\r\n([^\r]+)/.exec(s)?.[1];
    const hasVideo = /name="video"; filename="([^"]+)"/.exec(s)?.[1];
    console.log(`STUB ${method} chat=${chat} video=${hasVideo || '-'} bytes=${body.length}`);
    return json({ok: true, result: {message_id: 4242, chat: {id: Number(chat)}}});
  }
  if (u.pathname === '/_log') return json(log);
  json({error: 'no route'}, 404);
});
server.listen(PORT, () => console.log('stub on', PORT));
