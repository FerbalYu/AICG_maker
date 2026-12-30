# GrokMaker

Local Vite + React workbench for xAI Grok image/video generation and editing, with Express + SQLite history, local media storage, task health, and storage management.

## Quick Start

```bash
npm install
cp .env.example .env
# set XAI_API_BASE_URL and XAI_API_KEY (server-side)
# optional: VITE_API_URL=http://localhost:3001

npm run dev:server   # backend :3001 (loads .env)
npm run dev          # frontend
```

Video flow is async: create job → store `request_id` → poll `GET /v1/videos/{request_id}` → download to `media/` → save local URL in SQLite.

## Architecture Overview

Grok Imagine-style UX:
- Main page = dark masonry **gallery** of history
- Bottom floating **composer** creates image/video with params
- Click item → **detail** page with multi-asset thumbs + prompt bar

Data model:
- `generations` = one prompt/job
- `media_assets` = many images/videos under that job

All xAI calls go through backend active provider (env bootstrap or SQLite `api_providers`). See `docs/architecture.md`.

## Directory Structure

```
src/
  App.tsx
  api.ts
  notifications.ts             # Ant Design style notification store (open/success/info/warning/error/destroy)
  NotificationHost.tsx         # fixed-corner stack, mounted once in main.tsx
  components/Composer.tsx      # floating create bar
  components/Gallery.tsx       # history gallery
  components/DetailView.tsx    # multi-asset detail
  components/SettingsView.tsx  # provider accounts + chat/image/video bindings
server/
  index.ts                     # REST API, SQLite, jobs, downloads, storage, settings
  grok.ts                      # xAI client, health probe, upstream errors
  adapters.ts                  # provider-family adapters (xAI/Grok, agnes-ai)
  errors.ts                    # structured application errors
  posters.ts                   # ffmpeg video posters for gallery covers
tests/
  errors.test.ts
  adapters.test.ts
  server.integration.test.ts
  agnes.integration.test.ts
  slim-payload.integration.test.ts  # slim read path + tight-heap liveness
scripts/
  extract-inline-media.mjs     # move inline base64 to media/refs/<sha256>.<ext> (dry-run by default)
media/                         # local files (+ media/previews/ posters, media/refs/ reference frames)
docs/
progress.md
.agents/rules.md
```

## Key Conventions

1. Keep image and video selectable in composer (`type`).
2. One generation can have multiple `media_assets` (n images, or later multi-video).
3. Never put `XAI_API_KEY` in frontend/`VITE_` vars; provider keys stay server-side and are masked in API responses.
4. Always configure `XAI_API_BASE_URL` from env or selectable providers (do not assume `https://api.x.ai`).
5. Record every generation/edit attempt and download completed media locally.
6. Image/video models come from server capability bindings (any model id allowed); composer must not hardcode them.
7. Persist `meta.upstream_request` (`base_url`, `model`, provider) on each generate attempt for billing forensics.
8. Update docs when API/schema changes.
9. Desktop Web only. Design, implementation and UI acceptance target desktop browsers. Do not spend work on mobile adaptation or mobile viewport QA unless the user explicitly changes this project requirement.

## Documentation Map

- `docs/architecture.md`
- `docs/api.md`
- `docs/data-model.md`
- `docs/conventions.md`
- `docs/testing.md`
- `docs/character-profiles.md`
- `docs/shot-decomposition-triage.md`
- `progress.md`

## Commands

```bash
npm run dev          # frontend
npm run dev:server   # backend
npm test
npm run build
npm run lint
```
