# AGENTS.md — mind

Shared memory service for coding agents (projects live under the `MIND_ROOT` directories). See `README.md` for the model and CLI.

- **Runtime:** Node ≥ 24 from the system package (`pacman -S nodejs npm`), with no mise and no build step. Node runs the `.ts` sources directly through type stripping, and the database is the built-in `node:sqlite`. `bin/mind` is the entry point.
- **Type stripping:** only erasable TypeScript is allowed: no enums, namespaces or constructor parameter properties. Relative imports need the `.ts` extension, and type-only imports need `import type`. `tsc` enforces all of this (`erasableSyntaxOnly`, `verbatimModuleSyntax`).
- **Layout:**
  - `src/core/` contains all the logic: db, schema, project resolution, `store.ts` (SQL), `rank.ts` (fusion and boosts), `embed.ts` (embedder client), `links.ts` (references between memories, also run in the browser), and `mind.ts` (`Mind`, the store plus its best-effort semantic index).
  - `src/mcp.ts` (tools, stdio), `src/serve.ts` (HTTP) and `src/cli.ts` are thin wrappers over it, sharing formatting from `src/format.ts` and `src/table.ts`.
  - `src/web.ts` serves the page for people at `/` and its `/api`; `src/http.ts` is what it shares with `serve.ts`. `src/web/` runs in the browser, with its own `tsconfig.json`: add new files to `FILES` in `src/web.ts`. Keep `layout.ts` and `text.ts` free of the DOM, so the tests can import them.
  - `Dockerfile` and `compose.yaml` hold the self-contained stack: `mind serve` plus a TEI embedder.
- **Writes:** every write goes through `MemoryStore.write()` (`immediate()` in `db.ts`, which runs `BEGIN IMMEDIATE`). Several agent processes share the DB, so a deferred read-then-write transaction fails with `SQLITE_BUSY_SNAPSHOT`. The concurrency test covers this.
- **Schema:** append migrations to `src/core/schema.ts` and never edit shipped ones. Keep the FTS triggers in sync with any new searchable column.
- **Embeddings are optional:** go through `Mind` for anything that should embed (`recall`, `remember`, `update`). Every path must still work, keyword-only, when `MIND_EMBED_URL` is unset or the embedder is down. Never hold the write lock across an embedder call.
- **The page:** memories are untrusted text. Build elements with `el()` (`src/web/dom.ts`), never from HTML strings; the content security policy blocks those, inline styles and inline scripts. Every `/api` route goes through the origin and token checks in `src/web.ts`, and writes send the `updated_at` they saw. Recall from the page with `peek`, so looking doesn't count as use.
- **Checks:** run `npm test` and `npm run typecheck` before committing. Tests use the fake embedder in `test/helpers.ts` and must not need a running model.
- **Live DB:** the real database is `data/mind.db`. Tests and experiments use `MIND_DB=<temp path>` and must never touch it.
