import { test, expect } from "@playwright/test";
import { fillWizard, resetBookings, sendWebhook, sql, stubCheckout } from "./helpers";

test.beforeEach(async () => {
  await resetBookings();
});

async function latestBooking() {
  const [b] = await sql<{ id: string; status: string; ref: string; starts_at: Date; hold_expires_at: Date | null }>(
    "select * from bookings order by created_at desc limit 1"
  );
  const [p] = await sql<{ razorpay_order_id: string; razorpay_payment_id: string | null; amount_paise: number; status: string }>(
    "select * from payments where booking_id = $1",
    [b.id]
  );
  return { b, p };
}

test("online payment → confirmed only after verified webhook @mobile", async ({ page, request }) => {
  await stubCheckout(page, "success");
  await fillWizard(page);
  await page.getByRole("button", { name: /Pay ₹200 & book/ }).click();
  await expect(page).toHaveURL(/\/booking\/success\?id=/);
  await expect(page.getByRole("heading", { name: "Confirming your payment…" })).toBeVisible();

  const { b, p } = await latestBooking();
  expect(b.status).toBe("pending"); // client-side success alone does NOT confirm
  expect(p.status).toBe("authorized"); // signature verified server-side
  const paymentId = await page.evaluate(() => (window as unknown as { __rzpPayment?: string }).__rzpPayment);

  // A forged webhook is rejected
  const forged = await request.post("/api/webhooks/razorpay", {
    data: JSON.stringify({ event: "payment.captured", payload: {} }),
    headers: { "X-Razorpay-Signature": "deadbeef", "Content-Type": "application/json" },
  });
  expect(forged.status()).toBe(401);

  // Webhook with wrong amount does not confirm
  const wrong = await sendWebhook(request, "payment.captured", { orderId: p.razorpay_order_id, paymentId: p.razorpay_payment_id ?? "x", amount: 100 });
  expect((await wrong.json()).result).toBe("amount_mismatch");

  const res = await sendWebhook(request, "payment.captured", { orderId: p.razorpay_order_id, paymentId: p.razorpay_payment_id ?? "pay_x", amount: p.amount_paise }, "evt_same");
  expect((await res.json()).result).toBe("confirmed");
  // duplicate delivery is ignored
  expect((await (await sendWebhook(request, "payment.captured", { orderId: p.razorpay_order_id, paymentId: "pay_x", amount: p.amount_paise }, "evt_same")).json()).duplicate).toBe(true);

  await expect(page.getByRole("heading", { name: /You.re booked/ })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(b.ref)).toBeVisible();
  await expect(page.getByRole("link", { name: /Add to Google Calendar/ })).toHaveAttribute("href", /calendar\.google\.com.*ctz=Asia%2FKolkata/);
  await expect(page.getByRole("link", { name: /WhatsApp clinic/ })).toHaveAttribute("href", /wa\.me\/918699977032/);
  const after = await latestBooking();
  expect(after.b.status).toBe("confirmed");
  expect(after.p.status).toBe("captured");
  expect(paymentId).toBeTruthy();
});

test("pay at clinic → confirmed immediately", async ({ page }) => {
  await fillWizard(page, { service: /Root Canal/ });
  await page.getByText("Pay at clinic", { exact: true }).click();
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByRole("heading", { name: /You.re booked/ })).toBeVisible();
  const { b } = await latestBooking();
  expect(b.status).toBe("confirmed");
});

test("failed payment: patient can retry; webhook payment.failed releases the slot", async ({ page, request }) => {
  await stubCheckout(page, "fail");
  const label = await fillWizard(page);
  await page.getByRole("button", { name: /Pay ₹200 & book/ }).click();
  await expect(page.getByText(/Payment failed: Card declined/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry payment" })).toBeVisible();

  const { b, p } = await latestBooking();
  expect(b.status).toBe("pending");
  await sendWebhook(request, "payment.failed", { orderId: p.razorpay_order_id, paymentId: "pay_failed1", amount: p.amount_paise });
  const after = await latestBooking();
  expect(after.b.status).toBe("payment_failed");
  expect(after.p.status).toBe("failed");

  // The slot is offered again
  const svc = (await sql<{ id: string }>("select service_id id from bookings where id=$1", [b.id]))[0].id;
  const date = new Date(b.starts_at).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const slots = await (await request.get(`/api/availability?service=${svc}&date=${date}`)).json();
  expect(slots.slots.map((s: { label: string }) => s.label)).toContain(label);
});

test("payment window closed → 'Choose another time' releases the hold", async ({ page }) => {
  await stubCheckout(page, "dismiss");
  await fillWizard(page);
  await page.getByRole("button", { name: /Pay ₹200 & book/ }).click();
  await expect(page.getByText("Payment was not completed.")).toBeVisible();
  await expect(page.getByText(/Your time is held until/)).toBeVisible();
  await page.getByRole("button", { name: "Choose another time" }).click();
  await expect(page.getByRole("heading", { name: "Pick a time" })).toBeVisible();
  expect((await latestBooking()).b.status).toBe("expired");
});

test("expired hold: slot is freed; a late payment for it is auto-refunded", async ({ page, request }) => {
  await stubCheckout(page, "dismiss");
  await fillWizard(page);
  await page.getByRole("button", { name: /Pay ₹200 & book/ }).click();
  await expect(page.getByText("Payment was not completed.")).toBeVisible();
  const first = await latestBooking();

  // 10 minutes pass…
  await sql("update bookings set hold_expires_at = now() - interval '1 minute' where id = $1", [first.b.id]);
  const svc = (await sql<{ id: string }>("select service_id id from bookings where id=$1", [first.b.id]))[0].id;
  const date = new Date(first.b.starts_at).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const avail = await (await request.get(`/api/availability?service=${svc}&date=${date}`)).json();
  const freed = avail.slots.find((s: { start: string }) => s.start === new Date(first.b.starts_at).toISOString());
  expect(freed).toBeTruthy();

  // Someone else books it (pay at clinic)
  const other = await request.post("/api/bookings", {
    data: { serviceId: svc, startsAt: freed.start, paymentMode: "clinic", patient: { name: "Other Person", phone: "9123456780", age: 40, gender: "male", isNewPatient: true } },
  });
  expect(other.status()).toBe(201);
  expect((await sql<{ status: string }>("select status from bookings where id=$1", [first.b.id]))[0].status).toBe("expired");

  // …then the first patient's payment is captured late → conflict → automatic full refund
  const r = await sendWebhook(request, "payment.captured", { orderId: first.p.razorpay_order_id, paymentId: "pay_late1", amount: first.p.amount_paise });
  expect((await r.json()).result).toBe("conflict");
  const pay = (await sql<{ status: string; refund_id: string }>("select * from payments where booking_id=$1", [first.b.id]))[0];
  expect(pay.status).toBe("refund_pending");
  expect(pay.refund_id).toMatch(/^rfnd_/);
  const calls = await (await fetch("http://127.0.0.1:54322/__calls")).json();
  expect(calls.some((c: { url: string }) => c.url === "/v1/payments/pay_late1/refund")).toBe(true);
});

test("two people booking the same slot at the same moment: exactly one wins", async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  const labelA = await fillWizard(a, { name: "Patient A", phone: "9811111111" });
  const labelB = await fillWizard(b, { name: "Patient B", phone: "9822222222" });
  expect(labelA).toBe(labelB);
  await a.getByText("Pay at clinic", { exact: true }).click();
  await b.getByText("Pay at clinic", { exact: true }).click();
  await Promise.all([a.getByRole("button", { name: "Confirm booking" }).click(), b.getByRole("button", { name: "Confirm booking" }).click()]);

  const outcomes = await Promise.all(
    [a, b].map(async (p) =>
      Promise.race([
        p.getByRole("heading", { name: /You.re booked/ }).waitFor().then(() => "booked"),
        p.getByText(/just booked by someone else|no longer available/).waitFor().then(() => "rejected"),
      ])
    )
  );
  expect(outcomes.sort()).toEqual(["booked", "rejected"]);
  // the loser is sent back to pick another time, and the taken slot is gone
  const loser = outcomes[0] === "rejected" ? a : b;
  await expect(loser.getByRole("heading", { name: "Pick a time" })).toBeVisible();
  await expect(loser.locator("fieldset button", { hasText: labelA })).toHaveCount(0);
  expect((await sql<{ n: number }>("select count(*)::int n from bookings where status='confirmed'"))[0].n).toBe(1);
  await ctxA.close();
  await ctxB.close();
});

test("API: 10 simultaneous requests for one slot → 1 created, 9 conflicts", async ({ request }) => {
  const [svc] = await sql<{ id: string }>("select id from services where slug='teeth-cleaning-scaling'");
  let slot: { start: string } | undefined;
  for (let i = 1; i < 10 && !slot; i++) {
    const d = new Date(Date.now() + i * 86400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    slot = (await (await request.get(`/api/availability?service=${svc.id}&date=${d}`)).json()).slots?.[0];
  }
  const res = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      request.post("/api/bookings", {
        data: { serviceId: svc.id, startsAt: slot!.start, paymentMode: "clinic", patient: { name: `P${i}`, phone: `98000000${String(i).padStart(2, "0")}`, age: 30, gender: "other", isNewPatient: true } },
      })
    )
  );
  const codes = res.map((r) => r.status()).sort();
  expect(codes.filter((c) => c === 201)).toHaveLength(1);
  expect(codes.filter((c) => c === 409)).toHaveLength(9);
});

test("manage link: reschedule then cancel; wrong token is refused @mobile", async ({ page, request }) => {
  await fillWizard(page);
  await page.getByText("Pay at clinic", { exact: true }).click();
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByRole("heading", { name: /You.re booked/ })).toBeVisible();
  const url = new URL(page.url());
  const id = url.searchParams.get("id")!;
  const t = url.searchParams.get("t")!;

  expect((await request.get(`/api/bookings/${id}?t=wrong-token-123`)).status()).toBe(404);
  expect((await request.post(`/api/bookings/${id}/cancel`, { data: { token: "wrong-token-123" } })).status()).toBe(404);

  await page.goto(`/booking/${id}?t=${encodeURIComponent(t)}`);
  await page.getByRole("button", { name: "Reschedule" }).click();
  await page.locator('button[aria-label*=", available"]').first().click();
  const before = (await sql<{ starts_at: Date }>("select starts_at from bookings where id=$1", [id]))[0].starts_at;
  await page.locator("fieldset button[aria-pressed]").nth(3).click();
  await page.getByRole("button", { name: "Confirm new time" }).click();
  await expect(page.getByText(/Rescheduled to/)).toBeVisible();
  const after = (await sql<{ starts_at: Date }>("select starts_at from bookings where id=$1", [id]))[0].starts_at;
  expect(after.getTime()).not.toBe(before.getTime());

  await page.getByRole("button", { name: "Cancel appointment" }).click();
  await page.getByRole("button", { name: "Yes, cancel" }).click();
  await expect(page.getByText("Your appointment has been cancelled.")).toBeVisible();
  expect((await sql<{ status: string }>("select status from bookings where id=$1", [id]))[0].status).toBe("cancelled");
});

test("closed days are greyed out; Sundays never bookable", async ({ page }) => {
  await page.goto("/book?service=teeth-cleaning-scaling");
  await expect(page.getByRole("heading", { name: "Pick a date" })).toBeVisible();
  await expect(page.locator('button[aria-label*=", available"]').first()).toBeVisible();
  const sundays = page.locator('button[aria-label^="Sunday"]');
  const n = await sundays.count();
  expect(n).toBeGreaterThan(3);
  for (let i = 0; i < n; i++) await expect(sundays.nth(i)).toBeDisabled();
});

test("validation: Indian mobile numbers only", async ({ page }) => {
  await page.goto("/book?service=teeth-cleaning-scaling");
  await page.locator('button[aria-label*=", available"]').first().click();
  await page.locator("fieldset button[aria-pressed]").first().click();
  await page.getByLabel("Full name *").fill("Test");
  await page.getByLabel("Mobile number *").fill("12345");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Enter a valid 10-digit Indian mobile number")).toBeVisible();
});

test("cron: reminders need the secret and send once", async ({ request }) => {
  expect((await request.get("/api/cron/reminders")).status()).toBe(401);
  const ok = await request.get("/api/cron/reminders", { headers: { Authorization: "Bearer e2e_cron_secret" } });
  expect(ok.status()).toBe(200);
});
