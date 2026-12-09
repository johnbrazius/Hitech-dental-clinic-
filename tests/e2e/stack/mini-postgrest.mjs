/**
 * TEST-ONLY: a small PostgREST-compatible HTTP server backed by a real Postgres,
 * implementing just the subset of the PostgREST protocol that supabase-js uses
 * in this app. Lets the real, unmodified Next.js app run end-to-end locally/CI
 * without Docker or the Supabase CLI. Requests run as the JWT's role
 * (anon / authenticated / service_role) so Row Level Security is enforced.
 *
 *   node tests/e2e/stack/mini-postgrest.mjs   (env: PG_URL, JWT_SECRET, PORT)
 */
import http from "node:http";
import pg from "pg";
import jwt from "jsonwebtoken";

const PG_URL = process.env.PG_URL;
const SECRET = process.env.JWT_SECRET;
const PORT = Number(process.env.PORT || 54321);
const pool = new pg.Pool({ connectionString: PG_URL, max: 20 });

const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw httpErr(400, "PGRST100", `bad identifier ${s}`);
  return `"${s}"`;
};
function httpErr(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

// ── FK metadata for embedding ────────────────────────────────────────────────
let fks = null;
async function loadFks() {
  const { rows } = await pool.query(`
    select tc.table_name t, kcu.column_name c, ccu.table_name rt, ccu.column_name rc
      from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu on tc.constraint_name = kcu.constraint_name
      join information_schema.constraint_column_usage ccu on tc.constraint_name = ccu.constraint_name
     where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'`);
  fks = rows;
}

// ── select parsing: "*, services(name), payments!inner(*)" ────────────────────
function splitTop(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function parseSelect(s = "*") {
  const cols = [], embeds = [];
  for (const part of splitTop(s)) {
    const m = part.match(/^([a-z_]+)(!inner)?\((.*)\)$/i);
    if (m) embeds.push({ name: m[1], inner: !!m[2], select: parseSelect(m[3]) });
    else cols.push(part);
  }
  return { cols, embeds };
}
const project = (row, cols) => (cols.includes("*") ? row : Object.fromEntries(cols.map((c) => [c, row[c]])));

// ── filters ──────────────────────────────────────────────────────────────────
function parseList(v) {
  return v.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, ""));
}
function cond(col, expr, params) {
  const p = (v) => { params.push(v); return `$${params.length}`; };
  let not = false;
  if (expr.startsWith("not.")) { not = true; expr = expr.slice(4); }
  const i = expr.indexOf(".");
  const op = expr.slice(0, i), val = expr.slice(i + 1);
  const c = ident(col);
  let sql;
  switch (op) {
    case "eq": sql = `${c} = ${p(val)}`; break;
    case "neq": sql = `${c} <> ${p(val)}`; break;
    case "gt": sql = `${c} > ${p(val)}`; break;
    case "gte": sql = `${c} >= ${p(val)}`; break;
    case "lt": sql = `${c} < ${p(val)}`; break;
    case "lte": sql = `${c} <= ${p(val)}`; break;
    case "like": sql = `${c}::text like ${p(val.replace(/\*/g, "%"))}`; break;
    case "ilike": sql = `${c}::text ilike ${p(val.replace(/\*/g, "%"))}`; break;
    case "is": sql = val === "null" ? `${c} is null` : `${c} is ${val === "true" ? "true" : "false"}`; break;
    case "in": sql = `${c}::text = any(${p(parseList(val))}::text[])`; break;
    default: throw httpErr(400, "PGRST100", `unsupported operator ${op}`);
  }
  return not ? `not (${sql})` : sql;
}
// or=(a.eq.1,and(b.eq.2,c.gt.3))
function logic(kind, inner, params) {
  const parts = splitTop(inner.replace(/^\(|\)$/g, ""));
  return "(" + parts.map((part) => {
    const m = part.match(/^(and|or)\((.*)\)$/);
    if (m) return logic(m[1], `(${m[2]})`, params);
    const j = part.indexOf(".");
    return cond(part.slice(0, j), part.slice(j + 1), params);
  }).join(kind === "and" ? " and " : " or ") + ")";
}
const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
function buildWhere(sp, params, prefix = null) {
  const w = [];
  for (const [k, v] of sp) {
    if (RESERVED.has(k)) continue;
    if (k === "or" || k === "and") { if (!prefix) w.push(logic(k, v, params)); continue; }
    const dot = k.indexOf(".");
    if (prefix ? !k.startsWith(prefix + ".") : dot !== -1) continue;
    w.push(cond(prefix ? k.slice(prefix.length + 1) : k, v, params));
  }
  return w.length ? ` where ${w.join(" and ")}` : "";
}
function buildOrder(v) {
  if (!v) return "";
  return " order by " + v.split(",").map((o) => {
    const [c, dir, nulls] = o.split(".");
    return `${ident(c)} ${dir === "desc" ? "desc" : "asc"}${nulls === "nullslast" ? " nulls last" : nulls === "nullsfirst" ? " nulls first" : ""}`;
  }).join(", ");
}

// ── embedding ────────────────────────────────────────────────────────────────
async function attachEmbeds(client, table, rows, embeds, sp) {
  for (const e of embeds) {
    const toOne = fks.find((f) => f.t === table && f.rt === e.name);
    const toMany = fks.find((f) => f.t === e.name && f.rt === table);
    if (!toOne && !toMany) throw httpErr(400, "PGRST200", `no relationship ${table}→${e.name}`);
    const params = [];
    if (toOne) {
      const ids = [...new Set(rows.map((r) => r[toOne.c]).filter(Boolean))];
      params.push(ids);
      const { rows: rel } = await client.query(`select * from ${ident(e.name)} where ${ident(toOne.rc)}::text = any($1::text[])`, params);
      for (const r of rows) {
        const hit = rel.find((x) => String(x[toOne.rc]) === String(r[toOne.c]));
        r[e.name] = hit ? project(hit, e.select.cols) : null;
      }
    } else {
      const ids = rows.map((r) => r[toMany.rc]);
      params.push(ids);
      const extra = buildWhere(sp, params, e.name).replace(" where ", " and ");
      const { rows: rel } = await client.query(
        `select * from ${ident(e.name)} where ${ident(toMany.c)}::text = any($1::text[])${extra} order by created_at desc nulls last`,
        params
      );
      for (const r of rows) r[e.name] = rel.filter((x) => String(x[toMany.c]) === String(r[toMany.rc])).map((x) => project(x, e.select.cols));
    }
  }
  return rows.filter((r) => embeds.every((e) => !e.inner || (Array.isArray(r[e.name]) ? r[e.name].length : r[e.name])));
}

// ── request handling ─────────────────────────────────────────────────────────
async function withRole(req, fn) {
  const auth = (req.headers.authorization || "").replace(/^Bearer /, "") || req.headers.apikey;
  let claims = { role: "anon" };
  try { claims = jwt.verify(auth, SECRET); } catch { throw httpErr(401, "PGRST301", "JWT invalid"); }
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(`set local role ${ident(claims.role)}`);
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString("utf8");
  return s ? JSON.parse(s) : null;
}

const toParam = (v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v);

async function handle(req, res) {
  if (!fks) await loadFks();
  const url = new URL(req.url, "http://x");
  const m = url.pathname.match(/^\/rest\/v1\/(rpc\/)?([a-z_]+)$/);
  if (!m) throw httpErr(404, "PGRST000", "not found");
  const [, isRpc, name] = m;
  const sp = url.searchParams;
  const prefer = req.headers.prefer || "";
  const wantObject = (req.headers.accept || "").includes("vnd.pgrst.object");
  const method = req.method;

  const result = await withRole(req, async (client) => {
    if (isRpc) {
      const args = (await readBody(req)) || {};
      const keys = Object.keys(args);
      const params = keys.map((k) => toParam(args[k]));
      const call = `${ident(name)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(", ")})`;
      const { rows: meta } = await client.query(
        `select t.typtype from pg_proc p join pg_type t on t.oid = p.prorettype where p.proname = $1 limit 1`, [name]);
      if (meta[0]?.typtype === "c") {
        const { rows } = await client.query(`select row_to_json(r) j from ${call} r`, params);
        return { body: rows[0]?.j ?? null };
      }
      const { rows } = await client.query(`select ${call} as v`, params);
      return { body: rows[0]?.v ?? null };
    }

    const t = ident(name);
    const sel = parseSelect(sp.get("select") || "*");
    if (method === "GET" || method === "HEAD") {
      const params = [];
      let sql = `select * from ${t}${buildWhere(sp, params)}`;
      const hasInner = sel.embeds.some((e) => e.inner);
      const countSql = `select count(*)::int n from ${t}${buildWhere(sp, [])}`;
      sql += buildOrder(sp.get("order"));
      if (sp.get("limit") && !hasInner) sql += ` limit ${Number(sp.get("limit"))}`;
      let { rows } = await client.query(sql, params);
      rows = await attachEmbeds(client, name, rows, sel.embeds, sp);
      if (hasInner && sp.get("limit")) rows = rows.slice(0, Number(sp.get("limit")));
      let count;
      if (prefer.includes("count=exact")) count = (await client.query(countSql, params)).rows[0].n;
      const body = rows.map((r) => ({ ...project(r, sel.cols), ...Object.fromEntries(sel.embeds.map((e) => [e.name, r[e.name]])) }));
      return { body, count };
    }

    const returning = prefer.includes("return=representation");
    let rows = [];
    if (method === "POST") {
      const payload = await readBody(req);
      const list = Array.isArray(payload) ? payload : [payload];
      const onConflict = sp.get("on_conflict");
      const merge = prefer.includes("resolution=merge-duplicates");
      const ignore = prefer.includes("resolution=ignore-duplicates");
      for (const obj of list) {
        const keys = Object.keys(obj);
        const params = keys.map((k) => toParam(obj[k]));
        let sql = `insert into ${t} (${keys.map(ident).join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`;
        if (merge || ignore) {
          const target = onConflict ? onConflict.split(",").map(ident).join(",") : null;
          const conflictCols = target ? `(${target})` : "";
          sql += ignore || !keys.filter((k) => !onConflict?.split(",").includes(k)).length
            ? ` on conflict ${conflictCols} do nothing`
            : ` on conflict ${conflictCols || "(id)"} do update set ${keys.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(",")}`;
        }
        sql += " returning *";
        rows.push(...(await client.query(sql, params)).rows);
      }
    } else if (method === "PATCH") {
      const obj = await readBody(req);
      const keys = Object.keys(obj);
      const params = keys.map((k) => toParam(obj[k]));
      const sets = keys.map((k, i) => `${ident(k)} = $${i + 1}`).join(", ");
      rows = (await client.query(`update ${t} set ${sets}${buildWhere(sp, params)} returning *`, params)).rows;
    } else if (method === "DELETE") {
      const params = [];
      rows = (await client.query(`delete from ${t}${buildWhere(sp, params)} returning *`, params)).rows;
    } else throw httpErr(405, "PGRST000", "method");
    if (!returning) return { body: null, status: 201 };
    rows = await attachEmbeds(client, name, rows, sel.embeds, sp);
    return { body: rows.map((r) => ({ ...project(r, sel.cols), ...Object.fromEntries(sel.embeds.map((e) => [e.name, r[e.name]])) })), status: method === "POST" ? 201 : 200 };
  });

  let { body } = result;
  const headers = { "Content-Type": "application/json" };
  if (wantObject && Array.isArray(body)) {
    if (body.length !== 1)
      return send(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `Results contain ${body.length} rows`, hint: null });
    body = body[0];
  }
  if (result.count !== undefined) headers["Content-Range"] = `0-${Math.max(0, (body?.length ?? 1) - 1)}/${result.count}`;
  if (body === null && !isRpc) { res.writeHead(result.status === 201 ? 201 : 204, headers); return res.end(); }
  res.writeHead(result.status || 200, headers);
  res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
}

function send(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
}

http
  .createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!/^P0001$/.test(e.code ?? "")) console.error(`[mini-postgrest] ${req.method} ${req.url} → ${e.code ?? ""} ${e.message}`);
      const pgCode = e.code && /^[0-9A-Z]{5}$/.test(e.code) ? e.code : null;
      const status = e.status || (pgCode === "23505" ? 409 : pgCode === "42501" ? 403 : 400);
      send(res, status, { code: e.code || "PGRST000", message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
    });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`mini-postgrest on :${PORT}`));
