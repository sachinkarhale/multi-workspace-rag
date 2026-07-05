// public/app.js — vanilla JS, no build step needed.

let currentWorkspaceId = null;
let isSignup = false;

const $ = (sel) => document.querySelector(sel);

// ---------- Auth ----------

$("#auth-toggle").addEventListener("click", (e) => {
  e.preventDefault();
  isSignup = !isSignup;
  $("#auth-submit").textContent = isSignup ? "Sign up" : "Log in";
  $("#auth-toggle-text").textContent = isSignup ? "Have an account?" : "No account?";
  $("#auth-toggle").textContent = isSignup ? "Log in" : "Sign up";
});

$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#auth-email").value.trim();
  const password = $("#auth-password").value;
  const endpoint = isSignup ? "/api/auth/signup" : "/api/auth/login";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json();
  if (!res.ok) {
    $("#auth-error").textContent = data.error || "Something went wrong";
    return;
  }
  showApp();
});

$("#logout-btn").addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  location.reload();
});

async function checkSession() {
  const res = await fetch("/api/auth/me");
  const data = await res.json();
  if (data.user) showApp();
}

function showApp() {
  $("#auth-screen").classList.add("hidden");
  $("#app").classList.remove("hidden");
  loadWorkspaces();
}

// ---------- Workspaces ----------

async function loadWorkspaces() {
  const res = await fetch("/api/workspaces");
  const workspaces = await res.json();

  if (!res.ok) {
    console.error("Failed to load workspaces:", workspaces);
    if (res.status === 401) {
      // Session isn't valid — bounce back to the login screen instead of
      // silently doing nothing.
      $("#app").classList.add("hidden");
      $("#auth-screen").classList.remove("hidden");
      $("#auth-error").textContent = "Session expired — please log in again.";
    } else {
      alert("Failed to load workspaces: " + (workspaces.error || res.status));
    }
    return;
  }

  const select = $("#workspace-select");
  select.innerHTML = "";
  workspaces.forEach((ws) => {
    const opt = document.createElement("option");
    opt.value = ws.id;
    opt.textContent = ws.name;
    select.appendChild(opt);
  });
  if (workspaces.length) {
    currentWorkspaceId = workspaces[0].id;
    select.value = currentWorkspaceId;
    refreshWorkspaceView();
  } else {
    console.warn("No workspaces found for this user — this shouldn't happen after signup.");
  }
}

$("#workspace-select").addEventListener("change", (e) => {
  currentWorkspaceId = e.target.value;
  refreshWorkspaceView();
});

$("#new-workspace-btn").addEventListener("click", async () => {
  const name = prompt("Workspace name:");
  if (!name) return;
  const res = await fetch("/api/workspaces", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const data = await res.json();
  if (!res.ok) {
    console.error("Failed to create workspace:", data);
    alert(data.error || "Failed to create workspace");
    return;
  }
  loadWorkspaces();
});

function refreshWorkspaceView() {
  loadDocuments();
  loadMessages();
  loadTasks();
  loadToolCalls();
}

// ---------- Documents ----------

async function loadDocuments() {
  const res = await fetch(`/api/workspaces/${currentWorkspaceId}/documents`);
  const docs = await res.json();
  if (!res.ok) {
    console.error("Failed to load documents:", docs);
    $("#document-list").innerHTML = `<div class="doc-item muted">Error loading documents</div>`;
    return;
  }
  const list = $("#document-list");
  list.innerHTML = docs.length
    ? docs.map((d) => `<div class="doc-item">📄 ${d.filename} — ${d.chunk_count} chunks</div>`).join("")
    : `<div class="doc-item muted">No documents yet</div>`;
}

$("#upload-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = $("#file-input").files[0];
  if (!file) return;
  const formData = new FormData();
  formData.append("file", file);
  $("#upload-status").textContent = "Uploading & embedding…";
  const res = await fetch(`/api/workspaces/${currentWorkspaceId}/documents`, {
    method: "POST",
    body: formData,
  });
  const data = await res.json();
  if (!res.ok) {
    $("#upload-status").textContent = data.error || "Upload failed";
    return;
  }
  $("#upload-status").textContent = data.deduped
    ? "Already ingested (skipped duplicate)."
    : `Ingested — ${data.chunkCount} chunks.`;
  $("#file-input").value = "";
  loadDocuments();
});

// ---------- Chat ----------

async function loadMessages() {
  const res = await fetch(`/api/workspaces/${currentWorkspaceId}/messages`);
  const messages = await res.json();
  if (!res.ok) {
    console.error("Failed to load messages:", messages);
    return;
  }
  const win = $("#chat-window");
  win.innerHTML = "";
  messages.forEach((m) => appendMessage(m.role, m.content, m.citations));
}

function appendMessage(role, content, citations = []) {
  const win = $("#chat-window");
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  div.textContent = content;
  if (citations && citations.length) {
    const cite = document.createElement("div");
    cite.className = "citations";
    cite.innerHTML = citations
      .map((c) => `<span>${c.filename} #${c.chunkIndex} (${c.score})</span>`)
      .join("");
    div.appendChild(cite);
  }
  win.appendChild(div);
  win.scrollTop = win.scrollHeight;
}

$("#chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("#chat-input");
  const message = input.value.trim();
  if (!message) return;
  appendMessage("user", message);
  input.value = "";

  const res = await fetch(`/api/workspaces/${currentWorkspaceId}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  const data = await res.json();
  if (!res.ok) {
    appendMessage("assistant", data.error || "Something went wrong.");
    return;
  }
  appendMessage("assistant", data.answer, data.citations);
  loadTasks();
  loadToolCalls();
});

// ---------- Tasks & tool log ----------

async function loadTasks() {
  const res = await fetch(`/api/workspaces/${currentWorkspaceId}/tasks`);
  const tasks = await res.json();
  if (!res.ok) {
    console.error("Failed to load tasks:", tasks);
    return;
  }
  const list = $("#task-list");
  list.innerHTML = tasks.length
    ? tasks.map((t) => `<div class="task-item">☐ ${t.title}</div>`).join("")
    : `<div class="task-item muted">No tasks yet</div>`;
}

async function loadToolCalls() {
  const res = await fetch(`/api/workspaces/${currentWorkspaceId}/tool-calls`);
  const calls = await res.json();
  if (!res.ok) {
    console.error("Failed to load tool calls:", calls);
    return;
  }
  const list = $("#toolcall-list");
  list.innerHTML = calls.length
    ? calls
        .map(
          (c) =>
            `<div class="tool-item ${c.status}">${c.tool_name} — ${c.status}<br><span class="muted small">${c.created_at}</span></div>`
        )
        .join("")
    : `<div class="tool-item muted">No tool calls yet</div>`;
}

checkSession();
