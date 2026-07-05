// src/tools.js
//
// Tools the model can call. The model only ever PROPOSES a call (name + args
// as JSON). This file VALIDATES those args against a schema and only then
// executes anything. Unknown tool names, missing/malformed args, and thrown
// errors are all caught and turned into a structured error result that gets
// fed back to the model — nothing here ever crashes the request, and nothing
// runs against a workspace it wasn't scoped to.

const { v4: uuid } = require("uuid");
// Uses Node's built-in global fetch (Node 18+) — no extra dependency needed.
const db = require("./db");

// --- Gemini function-declaration schemas (OpenAPI-style, minimal subset) ---
const TOOL_DECLARATIONS = [
  {
    name: "save_task",
    description:
      "Save a follow-up task or action item into the current workspace's task list. Use this when the user asks you to remember, track, or create a task/to-do based on the conversation or documents.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short task title" },
        description: { type: "string", description: "Optional extra detail" },
      },
      required: ["title"],
    },
  },
  {
    name: "send_channel_summary",
    description:
      "Send a short summary to the workspace's configured Slack/Discord channel webhook. Use this when the user explicitly asks to notify or post a summary to the team channel.",
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "The summary text to post" },
      },
      required: ["summary"],
    },
  },
];

// --- Manual arg validation (kept dependency-free; swap for zod/ajv if you like) ---
function validateArgs(toolName, args) {
  if (toolName === "save_task") {
    if (!args || typeof args.title !== "string" || !args.title.trim()) {
      return { ok: false, error: "save_task requires a non-empty string 'title'" };
    }
    return { ok: true };
  }
  if (toolName === "send_channel_summary") {
    if (!args || typeof args.summary !== "string" || !args.summary.trim()) {
      return { ok: false, error: "send_channel_summary requires a non-empty string 'summary'" };
    }
    return { ok: true };
  }
  return { ok: false, error: `Unknown tool: ${toolName}` };
}

async function executeTool(toolName, args, workspaceId) {
  if (toolName === "save_task") {
    const id = uuid();
    db.prepare(
      `INSERT INTO tasks (id, workspace_id, title, description) VALUES (?, ?, ?, ?)`
    ).run(id, workspaceId, args.title.trim(), args.description || null);
    return { taskId: id, title: args.title.trim(), saved: true };
  }

  if (toolName === "send_channel_summary") {
    const webhook = process.env.NOTIFY_WEBHOOK_URL;
    if (!webhook) {
      // No webhook configured — don't crash, just report that it was a no-op.
      return { posted: false, reason: "NOTIFY_WEBHOOK_URL not configured" };
    }
    const res = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Slack + Discord both accept {"text": "..."} / {"content": "..."} respectively;
      // sending both keys keeps this compatible with either webhook type.
      body: JSON.stringify({ text: args.summary, content: args.summary }),
    });
    return { posted: res.ok, statusCode: res.status };
  }

  throw new Error(`Unknown tool: ${toolName}`);
}

/**
 * Validate + execute a tool call requested by the model, logging the
 * attempt (success or failure) to tool_calls for the dashboard.
 */
async function runToolCall({ workspaceId, toolName, args }) {
  const logId = uuid();
  const validation = validateArgs(toolName, args);

  if (!validation.ok) {
    db.prepare(
      `INSERT INTO tool_calls (id, workspace_id, tool_name, arguments, status, error)
       VALUES (?, ?, ?, ?, 'error', ?)`
    ).run(logId, workspaceId, toolName, JSON.stringify(args || {}), validation.error);
    return { ok: false, error: validation.error };
  }

  try {
    const result = await executeTool(toolName, args, workspaceId);
    db.prepare(
      `INSERT INTO tool_calls (id, workspace_id, tool_name, arguments, status, result)
       VALUES (?, ?, ?, ?, 'ok', ?)`
    ).run(logId, workspaceId, toolName, JSON.stringify(args), JSON.stringify(result));
    return { ok: true, result };
  } catch (err) {
    db.prepare(
      `INSERT INTO tool_calls (id, workspace_id, tool_name, arguments, status, error)
       VALUES (?, ?, ?, ?, 'error', ?)`
    ).run(logId, workspaceId, toolName, JSON.stringify(args), String(err.message || err));
    return { ok: false, error: String(err.message || err) };
  }
}

module.exports = { TOOL_DECLARATIONS, runToolCall };
