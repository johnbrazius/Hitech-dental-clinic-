import { describe, expect, it } from "vitest";
import { indianPhone, patientSchema } from "@/lib/validation";

describe("Indian phone validation", () => {
  it.each([
    ["9876543210", "9876543210"],
    ["+91 98765 43210", "9876543210"],
    ["098765-43210", "9876543210"],
    ["91 6123456789", "6123456789"],
  ])("accepts %s", (input, out) => expect(indianPhone.parse(input)).toBe(out));

  it.each(["12345", "5876543210", "98765432101", "abcdefghij", ""])("rejects %s", (v) =>
    expect(indianPhone.safeParse(v).success).toBe(false)
  );

  it("validates a full patient", () => {
    const r = patientSchema.safeParse({ name: "Sharan", phone: "9876543210", email: "", age: "34", gender: "female", isNewPatient: true });
    expect(r.success).toBe(true);
    expect(patientSchema.safeParse({ name: "S", phone: "1", age: 0, gender: "x", isNewPatient: true }).success).toBe(false);
  });
});
