// src/server.js
const path = require("path");
const { loadEnv } = require("./loadEnv");
const envResult = loadEnv();

if (!envResult.ok) {
  console.error(
    `\n⚠️  ${envResult.reason}\n` +
      `   Run "cp .env.example .env" inside the project folder (the same folder as\n` +
      `   package.json), then add your GEMINI_API_KEY, then restart "npm start".\n`
  );
}

if (!process.env.GEMINI_API_KEY || !process.env.GEMINI_API_KEY.trim()) {
  console.error(
    "\n⚠️  GEMINI_API_KEY is missing or empty.\n" +
      `   Keys found in .env (${envResult.path || "no file"}): [${envResult.keys.join(", ") || "none"}]\n` +
      "   Check:\n" +
      '   1. The file is named exactly ".env" (not ".env.txt").\n' +
      "   2. It sits in the SAME folder as package.json — the same folder you run\n" +
      '      "npm start" from.\n' +
      "   3. The line looks like: GEMINI_API_KEY=AIzaSy...   (no quotes needed, no spaces\n" +
      "      around the =).\n" +
      "   If the list above shows keys you don't recognize, or is missing keys you know\n" +
      "   are in the file, the file's text encoding may be the problem — recreate it\n" +
      '   with: cp .env.example .env   then edit it with a plain code editor (not\n' +
      "   PowerShell's `>` redirection, which can write UTF-16 and silently break\n" +
      "   plain parsers).\n"
  );
} else {
  const key = process.env.GEMINI_API_KEY.trim();
  console.log(`✓ GEMINI_API_KEY loaded (starts with "${key.slice(0, 6)}...", length ${key.length})`);
}
const crypto = require("crypto");
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const { v4: uuid } = require("uuid");
const pdfParse = require("pdf-parse");

const db = require("./db");
const { ingestDocument } = require("./ingest");
const { retrieveRelevantChunks } = require("./retrieval");
const { runChatTurn } = require("./llm");
const { requireLogin, requireOwnedWorkspace } = require("./authMiddleware");

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));
app.use(
  session({
    secret: process.env.SESSION_SECRET || "dev-secret-change-me",
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", maxAge: 1000 * 60 * 60 * 24 * 7 },
  })
);

// ---------- Auth ----------

app.post("/api/auth/signup", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password || password.length < 6) {
    return res.status(400).json({ error: "Email and a password (6+ chars) are required" });
  }
  const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email);
  if (existing) return res.status(409).json({ error: "Email already registered" });

  const id = uuid();
  const hash = await bcrypt.hash(password, 10);
  db.prepare(`INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)`).run(id, email, hash);

  // Every new user gets one starter workspace so the app is usable immediately.
  const wsId = uuid();
  db.prepare(`INSERT INTO workspaces (id, user_id, name) VALUES (?, ?, ?)`).run(wsId, id, "My Workspace");

  req.session.userId = id;
  res.json({ id, email });
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  const user = db.prepare(`SELECT * FROM users WHERE email = ?`).get(email);
  if (!user) return res.status(401).json({ error: "Invalid credentials" });

  const match = await bcrypt.compare(password, user.password_hash);
  if (!match) return res.status(401).json({ error: "Invalid credentials" });

  req.session.userId = user.id;
  res.json({ id: user.id, email: user.email });
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/auth/me", (req, res) => {
  if (!req.session.userId) return res.json({ user: null });
  const user = db.prepare(`SELECT id, email FROM users WHERE id = ?`).get(req.session.userId);
  res.json({ user: user || null });
});

// ---------- Workspaces ----------

app.get("/api/workspaces", requireLogin, (req, res) => {
  const rows = db
    .prepare(`SELECT id, name, created_at FROM workspaces WHERE user_id = ? ORDER BY created_at`)
    .all(req.session.userId);
  res.json(rows);
});

app.post("/api/workspaces", requireLogin, (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: "Workspace name required" });
  const id = uuid();
  db.prepare(`INSERT INTO workspaces (id, user_id, name) VALUES (?, ?, ?)`).run(id, req.session.userId, name.trim());
  res.json({ id, name: name.trim() });
});

// ---------- Documents ----------

app.get(
  "/api/workspaces/:workspaceId/documents",
  requireLogin,
  requireOwnedWorkspace(db),
  (req, res) => {
    const docs = db
      .prepare(
        `SELECT d.id, d.filename, d.char_count, d.created_at, COUNT(c.id) as chunk_count
         FROM documents d LEFT JOIN chunks c ON c.document_id = d.id
         WHERE d.workspace_id = ? GROUP BY d.id ORDER BY d.created_at DESC`
      )
      .all(req.workspaceId);
    res.json(docs);
  }
);

app.post(
  "/api/workspaces/:workspaceId/documents",
  requireLogin,
  requireOwnedWorkspace(db),
  upload.single("file"),
  async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });

    try {
      let text;
      if (req.file.mimetype === "application/pdf" || req.file.originalname.toLowerCase().endsWith(".pdf")) {
        const parsed = await pdfParse(req.file.buffer);
        text = parsed.text;
      } else {
        text = req.file.buffer.toString("utf8");
      }

      if (!text || !text.trim()) {
        return res.status(400).json({ error: "No extractable text in this file" });
      }

      const result = await ingestDocument({
        workspaceId: req.workspaceId,
        filename: req.file.originalname,
        text,
      });
      res.json(result);
    } catch (err) {
      console.error("Ingestion error:", err);
      res.status(500).json({ error: "Failed to ingest document" });
    }
  }
);

// ---------- Chat ----------

app.get(
  "/api/workspaces/:workspaceId/messages",
  requireLogin,
  requireOwnedWorkspace(db),
  (req, res) => {
    const rows = db
      .prepare(`SELECT role, content, citations, created_at FROM messages WHERE workspace_id = ? ORDER BY created_at`)
      .all(req.workspaceId);
    res.json(rows.map((r) => ({ ...r, citations: r.citations ? JSON.parse(r.citations) : [] })));
  }
);

app.post(
  "/api/workspaces/:workspaceId/chat",
  requireLogin,
  requireOwnedWorkspace(db),
  async (req, res) => {
    const { message } = req.body;
    if (!message || !message.trim()) return res.status(400).json({ error: "message required" });

    const workspaceId = req.workspaceId;

    try {
      // 1. Retrieve, scoped strictly to this workspace.
      const { chunks, hasGroundedAnswer } = await retrieveRelevantChunks(workspaceId, message);

      // 2. Pull recent conversation history for this workspace (also scoped).
      const priorRows = db
        .prepare(
          `SELECT role, content FROM messages WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 10`
        )
        .all(workspaceId)
        .reverse();

      const history = priorRows.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));
      history.push({ role: "user", parts: [{ text: message }] });

      // 3. Run the grounded, tool-enabled chat turn.
      const { text, toolLog } = await runChatTurn({
        workspaceId,
        history,
        retrievedChunks: hasGroundedAnswer ? chunks : chunks.slice(0, 0), // withhold weak matches, let the model say "I don't know"
      });

      const citations = hasGroundedAnswer
        ? chunks.map((c) => ({ filename: c.filename, chunkIndex: c.chunkIndex, score: Number(c.score.toFixed(3)) }))
        : [];

      // 4. Persist both turns.
      db.prepare(`INSERT INTO messages (id, workspace_id, role, content) VALUES (?, ?, 'user', ?)`).run(
        uuid(),
        workspaceId,
        message
      );
      db.prepare(
        `INSERT INTO messages (id, workspace_id, role, content, citations) VALUES (?, ?, 'assistant', ?, ?)`
      ).run(uuid(), workspaceId, text, JSON.stringify(citations));

      res.json({ answer: text, citations, toolLog, debug: { retrievedChunks: chunks } });
    } catch (err) {
      console.error("Chat error:", err);
      // The user's message and any prior state are preserved (nothing was
      // half-written above), so a failed LLM call is safe to retry.
      res.status(502).json({ error: "The assistant is temporarily unavailable. Please try again." });
    }
  }
);

// ---------- Dashboard: tool-call log ----------

app.get(
  "/api/workspaces/:workspaceId/tool-calls",
  requireLogin,
  requireOwnedWorkspace(db),
  (req, res) => {
    const rows = db
      .prepare(
        `SELECT tool_name, arguments, status, result, error, created_at
         FROM tool_calls WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`
      )
      .all(req.workspaceId);
    res.json(rows);
  }
);

app.get(
  "/api/workspaces/:workspaceId/tasks",
  requireLogin,
  requireOwnedWorkspace(db),
  (req, res) => {
    const rows = db
      .prepare(`SELECT id, title, description, done, created_at FROM tasks WHERE workspace_id = ? ORDER BY created_at DESC`)
      .all(req.workspaceId);
    res.json(rows);
  }
);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Multi-workspace RAG assistant listening on http://localhost:${PORT}`);
});
