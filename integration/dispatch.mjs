import {cfg} from './config.mjs';

// repository_dispatch works with a fine-grained token that has Contents: write.
// workflow_dispatch does NOT: it needs the separate Actions permission and returns 403 without it.
export async function dispatchRender(jobId) {
  if (!cfg.githubToken) throw new Error('GITHUB_TOKEN missing');
  const r = await fetch(`https://api.github.com/repos/${cfg.githubRepo}/dispatches`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${cfg.githubToken}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json'},
    body: JSON.stringify({event_type: 'render', client_payload: {job_id: jobId}}),
  });
  if (r.status !== 204) throw new Error(`dispatch ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return true;
}
