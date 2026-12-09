import crypto from "node:crypto";
import { expect, type Page, type APIRequestContext } from "@playwright/test";
import pg from "pg";

export const KEY_SECRET = "e2e_key_secret";
export const WEBHOOK_SECRET = "e2e_webhook_secret";
export const db = () => new pg.Client({ connectionString: process.env.PG_URL });

export async function sql<T = Record<string, unknown>>(q: string, params: unknown[] = []) {
  const c = db();
  await c.connect();
  try {
    return (await c.query(q, params)).rows as T[];
  } finally {
    await c.end();
  }
}

export async function resetBookings() {
  await sql("delete from payments; delete from webhook_events; delete from bookings; delete from patients; delete from holidays; delete from blocked_slots");
  await fetch("http://127.0.0.1:54322/__reset");
}

/**
 * Stand-in for Razorpay Checkout (checkout.razorpay.com is not reachable in CI).
 * Behaviour per test via window.__rzpMode: "success" | "fail" | "dismiss".
 * On success it signs like Razorpay does: HMAC_SHA256(order_id|payment_id, key_secret).
 */
export async function stubCheckout(page: Page, mode: "success" | "fail" | "dismiss") {
  await page.addInitScript((m) => ((window as unknown as { __rzpMode: string }).__rzpMode = m), mode);
  await page.route("https://checkout.razorpay.com/v1/checkout.js", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `
      window.Razorpay = function (opts) {
        const handlers = {};
        this.on = (e, cb) => { handlers[e] = cb; };
        this.open = async () => {
          window.__rzpOpened = (window.__rzpOpened || 0) + 1;
          window.__rzpOrder = opts.order_id;
          const mode = window.__rzpMode;
          if (mode === "dismiss") return opts.modal && opts.modal.ondismiss && opts.modal.ondismiss();
          if (mode === "fail") return handlers["payment.failed"] && handlers["payment.failed"]({ error: { description: "Card declined (test)" } });
          const pid = "pay_" + Math.random().toString(16).slice(2, 16);
          const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(${JSON.stringify(KEY_SECRET)}), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
          const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(opts.order_id + "|" + pid));
          const hex = [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
          window.__rzpPayment = pid;
          opts.handler({ razorpay_order_id: opts.order_id, razorpay_payment_id: pid, razorpay_signature: hex });
        };
      };`,
    })
  );
}

export function signWebhook(body: string) {
  return crypto.createHmac("sha256", WEBHOOK_SECRET).update(body).digest("hex");
}

export async function sendWebhook(
  request: APIRequestContext,
  event: "payment.captured" | "payment.failed",
  p: { orderId: string; paymentId: string; amount: number },
  eventId = `evt_${crypto.randomBytes(6).toString("hex")}`
) {
  const body = JSON.stringify({
    event,
    payload: { payment: { entity: { id: p.paymentId, order_id: p.orderId, amount: p.amount, method: "upi", error_description: event === "payment.failed" ? "Declined" : undefined } } },
  });
  return request.post("/api/webhooks/razorpay", {
    data: body,
    headers: { "Content-Type": "application/json", "X-Razorpay-Signature": signWebhook(body), "X-Razorpay-Event-Id": eventId },
  });
}

/** Walk the wizard: service → first available date → given/first slot → details → review. */
export async function fillWizard(page: Page, opts: { service?: RegExp; slotIndex?: number; name?: string; phone?: string } = {}) {
  await page.goto("/book");
  await page.getByRole("button", { name: opts.service ?? /Cleaning & Scaling/ }).click();
  await expect(page.getByRole("heading", { name: "Pick a date" })).toBeVisible();
  // wait for the month to load, then pick the first open day (or move to next month near month-end)
  await expect(page.locator('[role="group"][aria-label^="Dates in"] button').first()).toBeVisible();
  await expect(page.getByLabel("Loading dates")).toHaveCount(0);
  if (!(await page.locator('button[aria-label*=", available"]').count())) await page.getByRole("button", { name: "Next month" }).click();
  await page.locator('button[aria-label*=", available"]').first().click();
  await expect(page.getByRole("heading", { name: "Pick a time" })).toBeVisible();
  const slots = page.locator('fieldset button[aria-pressed]');
  await expect(slots.first()).toBeVisible();
  const slot = slots.nth(opts.slotIndex ?? 0);
  const label = (await slot.textContent())!.trim();
  await slot.click();
  await expect(page.getByRole("heading", { name: "Your details" })).toBeVisible();
  await page.getByLabel("Full name *").fill(opts.name ?? "Test Patient");
  await page.getByLabel("Mobile number *").fill(opts.phone ?? "98765 43210");
  await page.getByLabel("Age *").fill("34");
  await page.getByLabel("Gender *").selectOption("female");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Review & confirm" })).toBeVisible();
  await page.getByRole("checkbox").check();
  return label;
}
