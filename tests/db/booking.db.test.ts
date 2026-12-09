/**
 * Database-level tests for the booking rules — run against a real Postgres:
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:54329/postgres npm test
 * The suite creates a fresh database, applies tests/db/supabase-shim.sql,
 * supabase/migrations/*.sql and supabase/seed.sql, then exercises the RPCs.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client, Pool } from "pg";

const ADMIN_URL = process.env.TEST_DATABASE_URL;
const DB = "clinic_test";
const d = ADMIN_URL ? describe : describe.skip;

let pool: Pool;
let serviceId: string;
let longServiceId: string;
let patientId: string;
const root = path.resolve(__dirname, "../..");

/** A Monday ~2 weeks out at hh:mm IST, as ISO */
function slot(hhmm: string, dayOffset = 0) {
  const now = new Date();
  const d = new Date(now.getTime() + (14 + dayOffset) * 86400_000);
  const ymd = d.toISOString().slice(0, 10);
  return new Date(`${ymd}T${hhmm}:00+05:30`).toISOString();
}

async function book(start: string, opts: { status?: string; svc?: string; hold?: number; client?: Pool | Client } = {}) {
  const c = opts.client ?? pool;
  const { rows } = await c.query(
    `select * from create_booking($1, $2, $3, $4::booking_status, 'online'::payment_mode, 20000, $5, 'hash', $6::jsonb, 'online')`,
    [opts.svc ?? serviceId, start, patientId, opts.status ?? "pending", opts.hold ?? 10, JSON.stringify({ name: "Test Patient", phone: "9876543210" })]
  );
  return rows[0];
}

const errCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return (e as Error).message;
  }
};

d("booking database rules", () => {
  beforeAll(async () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${DB} with (force)`);
    await admin.query(`create database ${DB}`);
    await admin.end();
    const url = new URL(ADMIN_URL!);
    url.pathname = `/${DB}`;
    pool = new Pool({ connectionString: url.toString(), max: 20 });
    const files = [
      "tests/db/supabase-shim.sql",
      ...fs.readdirSync(path.join(root, "supabase/migrations")).sort().map((f) => `supabase/migrations/${f}`),
      "supabase/seed.sql",
    ];
    for (const f of files) await pool.query(fs.readFileSync(path.join(root, f), "utf8"));
    serviceId = (await pool.query(`select id from services where slug='teeth-cleaning-scaling'`)).rows[0].id; // 30 min
    longServiceId = (await pool.query(`select id from services where slug='root-canal-treatment'`)).rows[0].id; // 60 min
    patientId = (await pool.query(`insert into patients (phone, name) values ('9876543210','Test Patient') returning id`)).rows[0].id;
  });

  beforeEach(async () => {
    await pool.query("delete from payments; delete from bookings; delete from holidays; delete from blocked_slots; update settings set buffer_minutes = 0");
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("creates a pending hold with an expiry and a booking reference", async () => {
    const b = await book(slot("10:00"));
    expect(b.status).toBe("pending");
    expect(b.ref).toMatch(/^HT-[2-9A-HJ-NP-Z]{6}$/);
    expect(new Date(b.hold_expires_at).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
  });

  it("rejects a second booking of the same slot", async () => {
    await book(slot("10:00"));
    expect(await errCode(book(slot("10:00")))).toContain("SLOT_TAKEN");
  });

  it("rejects partial overlaps (60-min booking vs 30-min slot inside it)", async () => {
    await book(slot("10:00"), { svc: longServiceId });
    expect(await errCode(book(slot("10:30")))).toContain("SLOT_TAKEN");
    expect(await errCode(book(slot("11:00")))).toBe("OK"); // back-to-back is fine
  });

  it("only ONE of 10 simultaneous requests for the same slot wins", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => errCode(book(slot("12:00")))));
    expect(results.filter((r) => r === "OK")).toHaveLength(1);
    expect(results.filter((r) => r.includes("SLOT_TAKEN"))).toHaveLength(9);
    const { rows } = await pool.query(`select count(*)::int n from bookings where starts_at = $1`, [slot("12:00")]);
    expect(rows[0].n).toBe(1);
  });

  it("two interleaved transactions: the second blocks, then fails when the first commits", async () => {
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("begin");
      await b.query("begin");
      await book(slot("15:00"), { client: a as unknown as Client });
      const second = errCode(book(slot("15:00"), { client: b as unknown as Client }));
      await new Promise((r) => setTimeout(r, 300)); // b is now waiting on a's row
      await a.query("commit");
      expect(await second).toContain("SLOT_TAKEN");
      await b.query("rollback");
    } finally {
      a.release();
      b.release();
    }
  });

  it("an expired hold is released and the slot can be booked again", async () => {
    const old = await book(slot("16:00"));
    await pool.query(`update bookings set hold_expires_at = now() - interval '1 minute' where id = $1`, [old.id]);
    const fresh = await book(slot("16:00"));
    expect(fresh.status).toBe("pending");
    const { rows } = await pool.query(`select status from bookings where id = $1`, [old.id]);
    expect(rows[0].status).toBe("expired");
  });

  it("expire_stale_holds() releases all overdue holds", async () => {
    const a = await book(slot("16:30"));
    await pool.query(`update bookings set hold_expires_at = now() - interval '1 second' where id = $1`, [a.id]);
    const { rows } = await pool.query(`select expire_stale_holds() n`);
    expect(rows[0].n).toBe(1);
  });

  it("cancelled / failed bookings free the slot", async () => {
    const a = await book(slot("17:00"));
    await pool.query(`update bookings set status='payment_failed' where id=$1`, [a.id]);
    expect(await errCode(book(slot("17:00")))).toBe("OK");
  });

  it("confirm_paid_booking confirms a pending hold (webhook path) and is idempotent", async () => {
    const a = await book(slot("10:00"));
    expect((await pool.query(`select confirm_paid_booking($1) r`, [a.id])).rows[0].r).toBe("confirmed");
    expect((await pool.query(`select confirm_paid_booking($1) r`, [a.id])).rows[0].r).toBe("already_confirmed");
  });

  it("late payment on an expired hold: confirmed if slot still free, 'conflict' (→ refund) if retaken", async () => {
    const a = await book(slot("11:00"));
    await pool.query(`update bookings set status='expired' where id=$1`, [a.id]);
    expect((await pool.query(`select confirm_paid_booking($1) r`, [a.id])).rows[0].r).toBe("confirmed");

    const b = await book(slot("13:00"));
    await pool.query(`update bookings set status='expired', hold_expires_at = now() - interval '1 min' where id=$1`, [b.id]);
    await book(slot("13:00"), { status: "confirmed" }); // someone else takes it
    expect((await pool.query(`select confirm_paid_booking($1) r`, [b.id])).rows[0].r).toBe("conflict");
    expect((await pool.query(`select status from bookings where id=$1`, [b.id])).rows[0].status).toBe("expired");
  });

  it("enforces the buffer between bookings", async () => {
    await pool.query(`update settings set buffer_minutes = 15`);
    await book(slot("10:00"), { status: "confirmed" });
    expect(await errCode(book(slot("10:30")))).toContain("SLOT_TAKEN");
    expect(await errCode(book(slot("11:00")))).toBe("OK");
  });

  it("refuses holidays, blocked times and past times", async () => {
    const day = new Date(slot("10:00")).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    await pool.query(`insert into holidays (date) values ($1)`, [day]);
    expect(await errCode(book(slot("10:00")))).toContain("HOLIDAY");
    await pool.query(`delete from holidays`);
    await pool.query(`insert into blocked_slots (starts_at, ends_at) values ($1, $2)`, [slot("12:00"), slot("13:00")]);
    expect(await errCode(book(slot("12:30")))).toContain("SLOT_BLOCKED");
    expect(await errCode(book(new Date(Date.now() - 3600_000).toISOString()))).toContain("IN_PAST");
  });

  it("reschedule: moves to a free slot, refuses a taken one", async () => {
    const a = await book(slot("10:00"), { status: "confirmed" });
    await book(slot("12:00"), { status: "confirmed" });
    expect(await errCode(pool.query(`select * from reschedule_booking($1, $2)`, [a.id, slot("12:00")]))).toContain("SLOT_TAKEN");
    const { rows } = await pool.query(`select * from reschedule_booking($1, $2)`, [a.id, slot("15:00")]);
    expect(new Date(rows[0].starts_at).toISOString()).toBe(slot("15:00"));
  });

  it("RLS: anonymous visitors cannot read bookings/patients or call booking RPCs", async () => {
    await book(slot("10:00"), { status: "confirmed" });
    const c = await pool.connect();
    try {
      await c.query("begin; set local role anon");
      expect((await c.query("select count(*)::int n from bookings")).rows[0].n).toBe(0);
      expect((await c.query("select count(*)::int n from patients")).rows[0].n).toBe(0);
      expect((await c.query("select count(*)::int n from payments")).rows[0].n).toBe(0);
      expect((await c.query("select count(*)::int n from services")).rows[0].n).toBeGreaterThan(0);
      expect(await errCode(c.query(`select confirm_paid_booking(gen_random_uuid())`))).toMatch(/permission denied/);
      await c.query("rollback");
    } finally {
      c.release();
    }
  });

  it("RLS: a logged-in non-admin sees nothing; an admin sees bookings", async () => {
    await book(slot("10:00"), { status: "confirmed" });
    const adminId = "00000000-0000-0000-0000-0000000000a1";
    const userId = "00000000-0000-0000-0000-0000000000b2";
    await pool.query(`insert into auth.users (id) values ($1), ($2) on conflict do nothing`, [adminId, userId]);
    await pool.query(`insert into admin_users (user_id) values ($1) on conflict do nothing`, [adminId]);
    const c = await pool.connect();
    try {
      await c.query("begin; set local role authenticated");
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: userId })]);
      expect((await c.query("select count(*)::int n from bookings")).rows[0].n).toBe(0);
      expect(await errCode(c.query(`update settings set slot_minutes = 15`))).toBe("OK");
      expect((await c.query(`select slot_minutes from settings`)).rows[0].slot_minutes).toBe(30); // update silently affected 0 rows
      await c.query("rollback");
      await c.query("begin; set local role authenticated");
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: adminId })]);
      expect((await c.query("select count(*)::int n from bookings")).rows[0].n).toBe(1);
      await c.query("rollback");
    } finally {
      c.release();
    }
  });
});
