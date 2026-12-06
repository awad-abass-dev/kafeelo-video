# Wiring the request path

Vercel function `POST /api/telegram` (webhook set with `setWebhook` and `secret_token`).

Env vars: `DB_URL`, `DB_KEY`, `GITHUB_TOKEN` (Contents: write on awad-abass-dev/kafeelo-video),
`GITHUB_REPO`, `TG_TOKEN`, `TG_WEBHOOK_SECRET`, and for the model `PLAN_PROVIDER` plus `GROQ_KEY` or `CF_ACCOUNT_ID`/`CF_KEY`.

Flow: message -> `parseRequest` (Arabic digits and "دقايق" understood) -> `createJob` row -> `makePlan` -> validator
-> `setJobScenes` -> `dispatchRender` (repository_dispatch, event_type `render`) -> reply "بجهز".
The workflow then fetches the row, renders, sends the file and deducts credits.
