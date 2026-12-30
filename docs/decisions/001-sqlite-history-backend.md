# 001: SQLite history backend

## Status

Accepted

## Context

Every generation must be recorded. Browser-only storage is fragile for multi-session history.

## Decision

Use Express + SQLite for generation history persistence.

## Consequences

- Simple local setup with no external DB service
- Backend process must be running for history
- Schema migrations are currently ad hoc in `server/index.ts`
