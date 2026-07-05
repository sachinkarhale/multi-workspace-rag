// src/loadEnv.js
//
// Minimal, encoding-tolerant .env loader — replaces the `dotenv` package.
//
// Why: a common Windows gotcha is that PowerShell's `>` redirection (e.g.
// `echo "KEY=value" > .env`) and some editors' "Save As" write UTF-16 files.
// A UTF-8-only parser (like the plain `dotenv` package) then reads garbage
// bytes and silently fails to find any keys — while the file looks totally
// normal if you open it in Notepad, because Notepad decodes it correctly.
// This loader detects the byte-order-mark and decodes accordingly before
// parsing KEY=VALUE lines, so it works regardless of which encoding your
// editor/terminal used to create the file.

const fs = require("fs");
const path = require("path");

function decodeEnvFile(buffer) {
  // UTF-16 LE BOM (FF FE) — PowerShell's default `>` redirection encoding.
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString("utf16le");
  }
  // UTF-16 BE BOM (FE FF) — rare, but handle it too.
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.alloc(buffer.length - 2);
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    return swapped.toString("utf16le");
  }
  // UTF-8 BOM (EF BB BF).
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.slice(3).toString("utf8");
  }
  return buffer.toString("utf8");
}

function parseEnv(text) {
  const out = {};
  text.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const eq = trimmed.indexOf("=");
    if (eq === -1) return;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  });
  return out;
}

/**
 * Loads .env from the current working directory into process.env.
 * Returns diagnostics so the caller can print a helpful message instead of
 * failing silently deep inside an API call later.
 */
function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");

  if (!fs.existsSync(envPath)) {
    return { ok: false, reason: `No .env file found at: ${envPath}`, keys: [], path: envPath };
  }

  let buffer;
  try {
    buffer = fs.readFileSync(envPath);
  } catch (err) {
    return { ok: false, reason: `Could not read ${envPath}: ${err.message}`, keys: [], path: envPath };
  }

  const text = decodeEnvFile(buffer);
  const parsed = parseEnv(text);

  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }

  return { ok: true, keys: Object.keys(parsed), path: envPath };
}

module.exports = { loadEnv };
