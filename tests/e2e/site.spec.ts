import { test, expect } from "@playwright/test";

const pages = ["/", "/about", "/services/root-canal-treatment", "/services/pigmentation-treatment", "/contact", "/book", "/blog", "/refund-policy"];

test.describe("public pages @mobile", () => {
  for (const path of pages) {
    test(`${path} renders with one H1 and no horizontal scroll`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const res = await page.goto(path);
      expect(res?.status()).toBe(200);
      await expect(page.locator("h1")).toHaveCount(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    });
  }
});

test("home: key sections, real stats only, JSON-LD", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Gentle, painless dental care in");
  for (const t of ["Complete dental care", "Healthy skin", "Meet your dentist", "Why patients choose us", "How it works", "Patient reviews", "Frequently asked questions", "Find us in"]) {
    await expect(page.getByText(t, { exact: false }).first()).toBeVisible();
  }
  await expect(page.getByLabel("Clinic at a glance")).toContainText("4.8");
  await expect(page.getByLabel("Clinic at a glance")).toContainText("30+");
  const ld = await page.locator('script[type="application/ld+json"]').allTextContents();
  const types = ld.flatMap((s) => [JSON.parse(s)].flat()).map((o) => o["@type"]).flat();
  expect(types).toEqual(expect.arrayContaining(["Dentist", "MedicalClinic", "FAQPage", "Physician"]));
  const clinic = ld.flatMap((s) => [JSON.parse(s)].flat()).find((o) => [o["@type"]].flat().includes("Dentist"));
  expect(clinic.aggregateRating).toMatchObject({ ratingValue: 4.8, reviewCount: 30 });
  expect(clinic.telephone).toBe("+918699977032");
});

test("FAQ accordion is keyboard operable", async ({ page }) => {
  await page.goto("/#faq");
  const q = page.getByRole("button", { name: "Is RCT painful?" });
  await q.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("local anaesthesia, so you usually feel only mild pressure")).toBeVisible();
});

test("service page has Service + Breadcrumb schema and a booking CTA", async ({ page }) => {
  await page.goto("/services/root-canal-treatment");
  await expect(page).toHaveTitle(/Root Canal Treatment.*Ludhiana/);
  const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).flatMap((s) => [JSON.parse(s)].flat());
  expect(ld.map((o) => o["@type"]).flat()).toEqual(expect.arrayContaining(["Service", "BreadcrumbList", "FAQPage"]));
  await page.getByRole("link", { name: /Choose a time/ }).click();
  await expect(page).toHaveURL(/\/book\?service=root-canal-treatment/);
  await expect(page.getByRole("heading", { name: "Pick a date" })).toBeVisible();
});

test("sitemap and robots", async ({ request }) => {
  const sm = await (await request.get("/sitemap.xml")).text();
  expect(sm).toContain("/services/root-canal-treatment");
  expect(sm).toContain("/blog/");
  const rb = await (await request.get("/robots.txt")).text();
  expect(rb).toContain("Disallow: /admin");
  expect(rb).toContain("Sitemap:");
});

test("admin requires login", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/login/);
});
