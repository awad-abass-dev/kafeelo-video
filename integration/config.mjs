// One place for every name and credential the request path needs.
export const cfg = {
  dbUrl: process.env.DB_URL || '',
  dbKey: process.env.DB_KEY || '',
  // --- change these to match the real schema ---
  table: process.env.DB_TABLE || 'video_jobs',
  cols: {
    id: 'id', chat: 'chat_id', platform: 'platform', topic: 'topic',
    minutes: 'minutes', status: 'status', scenes: 'scenes', cost: 'cost',
  },
  // ---------------------------------------------
  githubRepo: process.env.GITHUB_REPO || 'awad-abass-dev/kafeelo-video',
  githubToken: process.env.GITHUB_TOKEN || '',
  telegramToken: process.env.TG_TOKEN || '',
  telegramSecret: process.env.TG_WEBHOOK_SECRET || '',
};
export const headers = () => ({
  apikey: cfg.dbKey, Authorization: `Bearer ${cfg.dbKey}`,
  'Content-Type': 'application/json', Prefer: 'return=representation',
});
