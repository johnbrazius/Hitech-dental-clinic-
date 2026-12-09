import { describe, expect, it } from "vitest";
import { computeSlots, dayState, type SlotInput, type WorkingDay } from "@/lib/slots";
import { istToUtc } from "@/lib/time";

const week: WorkingDay[] = [
  { weekday: 0, isOpen: false, open: "10:00", close: "19:00", breakStart: null, breakEnd: null },
  ...[1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, isOpen: true, open: "10:00", close: "19:00", breakStart: "14:00", breakEnd: "15:00" })),
];

// Wed 16 Dec 2026, 08:00 IST
const now = istToUtc("2026-12-16", "08:00");
const base = (o: Partial<SlotInput> = {}): SlotInput => ({
  date: "2026-12-16",
  durationMinutes: 30,
  week,
  settings: { slotMinutes: 30, bufferMinutes: 0, minNoticeMinutes: 60, maxAdvanceDays: 60 },
  holidays: new Set(),
  bookings: [],
  blocked: [],
  now,
  ...o,
});
const labels = (o?: Partial<SlotInput>) => computeSlots(base(o)).map((s) => s.label);

describe("slot engine", () => {
  it("generates 30-min slots within hours, skipping lunch", () => {
    const l = labels();
    expect(l[0]).toBe("10:00 AM");
    expect(l.at(-1)).toBe("6:30 PM");
    expect(l).not.toContain("2:00 PM");
    expect(l).not.toContain("2:30 PM");
    expect(l).toContain("1:30 PM");
    expect(l).toContain("3:00 PM");
    expect(l).toHaveLength(16);
  });

  it("returns slot times in UTC that are correct for IST (+05:30)", () => {
    const s = computeSlots(base())[0];
    expect(s.start).toBe("2026-12-16T04:30:00.000Z");
  });

  it("long treatments must fit before close and not straddle lunch", () => {
    const l = labels({ durationMinutes: 60 });
    expect(l).not.toContain("1:30 PM"); // would run into lunch
    expect(l).toContain("1:00 PM");
    expect(l).not.toContain("6:30 PM"); // would end after 7
    expect(l.at(-1)).toBe("6:00 PM");
  });

  it("Sundays and holidays are closed", () => {
    expect(labels({ date: "2026-12-20" })).toEqual([]);
    expect(dayState(base({ date: "2026-12-20" }))).toBe("closed");
    expect(labels({ holidays: new Set(["2026-12-16"]) })).toEqual([]);
    expect(dayState(base({ holidays: new Set(["2026-12-16"]) }))).toBe("holiday");
  });

  it("hides past slots and respects minimum notice for today", () => {
    const l = labels({ now: istToUtc("2026-12-16", "11:10") }); // + 60 min notice → 12:10
    expect(l[0]).toBe("12:30 PM");
  });

  it("past days and days beyond the booking window are unavailable", () => {
    expect(dayState(base({ date: "2026-12-15" }))).toBe("past");
    expect(dayState(base({ date: "2027-03-01" }))).toBe("too_far");
  });

  it("removes slots overlapping existing bookings (incl. their buffer)", () => {
    const booked = { start: istToUtc("2026-12-16", "11:00"), end: istToUtc("2026-12-16", "11:45") }; // 30 min + 15 buffer
    const l = labels({ bookings: [booked] });
    expect(l).not.toContain("11:00 AM");
    expect(l).not.toContain("11:30 AM"); // inside the buffer
    expect(l).toContain("12:00 PM");
    expect(l).toContain("10:30 AM");
  });

  it("applies the new booking's own buffer", () => {
    const booked = { start: istToUtc("2026-12-16", "11:00"), end: istToUtc("2026-12-16", "11:30") };
    const l = labels({ bookings: [booked], settings: { slotMinutes: 30, bufferMinutes: 10, minNoticeMinutes: 0, maxAdvanceDays: 60 } });
    expect(l).not.toContain("10:30 AM"); // 10:30–11:00 + 10 buffer overlaps 11:00
  });

  it("removes admin-blocked times", () => {
    const l = labels({ blocked: [{ start: istToUtc("2026-12-16", "16:00"), end: istToUtc("2026-12-16", "17:00") }] });
    expect(l).not.toContain("4:00 PM");
    expect(l).not.toContain("4:30 PM");
    expect(l).toContain("5:00 PM");
  });

  it("marks a day full when every slot is taken", () => {
    const all = { start: istToUtc("2026-12-16", "10:00"), end: istToUtc("2026-12-16", "19:00") };
    expect(dayState(base({ bookings: [all] }))).toBe("full");
  });
});
