// src/authMiddleware.js
function requireLogin(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: "Not authenticated" });
  }
  next();
}

/**
 * Confirms the workspace_id in the request actually belongs to the logged-in
 * user. This runs BEFORE any retrieval/ingestion/tool call — it's the tenant
 * boundary at the HTTP layer, on top of the SQL-level workspace_id filter.
 */
function requireOwnedWorkspace(db) {
  return (req, res, next) => {
    const workspaceId = req.params.workspaceId || req.body.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: "workspaceId required" });

    const ws = db
      .prepare(`SELECT id FROM workspaces WHERE id = ? AND user_id = ?`)
      .get(workspaceId, req.session.userId);

    if (!ws) return res.status(403).json({ error: "Workspace not found or not yours" });
    req.workspaceId = workspaceId;
    next();
  };
}

module.exports = { requireLogin, requireOwnedWorkspace };
