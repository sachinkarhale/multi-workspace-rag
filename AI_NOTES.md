# AI Notes

> This file is a **template**. The assignment specifically wants your own
> honest account of how you worked with AI — fill in the bracketed sections
> with what actually happened for you as you build/run/deploy this. Don't
> submit this file with the placeholders still in it.

## Tools & split of work

I used [Claude / ChatGPT / Copilot / etc.], model [name], via [chat / IDE
integration / CLI]. Roughly: AI generated the initial scaffold (schema,
routes, retrieval/tool-calling loop, frontend); I [reviewed line-by-line /
rewrote X / tested each endpoint manually] before treating anything as done.

## Key decisions I made myself

1. **Chunking strategy** — [e.g. "kept the AI's paragraph-aware chunker but
   lowered CHUNK_SIZE to N after seeing citations point to overly broad
   chunks"].
2. **Scoping retrieval to a workspace** — [e.g. "confirmed the workspace
   filter happens in the SQL WHERE clause before ranking, not after, by
   reading retrieval.js and testing with the isolation case in the README"].
3. **Service choice** — [e.g. "chose SQLite over standing up a Postgres
   instance for the free-tier deploy, since the assignment only requires one
   shared store, not a particular engine"].

## The hardest bug or wrong turn

[Be specific: what did the AI get wrong, how did you notice, how did you fix
it? Example shape: "The first version of the tool-calling loop sent
functionResponse with role: 'function', which the current Gemini REST API
rejects — it expects role: 'user'. I noticed because every tool call returned
a 400 with an unhelpful message, only found the fix after checking Google's
own REST example."]

## What I'd improve with more time

- Hybrid (keyword + vector) search or a re-ranking pass.
- Streaming responses token-by-token.
- Swap SQLite for Postgres+pgvector for real concurrent-write safety.
- Add per-request latency/token observability and a retrieval-debug view in
  the UI (right now it's only in the API response's `debug` field).
- Opt-in cross-workspace document sharing.

## Optional: illuminating prompt/transcript excerpt

[Paste one short excerpt here if useful — not full logs.]
