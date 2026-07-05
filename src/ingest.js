// src/ingest.js
const crypto = require("crypto");
const { v4: uuid } = require("uuid");
const db = require("./db");
const { embedBatch } = require("./embeddings");

const CHUNK_SIZE = 1000;   // characters
const CHUNK_OVERLAP = 150; // characters

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Simple, dependency-free chunker: split on paragraph breaks first, then
 * pack paragraphs into ~CHUNK_SIZE windows with overlap so a fact that sits
 * on a chunk boundary isn't lost.
 */
function chunkText(text) {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks = [];
  let current = "";

  for (const para of paragraphs) {
    if ((current + "\n\n" + para).length > CHUNK_SIZE && current.length > 0) {
      chunks.push(current);
      // start next chunk with a tail overlap of the previous one
      current = current.slice(-CHUNK_OVERLAP) + "\n\n" + para;
    } else {
      current = current ? current + "\n\n" + para : para;
    }
  }
  if (current.trim()) chunks.push(current);

  // Guard against a single giant paragraph with no breaks at all.
  return chunks.flatMap((c) => {
    if (c.length <= CHUNK_SIZE * 1.5) return [c];
    const parts = [];
    for (let i = 0; i < c.length; i += CHUNK_SIZE - CHUNK_OVERLAP) {
      parts.push(c.slice(i, i + CHUNK_SIZE));
    }
    return parts;
  });
}

/**
 * Ingest one document's raw text into a workspace.
 * Idempotent: if a document with the same content hash already exists in
 * this workspace, we skip re-chunking/re-embedding and return the existing one.
 */
async function ingestDocument({ workspaceId, filename, text }) {
  const contentHash = sha256(text);

  const existing = db
    .prepare(`SELECT id FROM documents WHERE workspace_id = ? AND content_hash = ?`)
    .get(workspaceId, contentHash);

  if (existing) {
    return { documentId: existing.id, deduped: true, chunkCount: 0 };
  }

  const documentId = uuid();
  const pieces = chunkText(text);
  if (pieces.length === 0) {
    throw new Error("Document produced no extractable text");
  }

  const vectors = await embedBatch(pieces);

  const insertDoc = db.prepare(`
    INSERT INTO documents (id, workspace_id, filename, content_hash, char_count)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertChunk = db.prepare(`
    INSERT INTO chunks (id, workspace_id, document_id, chunk_index, content, embedding)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    insertDoc.run(documentId, workspaceId, filename, contentHash, text.length);
    pieces.forEach((content, i) => {
      insertChunk.run(uuid(), workspaceId, documentId, i, content, JSON.stringify(vectors[i]));
    });
  });
  tx();

  return { documentId, deduped: false, chunkCount: pieces.length };
}

module.exports = { ingestDocument, chunkText, sha256 };
