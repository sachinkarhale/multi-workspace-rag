// src/embeddings.js
// Uses Node's built-in global fetch (Node 18+) — no extra dependency needed.

function getApiKey() {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !key.trim()) {
    throw new Error(
      "GEMINI_API_KEY is not set. Check that your .env file exists in the project " +
        "root, is named exactly '.env', and contains a line like GEMINI_API_KEY=AIza... " +
        "with no quotes. Restart the server after editing it."
    );
  }
  return key.trim();
}
const EMBED_MODEL = process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001";

/**
 * Embed a single piece of text using Gemini's embedding endpoint.
 * Returns a plain array of floats.
 */
async function embedText(text) {
  const API_KEY = getApiKey();

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent?key=${API_KEY}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: { parts: [{ text }] },
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Embedding API error ${res.status}: ${body}`);
  }

  const data = await res.json();
  const values = data?.embedding?.values;
  if (!Array.isArray(values)) {
    throw new Error("Embedding API returned no vector");
  }
  return values;
}

/**
 * Embed many texts sequentially. Kept simple and sequential (not parallel)
 * to stay comfortably inside free-tier rate limits during ingestion.
 */
async function embedBatch(texts) {
  const out = [];
  for (const t of texts) {
    out.push(await embedText(t));
  }
  return out;
}

function cosineSimilarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

module.exports = { embedText, embedBatch, cosineSimilarity };
