import { beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { verifyCheckoutSignature, verifyWebhookSignature } from "@/lib/razorpay";

beforeAll(() => {
  process.env.RAZORPAY_KEY_SECRET = "test_secret";
  process.env.RAZORPAY_WEBHOOK_SECRET = "wh_secret";
});

describe("Razorpay signatures", () => {
  it("accepts a valid checkout signature and rejects tampering", () => {
    const sig = crypto.createHmac("sha256", "test_secret").update("order_1|pay_1").digest("hex");
    expect(verifyCheckoutSignature("order_1", "pay_1", sig)).toBe(true);
    expect(verifyCheckoutSignature("order_1", "pay_2", sig)).toBe(false);
    expect(verifyCheckoutSignature("order_1", "pay_1", sig.replace(/.$/, "0"))).toBe(sig.endsWith("0"));
    expect(verifyCheckoutSignature("order_1", "pay_1", "short")).toBe(false);
  });

  it("verifies webhook bodies byte-for-byte", () => {
    const body = JSON.stringify({ event: "payment.captured", payload: {} });
    const sig = crypto.createHmac("sha256", "wh_secret").update(body).digest("hex");
    expect(verifyWebhookSignature(body, sig)).toBe(true);
    expect(verifyWebhookSignature(body + " ", sig)).toBe(false);
    expect(verifyWebhookSignature(body, null)).toBe(false);
  });
});
