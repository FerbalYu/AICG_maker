# Agent Rules

Rules added over time. Keep each rule short and enforceable.

1. Always separate image vs video generation by `type`.
2. Never skip recording a generation attempt.
3. Never hardcode Grok API keys or commit `.env`.
4. Keep Grok endpoint details isolated in `server/grok.ts`.
5. Keep structured error handling in `server/errors.ts`; never expose raw upstream HTML.
6. Update docs when changing API/schema contracts.
7. Update `progress.md` after meaningful implementation slices.
8. Do not treat route reachability as frontend QA; verify the real rendered task flow.
