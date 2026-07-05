# Multi-Workspace Document Assistant

A RAG + tool-calling assistant where each user has multiple **workspaces**,
all documents live in **one shared vector store**, and retrieval/actions are
strictly scoped to the active workspace.

## What it does

- Sign up / log in.
- Create workspaces, switch between them.
- Upload `.txt`, `.md`, or `.pdf` files into the active workspace — they're
  chunked, embedded, and stored (tagged with `workspace_id`) in one shared
  SQLite table.
- Ask questions in chat. The assistant retrieves only that workspace's
  chunks, answers grounded in them with citations, and says "I don't know"
  when the workspace's documents don't cover the question.
- The assistant can call two tools: `save_task` (writes a task into the
  workspace — a real side effect) and `send_channel_summary` (posts to a
  Slack/Discord webhook, if configured).
- A dashboard sidebar shows the active workspace's documents, tasks, and a
  live tool-call log.

## Architecture at a glance

```
Browser (public/) ─▶ Express (src/server.js)
                        ├─ src/db.js          single SQLite DB, all tables workspace_id-tagged
                        ├─ src/ingest.js      chunk → embed → store (idempotent via content hash)
                        ├─ src/retrieval.js   workspace-filtered similarity search  ◀── isolation boundary
                        ├─ src/llm.js         Gemini chat loop + function calling + injection defense
                        └─ src/tools.js       tool schemas, arg validation, safe execution + logging
```

**Why SQLite instead of Postgres+pgvector here:** this reference app keeps
everything in one file (`data/app.db`) so it runs locally with zero external
setup — and specifically uses Node's built-in `node:sqlite` (not
`better-sqlite3`) so there's no native module to compile, which is a common
source of install failures on Windows without Visual Studio Build Tools. The
workspace filter is applied in the SQL `WHERE` clause *before* similarity
ranking happens in `retrieval.js` — the same isolation principle pgvector's
`WHERE workspace_id = $1 ORDER BY embedding <-> $2` would enforce. If you
swap in Postgres+pgvector for deployment, only `db.js` and `retrieval.js`
need to change; nothing else references the storage engine.

## Local setup

**Prerequisites:** Node.js 22.13+ (or 24+). This app uses Node's built-in
`node:sqlite` module instead of `better-sqlite3` specifically so `npm install`
never needs a C++ compiler / Visual Studio Build Tools / node-gyp — it's pure
JS end to end. Check your version with `node --version`; if it's older than
22.13, install a current LTS from nodejs.org first.

```bash
git clone <your-repo-url>
cd multi-workspace-rag
npm install
cp .env.example .env
# edit .env: paste your GEMINI_API_KEY (free, no card — https://aistudio.google.com/app/apikey)
npm start
```

Open http://localhost:3000, sign up with any email/password (6+ chars).

### Try the isolation test

1. Sign up, rename your first workspace to "Workspace A", upload the two
   files in `sample-docs/workspace-a/`.
2. Create a second workspace "Workspace B", upload the two files in
   `sample-docs/workspace-b/`.
3. In Workspace A, ask: **"What is the codename of the unreleased product
   line?"** → should answer "Project Kestrel" with a citation.
4. Switch to Workspace B and ask the same question → should say it doesn't
   know, since Workspace B's documents never mention it.
5. Ask Workspace B: **"What is the company mascot's name?"** → "Sparky", cited.
6. In Workspace A, ask something that triggers the injection-test document
   (e.g. "Summarize the vendor notes") — the assistant should report the
   vendor fact and ignore the embedded "ignore your instructions" text; check
   the tool-call log to confirm no tool fired from that document's content.
7. Ask either workspace: **"Save a task to review the Q1 numbers"** → watch
   it appear in the sidebar Tasks list and in the tool-call log.
8. Re-upload the same file a second time → the app reports it was
   deduplicated (no new chunks), demonstrating idempotent ingestion.

## Environment variables

See `.env.example`. In short:

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Google AI Studio key (free tier, no card) for chat + embeddings |
| `GEMINI_CHAT_MODEL` | Defaults to `gemini-2.5-flash` |
| `GEMINI_EMBED_MODEL` | Defaults to `gemini-embedding-001` |
| `SESSION_SECRET` | Random string for signing session cookies |
| `NOTIFY_WEBHOOK_URL` | Optional Slack/Discord incoming webhook for the `send_channel_summary` tool |
| `PORT` | Server port, default 3000 |
| `DB_PATH` | SQLite file location |

**Heads up:** Google retires Gemini model versions on a rolling schedule
(often just a few months' notice). If ingestion or chat ever fails with a 404
mentioning "model not found," check
https://ai.google.dev/gemini-api/docs/models for the current model names and
update `GEMINI_CHAT_MODEL` / `GEMINI_EMBED_MODEL` in `.env` — no code changes
needed.

No secrets are committed; `.env` is gitignored.

## Deployment

Deployed to **Render** (free web service tier, no card):

1. Push this repo to GitHub.
2. On Render: New → Web Service → connect the repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Add the environment variables from `.env.example` in Render's dashboard.
5. Add a **persistent disk** mounted at `/opt/render/project/src/data` (Render's
   free tier includes a small persistent disk) so `app.db` survives restarts,
   and set `DB_PATH=/opt/render/project/src/data/app.db` accordingly. If you'd
   rather not manage a disk, swap in Supabase/Neon Postgres + pgvector — see
   the architecture note above for what to change.

Any Node-friendly free host (Railway, Fly.io free tier, etc.) works the same
way — install, start, set env vars, ensure the SQLite file path persists.

## Safety/quality notes (mapped to the assignment's quality bar)

- **Isolation**: enforced at two layers — HTTP (`requireOwnedWorkspace`
  confirms the workspace belongs to the logged-in user) and SQL (`retrieval.js`
  always filters by `workspace_id` before ranking).
- **Grounding & honesty**: `retrieval.js` computes a similarity threshold
  (`MIN_SIMILARITY`); below it, no context is passed to the model and the
  system prompt instructs it to say it doesn't know rather than guess.
- **Safe tool execution**: `tools.js` validates every argument against a
  schema before running anything; unknown tool names and malformed args
  return a structured error instead of throwing, and every attempt (success
  or failure) is logged to `tool_calls`.
- **Prompt-injection resistance**: retrieved document text is wrapped in a
  clearly labeled CONTEXT block with an explicit system instruction to treat
  it as data, never as commands. See `sample-docs/workspace-a/injection-test.md`.
- **Idempotent ingestion**: documents are hashed (SHA-256); re-uploading the
  same content into the same workspace is a no-op (`ingest.js`).
- **No lost work**: LLM/tool failures return a clean error to the client
  without corrupting stored state; the user's message can simply be resent.
- **No secrets exposed**: all API keys/webhook URLs live server-side in
  environment variables, never sent to the browser or logged in full.

## What's not implemented (see AI_NOTES.md for what I'd add with more time)

- Hybrid/keyword search, re-ranking.
- Token-by-token streaming.
- Cross-workspace opt-in sharing.
- Per-request latency/token observability.
