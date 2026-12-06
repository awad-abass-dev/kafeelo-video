import {cfg, headers} from './config.mjs';

export async function createJob({chatId, platform, topic, minutes, cost = 1}) {
  const body = {
    [cfg.cols.chat]: chatId, [cfg.cols.platform]: platform, [cfg.cols.topic]: topic,
    [cfg.cols.minutes]: minutes, [cfg.cols.status]: 'queued', [cfg.cols.cost]: cost,
  };
  const r = await fetch(`${cfg.dbUrl}/rest/v1/${cfg.table}`, {method: 'POST', headers: headers(), body: JSON.stringify(body)});
  const t = await r.text();
  if (!r.ok) throw new Error(`createJob ${r.status}: ${t.slice(0, 300)}`);
  const rows = JSON.parse(t);
  return Array.isArray(rows) ? rows[0] : rows;
}

export async function setJobScenes(id, plan) {
  const r = await fetch(`${cfg.dbUrl}/rest/v1/${cfg.table}?${cfg.cols.id}=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', headers: headers(),
    body: JSON.stringify({[cfg.cols.scenes]: plan}),
  });
  if (!r.ok) throw new Error(`setJobScenes ${r.status}: ${(await r.text()).slice(0, 300)}`);
}
