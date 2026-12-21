# AGENTS.md — Tomato Backend Engineering Standards

## Architecture & Module Boundaries
- Organise by feature under `src/modules/<feature>/` with `routes.ts`, `service.ts`, `repository.ts`, `schemas.ts`, and `domain/` (pure functions).
- **Routes** validate input/output with Zod schemas and call services. No business logic in routes.
- **Services** own business workflows and database transactions.
- **Repositories** own SQL queries and persistence.
- **Domain** holds pure functions (state machine, ETA, scoring) with zero I/O.
- Modules communicate only through service interfaces, never by importing another module's repository directly.
- Never use an in-memory variable as the source of truth; Postgres owns state and Redis holds fast, rebuildable state.

## TypeScript & Code Quality
- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, no `any`).
- No unhandled promises (`@typescript-eslint/no-floating-promises`).
- No secrets committed to Git. Use `src/config/env.ts` (Zod-validated, fail-fast on startup).
- One consistent error format across all endpoints:
  `{ "error": { "code": string, "message": string, "details"?: unknown, "request_id": string } }`

## Concurrency & Data Integrity
- Every state change and its `order_events` row are written in the same Postgres transaction.
- Never perform network calls, Redis calls, or LLM calls while holding a Postgres transaction.
- Lock `orders` before `riders` (one of each per transaction) to prevent deadlocks.
- Use `clock_timestamp()` in SQL for expiry checks so lock wait time does not freeze the clock.
- Never weaken a database constraint or a test to make a run pass.

## Workflow & Testing
- Write the failing test first for dispatch, payments, and the state machine.
- Build one phase at a time in the stated order.
- After each phase: run lint, type check, and tests, show the results, and commit with a clear message. Do not start the next phase while red.
- If the problem statement and the implementation plan disagree, the problem statement wins. Record any contract assumptions in `docs/decisions/`.
