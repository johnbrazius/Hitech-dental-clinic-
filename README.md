# HI-Tech Dental & Facial Aesthetic Clinic — website

Production website for **HI-Tech Dental & Facial Aesthetic Clinic**, Rajguru Nagar, Ludhiana.
It has online appointment booking with live slot availability, Razorpay payments, an admin
dashboard, email reminders and local SEO.

**Stack:** Next.js 14 (App Router) · TypeScript · Tailwind CSS · shadcn/ui-style components ·
Framer Motion · Supabase (Postgres, Auth, RLS) · Razorpay · Resend · Zod · react-hook-form ·
date-fns-tz · Vercel (hosting + cron).

> 📋 **Before launch, work through [`TO-CONFIRM.md`](./TO-CONFIRM.md).** It lists every
> placeholder: qualifications, reg. no., experience, email, prices, photos, review text,
> domain and policies.

---

## Where things live

| What | Where |
|---|---|
| **All clinic facts** (name, phone, address, hours, doctor, services, FAQs, reviews, placeholders) | `src/config/clinic.ts` |
| **Photos**: drop a file named after its key to replace a placeholder | `public/images/` (see its README) and `src/config/images.ts` |
| Blog articles (MDX) | `content/blog/*.mdx` |
| Database schema, RLS and booking functions | `supabase/migrations/` |
| Seed data (generated from the config) | `supabase/seed.sql` (`npm run seed:generate`) |
| Slot availability logic | `src/lib/slots.ts` |
| Booking, payment and refund logic | `src/lib/booking.ts`, `src/lib/razorpay.ts` |
| Email templates / WhatsApp plug-in point | `src/lib/notifications/` |
| Admin dashboard | `src/app/admin/` |

Once Supabase is connected, **services (durations, fees), schedule, holidays, doctor details,
reviews and FAQs are edited in `/admin`**. The config file then only provides the seed data and
the detailed page text for each service.

---

## 1. Local setup

```bash
npm install
cp .env.example .env.local   # fill in values (see below)
npm run dev                  # http://localhost:3000
```

Without any env vars the site still runs: content comes from `src/config/clinic.ts`, and
`/book` shows WhatsApp and call buttons instead of the booking wizard.

## 2. Supabase

1. Create a project at [supabase.com](https://supabase.com). The free tier is fine. Pick the **Mumbai (ap-south-1)** region.
2. **SQL Editor →** paste and run `supabase/migrations/20261209000001_init.sql`, then `supabase/seed.sql`.
   (With the Supabase CLI: `supabase link` then `supabase db push`, then run the seed.)
3. **Project Settings → API:** copy the URL, `anon` key and `service_role` key into
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`.
   The service-role key is **server-only**. Never prefix it with `NEXT_PUBLIC_`.
4. **Create the admin login:** go to Authentication → Users → *Add user* and set an email and a strong
   password (tick "Auto confirm"). Then in the SQL Editor run:
   ```sql
   insert into admin_users (user_id) select id from auth.users where email = 'admin@example.com';
   ```
5. Authentication → Providers → Email: turn **off** "Allow new users to sign up", so only you create accounts.
6. Sign in at `/admin/login`.

**How double booking is prevented:** a Postgres exclusion constraint (`bookings_no_overlap`)
rejects any two active bookings whose time ranges overlap, including the buffer. Two
simultaneous requests cannot both succeed, whatever the UI shows. Pending payment holds expire
after the configured minutes (default 10) and free the slot.

## 3. Razorpay (start in test mode)

1. Sign up at [razorpay.com](https://razorpay.com). In **Test mode**, open Account & Settings → API Keys →
   *Generate test key* and put the values in `RAZORPAY_KEY_ID` (`rzp_test_…`) and `RAZORPAY_KEY_SECRET`.
2. **Webhooks → Add new webhook**
   - URL: `https://<your-domain>/api/webhooks/razorpay`
   - Secret: any long random string, also set as `RAZORPAY_WEBHOOK_SECRET`
   - Events: `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`
3. In Settings → Payment capture, make sure payments are **auto-captured**. Orders are also created with `payment_capture: 1`.
4. Test on the deployed preview with Razorpay's test methods
   (<https://razorpay.com/docs/payments/payments/test-card-details/>):
   - card `4111 1111 1111 1111`, any future expiry, any CVV, OTP of your choice. Expected: success.
   - UPI `success@razorpay` (success) and `failure@razorpay` (failure).
   - Close the payment window, then use *Retry payment* or *Choose another time*.
5. **Going live:** finish KYC, generate **live** keys, add a live-mode webhook with the same URL,
   and swap the three env vars in Vercel. The site needs no other changes.

The booking is marked **confirmed only by the verified `payment.captured` webhook**. The browser's
success callback is only signature-checked and recorded as "authorized". If a payment arrives after
its hold expired *and* someone else has taken the slot, the payment is **refunded automatically**.
Patient cancellations show up in the admin under "Refunds to review", where you issue the refund.

## 4. Email (Resend)

1. Sign up at [resend.com](https://resend.com). The free tier allows 3,000 emails/month.
2. **Domains → Add domain** and add the DNS records it shows at your domain registrar.
3. Set `RESEND_API_KEY`, `EMAIL_FROM` (e.g. `HI-Tech Dental <bookings@your-domain.in>`) and
   `CLINIC_NOTIFICATION_EMAIL` (where new-booking alerts go).

Emails sent: booking confirmation (patient), new booking, reschedule and cancellation alerts (clinic),
and a reminder about 24 hours before the appointment (patient). Until Resend is configured,
emails are skipped and logged, and bookings still work.

**WhatsApp:** buttons use free `wa.me` click-to-chat links. To add automated WhatsApp messages
later (Interakt, Gupshup, Meta Cloud API), implement `WhatsAppProvider` in
`src/lib/notifications/whatsapp.ts`. All call sites already use it.

## 5. Deploy on Vercel

1. Import the GitHub repo in Vercel (framework: Next.js).
2. Add every variable from `.env.example` under Settings → Environment Variables, plus `CRON_SECRET`.
3. **Cron:** `vercel.json` runs `/api/cron/reminders` daily at 12:30 UTC (6 PM IST). That sends
   reminders for the next ~26 hours and releases expired holds. On a Pro plan you can change it to hourly
   (`0 * * * *`) for reminders closer to exactly 24 h.
4. **Custom domain:** Settings → Domains → add `your-domain.in` and `www.your-domain.in`, then
   add the DNS records Vercel shows. Update `NEXT_PUBLIC_SITE_URL` and the Razorpay webhook URL.
5. After going live, submit `https://your-domain.in/sitemap.xml` in Google Search Console,
   and add the website and booking link to your Google Business Profile.

## 6. Admin dashboard (`/admin`)

- **Dashboard:** today's appointments, upcoming count, bookings this week and month, online revenue
  collected this month, no-shows, and "Refunds to review".
- **Bookings:** list or week-calendar view, filters (date, status, service, search), mark
  completed / no-show / undo, cancel (emails the patient), refund (full or partial), CSV export.
- **Add booking:** walk-ins and phone bookings. These block the slot immediately; there is an option to
  allow times outside working hours. Overlaps are still impossible.
- **Hours & settings:** hours per weekday, lunch break, slot interval, buffer, payment hold time,
  cancellation cutoff, booking window, minimum notice, online payment and pay-at-clinic toggles,
  holidays and leave days, blocked time ranges.
- **Services:** name, category, description, duration, online fee, price note, active on/off.
- **Doctor, reviews & FAQs.**

## 7. Tests

```bash
npm test                    # unit tests (slot engine, signatures, validation)
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm test   # + database tests
npm run test:e2e            # full end-to-end (needs a local Postgres; see below)
```

- **Database tests** (`tests/db`) run the real migration on Postgres and check: overlaps rejected,
  **10 simultaneous bookings for one slot gives exactly 1 winner**, interleaved transactions, hold
  expiry, late payment on an expired hold (confirmed if free, otherwise refunded), buffer, holidays,
  blocked slots, reschedule, and RLS (anonymous users cannot read bookings, patients or payments).
- **End-to-end** (`tests/e2e`, Playwright on desktop and a Pixel 7 mobile viewport) runs the production
  build against a local Postgres. It uses a small PostgREST-compatible test server
  (`tests/e2e/stack/mini-postgrest.mjs`) and a Razorpay API stub, so no external accounts are needed.
  It covers online payment confirmed by the signed webhook, forged and duplicate webhooks, pay at
  clinic, failed payment, closing the payment window, expired hold with auto-refund, two people
  booking the same slot, reschedule and cancel by link, validation, mobile layout and SEO markup.
  The stub only takes effect with `rzp_test_` keys plus `RAZORPAY_API_BASE`. **Before going live, still
  run the manual Razorpay test-mode checklist in section 3 against the real Razorpay.**

## Security notes

- Service-role key and Razorpay secrets are server-only env vars.
- RLS is on for every table. The public can read only active services, reviews, FAQs and the schedule.
- Manage-booking links use a random 192-bit token. Only its SHA-256 hash is stored, the comparison is
  timing-safe, and `/booking/*` sends `Referrer-Policy: no-referrer`, `noindex` and `no-store`.
- Webhooks are verified with HMAC-SHA256 on the raw body. Duplicate events are ignored, and
  amount mismatches are never confirmed.
- Booking endpoints are rate-limited per IP, and the form has a honeypot field.
- CSV export guards against spreadsheet formula injection.
