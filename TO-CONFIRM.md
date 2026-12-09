# Still to confirm before launch

Everything below is a placeholder on the site today. Most items are edited in one
place: **`src/config/clinic.ts`**, or, once Supabase is live, in **/admin**.
Search the code for `to confirm` to find each one.

## Doctor (`/admin → Doctor, reviews & FAQs`, or `doctor` in `src/config/clinic.ts`)
- [ ] **Qualifications**: currently `[BDS, MDS – to confirm]`
- [ ] **Dental Council registration no.**: currently `[Reg. No. – to confirm]`
- [ ] **Years of experience**: currently `[X years – to confirm]`
- [ ] Doctor bio: please check the two paragraphs read correctly

## Clinic contact
- [ ] **Clinic email**: none yet. Set `email` in `src/config/clinic.ts` (hidden while empty) and `CLINIC_NOTIFICATION_EMAIL` in env
- [ ] **Domain**: set `NEXT_PUBLIC_SITE_URL` (used for canonical URLs, sitemap, emails, manage-booking links)
- [ ] **Map coordinates** (lat/lng) for the JSON-LD `geo` field: `clinic.geo` (left out until set)
- [ ] **Google reviews link**: `clinic.googleReviewsUrl` currently points to the Maps search. Use the exact "Read reviews" link from your Google Business Profile
- [ ] Facebook / Instagram URLs, if you want them shown (`clinic.social`)

## Prices & schedule (`/admin → Services` and `/admin → Hours & settings`)
- [ ] **Online consultation / booking fee per treatment**: all are a placeholder **₹200**
- [ ] **Treatment prices / price notes**: each service shows "Fair, affordable pricing explained before treatment. [Price – to confirm]"
- [ ] **Appointment durations**: placeholders (RCT 60 min, crowns 45, extraction 45, cleaning 30, fillings 30, smile makeover 45, aesthetics 45)
- [ ] **Lunch break**: placeholder 2:00–3:00 PM, Mon–Sat
- [ ] Slot interval (30 min), buffer (0 min), payment hold (10 min), cancel cutoff (**12 hours**), booking window (60 days), minimum notice (60 min)
- [ ] Whether "Pay at clinic" stays on (currently on)

## Reviews (`/admin → Doctor, reviews & FAQs`)
- [ ] **Paste the exact Google review text** for Sharan Gill, Kamal and Rampartap Singh (original Punjabi + English translation). The text on the site is a placeholder until then.

## Photos (`public/images/`, see the README there)
- [ ] Real photo of Dr. Param (`hero-doctor`, `about-doctor`)
- [ ] Clinic interior / treatment room (`faq-clinic`, `visit-clinic`, `hero-card`)
- [ ] Optional: your own photos per service (`service-*.jpg`) and the CTA image
- The current images are Unsplash placeholders. They could not be previewed from the build environment, so a branded "Photo coming soon" block shows if any fails to load.

## Policies (`/refund-policy`, `/privacy-policy`, `/terms`)
- [ ] **Late cancellation / no-show refund rule**: marked `[Policy – to confirm]`
- [ ] Whether the booking fee is **adjusted against the treatment bill**: `[to confirm]`
- [ ] Data retention period in the privacy policy
- [ ] Ideally have all three pages reviewed once by your CA or lawyer (Razorpay checks the refund policy during KYC)

## Blog
- [ ] Review the three starter articles in `content/blog/` (general dental and skin advice) before going live

## Accounts & keys (see README)
- [ ] Supabase project, migration and seed run, admin user created
- [ ] Razorpay: test keys, then **live keys** after KYC, plus the webhook URL and secret
- [ ] Resend: API key, verified sending domain
- [ ] Vercel: env vars, `CRON_SECRET`, custom domain
- [ ] Google Business Profile: add the website URL and booking link
