/**
 * Full end-to-end run:  npm run test:e2e:full
 * 1. fresh Postgres database with migrations + seed
 * 2. mini PostgREST + Razorpay stub
 * 3. next build && next start (production mode) against them
 * 4. Playwright tests
 */
import { spawn, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { APP_PORT, appEnv, E2E_DB, JWT_SECRET, PG_ADMIN_URL, PG_URL } from "./env.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const procs = [];
const start = (cmd, args, env) => {
  // own process group so the whole tree (npx → next-server) can be stopped
  const p = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"], detached: true });
  procs.push(p);
  return p;
};
const cleanup = () =>
  procs.forEach((p) => {
    try {
      process.kill(-p.pid, "SIGTERM");
    } catch {}
  });
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));

async function waitFor(url, ms = 120000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timeout waiting for ${url}`);
}

const admin = new pg.Client({ connectionString: PG_ADMIN_URL });
await admin.connect();
await admin.query(`drop database if exists ${E2E_DB} with (force)`);
await admin.query(`create database ${E2E_DB}`);
await admin.end();
const db = new pg.Client({ connectionString: PG_URL });
await db.connect();
for (const f of ["tests/db/supabase-shim.sql", ...fs.readdirSync(path.join(root, "supabase/migrations")).sort().map((f) => `supabase/migrations/${f}`), "supabase/seed.sql"])
  await db.query(fs.readFileSync(path.join(root, f), "utf8"));
await db.end();

start("node", ["tests/e2e/stack/mini-postgrest.mjs"], { PG_URL, JWT_SECRET, PORT: "54321" });
start("node", ["tests/e2e/stack/razorpay-stub.mjs"], { PORT: "54322", RAZORPAY_KEY_ID: appEnv.RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET: appEnv.RAZORPAY_KEY_SECRET });
await waitFor("http://127.0.0.1:54322/__calls");

if (!process.argv.includes("--no-build")) execSync("npx next build", { cwd: root, env: { ...process.env, ...appEnv, NEXT_DIST_DIR: ".next-e2e" }, stdio: "inherit" });
start("npx", ["next", "start", "-p", String(APP_PORT)], { ...appEnv, NEXT_DIST_DIR: ".next-e2e" });
await waitFor(`http://127.0.0.1:${APP_PORT}/`);

const extra = process.argv.slice(2).filter((a) => a !== "--no-build");
const pw = start("npx", ["playwright", "test", "--trace", "off", ...extra], { ...appEnv, PG_URL, E2E: "1" });
pw.on("exit", (code) => {
  cleanup();
  process.exit(code ?? 1);
});
