import jwt from "jsonwebtoken";

export const JWT_SECRET = "e2e-jwt-secret-at-least-32-characters-long";
export const PG_ADMIN_URL = process.env.TEST_DATABASE_URL || "postgres://postgres@127.0.0.1:54329/postgres";
export const E2E_DB = "clinic_e2e";
export const PG_URL = PG_ADMIN_URL.replace(/\/[^/]*$/, `/${E2E_DB}`);
export const APP_PORT = 3100;

export const appEnv = {
  NEXT_PUBLIC_SITE_URL: `http://127.0.0.1:${APP_PORT}`,
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt.sign({ role: "anon" }, JWT_SECRET),
  SUPABASE_SERVICE_ROLE_KEY: jwt.sign({ role: "service_role" }, JWT_SECRET),
  RAZORPAY_KEY_ID: "rzp_test_e2e",
  RAZORPAY_KEY_SECRET: "e2e_key_secret",
  RAZORPAY_WEBHOOK_SECRET: "e2e_webhook_secret",
  RAZORPAY_API_BASE: "http://127.0.0.1:54322/v1",
  CRON_SECRET: "e2e_cron_secret",
  BOOKING_RATE_LIMIT: "1000", // every test shares one IP
};
