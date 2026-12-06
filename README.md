# kafeelo-video

Render worker for Kafeelo motion-graphics videos.

Flow: a request becomes a scene JSON (`schema.mjs` validates it) -> `build.mjs` synthesizes the voice and sets frame counts from the real audio length -> Remotion renders 1080p -> `job.mjs` delivers the MP4 and deducts credits.

- `index.jsx` - 1920x1080 composition (`V`).
- `brand.jsx` - 1080x1080 composition (`Brand`), Cairo font, black/orange.
- `.github/workflows/render.yml` - real job: fetches a job row by id, renders, delivers.
- `.github/workflows/demo.yml` - self-contained render of a scene file in the repo, for measuring.
- `tts/index.mjs` - provider switch: `edge` | `none` | `gemini` (paid, not implemented).

Secrets (repo settings): `DB_URL`, `DB_KEY`, `TG_TOKEN`. Repo variable: `TTS_PROVIDER`.
This repo is public, so workflow inputs must never carry customer text.
