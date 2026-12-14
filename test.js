// Exercise the actual HTTP route with a throwaway CLI project and database.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";

const socket = createServer();
await new Promise((done) => socket.listen(0, "127.0.0.1", done));
const port = String(socket.address().port);
await new Promise((done) => socket.close(done));
const url = "http://127.0.0.1:" + port + "/webhook";
const dir = mkdtempSync(tmpdir() + "/webhook-");
const env = {
  PATH: resolve(process.execPath, "..") + ":" + process.env.PATH,
  HOME: dir,
  XDG_CONFIG_HOME: dir,
  PORT: port,
  HOST: "127.0.0.1",
  DB_PATH: dir + "/test.sqlite",
  NEXT_TELEMETRY_DISABLED: "1",
  WRANGLER_SEND_METRICS: "false",
  CI: "true",
  DURABLEHOOKS_API_URL: "http://127.0.0.1:1",
};
function dh(...args) {
  const result = spawnSync(
    process.execPath,
    [resolve("node_modules/durablehooks/dh.js"), ...args, "--json"],
    { cwd: dir, env, encoding: "utf8", timeout: 15000 },
  );
  if (!result.stdout) throw new Error(result.stderr || String(result.error));
  return JSON.parse(result.stdout);
}
function send(...args) {
  const delivery = dh(
    "trigger",
    "resend",
    "--dev",
    "--data",
    "@" + resolve("fixture.json"),
    ...args,
  );
  return delivery.attempts.map((a) => a.status);
}

let server;
try {
  const project = dh("dev", "resend", "--as", "svix", "--to", url);
  const secret = readFileSync(project.signingKeyFile, "utf8").trim();
  env.RESEND_WEBHOOK_SECRET = secret;
  server = spawn("bun", ["server.js"], {
    env,
    stdio: "inherit",
    detached: true,
  });
  for (let i = 0; i < 150; i++) {
    if (server.exitCode !== null) throw new Error("Server stopped");
    try {
      await fetch(url, { signal: AbortSignal.timeout(1000) });
      break;
    } catch {
      await delay(200);
    }
  }
  assert.deepEqual(send("--fault", "tampered"), [401]);
  assert.deepEqual(send("--repeat", "2"), [201, 200]);
  assert.deepEqual(send(), [200]);
  const db = new DatabaseSync(env.DB_PATH, { readOnly: true });
  const rows = db
    .prepare("SELECT email_id, delivered_at FROM deliveries")
    .all();
  db.close();
  assert.deepEqual(
    rows.map((row) => [row.email_id, row.delivered_at]),
    [["e948e800-8d10-4fc8-85b9-717e0702a189", "2026-05-01T00:00:00Z"]],
  );
  console.log("PASS: tampered 401, valid 201, retries 200, one deliveries row");
} finally {
  if (server?.pid && server.exitCode === null) {
    process.kill(-server.pid, "SIGTERM");
    await new Promise((done) => server.once("exit", done));
  }
  rmSync(dir, { recursive: true, force: true });
}
