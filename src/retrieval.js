// src/retrieval.js
//
// THIS FILE IS THE ISOLATION BOUNDARY.
//
// Every retrieval call must pass workspaceId, and the SQL WHERE clause is
// what scopes candidates BEFORE any similarity ranking happens — not a
// filter applied afterward to a global top-k. That ordering is what the
// assignment means by "the workspace filter has to be part of the vector
// search itself."
//
// (In a Postgres + pgvector version, the equivalent is:
//   SELECT ... FROM chunks WHERE workspace_id = $1 ORDER BY embedding <-> $2 LIMIT $3;
// SQLite has no native vector index here, so we pull the workspace-filtered
// rows and rank them in JS — but the workspace filter still happens in the
// SQL query, not after.)

const db = require("./db");
const { embedText, cosineSimilarity } = require("./embeddings");

const TOP_K = 5;
const MIN_SIMILARITY = 0.55; // below this, we treat the corpus as not containing the answer

async function retrieveRelevantChunks(workspaceId, question, topK = TOP_K) {
  const queryVector = await embedText(question);

  // Workspace filter is baked into the query itself.
  const rows = db
    .prepare(
      `SELECT c.id, c.content, c.embedding, c.chunk_index, d.filename, d.id as document_id
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE c.workspace_id = ?`
    )
    .all(workspaceId);

  const scored = rows.map((row) => ({
    chunkId: row.id,
    documentId: row.document_id,
    filename: row.filename,
    chunkIndex: row.chunk_index,
    content: row.content,
    score: cosineSimilarity(queryVector, JSON.parse(row.embedding)),
  }));

  scored.sort((a, b) => b.score - a.score);

  const top = scored.slice(0, topK);
  const hasGroundedAnswer = top.length > 0 && top[0].score >= MIN_SIMILARITY;

  return { chunks: top, hasGroundedAnswer };
}

module.exports = { retrieveRelevantChunks, MIN_SIMILARITY };
