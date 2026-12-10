import { describe, expect, it } from "vitest";
import { addOffset, daysBetween, parseIsoDate } from "../dates";

describe("jurisdiction pack date arithmetic", () => {
  it("clamps month arithmetic to the last day of the month", () => {
    expect(addOffset("2026-01-31", { months: 1 })).toBe("2026-02-28");
    expect(addOffset("2028-01-31", { months: 1 })).toBe("2028-02-29");
    expect(addOffset("2024-02-29", { years: 1 })).toBe("2025-02-28");
  });

  it("skips Saturdays and Sundays for business days, in both directions", () => {
    // 2026-12-11 is a Friday.
    expect(addOffset("2026-12-11", { businessDays: 2 })).toBe("2026-12-15");
    // 5 business days before Monday 2026-12-14 is Monday 2026-12-07.
    expect(addOffset("2026-12-14", { businessDays: -5 })).toBe("2026-12-07");
  });

  it("counts whole days, negative when the target is earlier", () => {
    expect(daysBetween("2026-12-01", "2026-12-31")).toBe(30);
    expect(daysBetween("2026-12-31", "2026-12-01")).toBe(-30);
    // Across a daylight-saving change in most zones: still whole days in UTC.
    expect(daysBetween("2026-03-01", "2026-04-01")).toBe(31);
  });

  it("accepts a datetime and uses its date part, and rejects impossible dates", () => {
    expect(addOffset("2026-12-09T23:00:00Z", { days: 1 })).toBe("2026-12-10");
    expect(() => parseIsoDate("2026-02-30")).toThrow();
    expect(() => parseIsoDate("12/09/2026")).toThrow();
  });
});
