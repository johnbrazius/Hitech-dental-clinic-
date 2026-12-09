/**
 * TEST-ONLY stand-in for Razorpay's REST API (orders + refunds). The app only
 * talks to it when RAZORPAY_API_BASE is set AND the key id is a rzp_test_ key.
 */
import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.PORT || 54322);
const calls = [];

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (s, o) => {
      res.writeHead(s, { "Content-Type": "application/json" });
      res.end(JSON.stringify(o));
    };
    if (req.url === "/__calls") return send(200, calls);
    if (req.url === "/__reset") { calls.length = 0; return send(200, { ok: true }); }
    const expected = "Basic " + Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");
    if (req.headers.authorization !== expected) return send(401, { error: { description: "Authentication failed" } });
    calls.push({ method: req.method, url: req.url, body });
    if (req.method === "POST" && req.url === "/v1/orders") {
      return send(200, { id: `order_${crypto.randomBytes(7).toString("hex")}`, entity: "order", amount: body.amount, currency: body.currency, receipt: body.receipt, status: "created" });
    }
    const m = req.url.match(/^\/v1\/payments\/([^/]+)\/refund$/);
    if (req.method === "POST" && m) {
      return send(200, { id: `rfnd_${crypto.randomBytes(7).toString("hex")}`, entity: "refund", amount: body.amount, payment_id: m[1], status: "processed" });
    }
    send(404, { error: { description: "not found" } });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`razorpay-stub on :${PORT}`));
