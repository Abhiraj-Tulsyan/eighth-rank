import { describe, expect, it } from "vitest";
import { daysBetween, dueText, localDay, longDate, shortDay } from "./days";

describe("calendar days", () => {
  it("are the learner's own: a day changes at their midnight, not at UTC's", () => {
    // Built from local times, so this holds in every time zone.
    expect(localDay(new Date(2026, 11, 11, 0, 0, 0))).toBe("2026-12-11");
    expect(localDay(new Date(2026, 11, 11, 23, 59, 59, 999))).toBe("2026-12-11");
    expect(localDay(new Date(2026, 11, 12, 0, 0, 0))).toBe("2026-12-12");
    expect(localDay(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
    expect(localDay(new Date(2027, 0, 1, 0, 1))).toBe("2027-01-01");
    expect(localDay(new Date(2028, 1, 29, 12, 0))).toBe("2028-02-29");
  });

  it("count the days between two dates across months, years and leap days", () => {
    expect(daysBetween("2026-12-11", "2026-12-11")).toBe(0);
    expect(daysBetween("2026-12-11", "2026-12-12")).toBe(1);
    expect(daysBetween("2026-12-12", "2026-12-11")).toBe(-1);
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2); // 29 February 2028
    expect(daysBetween("2027-02-28", "2027-03-01")).toBe(1);
    expect(daysBetween("2026-12-11", "2027-01-15")).toBe(35);
    // Across the change to summer time in Europe and the US (a 23-hour day): still whole days.
    expect(daysBetween("2027-03-13", "2027-03-29")).toBe(16);
  });

  it("are written as people read them (11 December 2026 is a Friday)", () => {
    expect(shortDay("2026-12-11")).toBe("Fri 11 Dec");
    expect(shortDay("2026-12-14")).toBe("Mon 14 Dec");
    expect(shortDay("2027-01-15")).toBe("Fri 15 Jan");
    expect(shortDay("2028-02-29")).toBe("Tue 29 Feb");
    expect(longDate(new Date(2026, 11, 11, 18, 30).getTime())).toBe("11 Dec 2026");
  });

  it("say when a puzzle comes back", () => {
    const today = "2026-12-11";
    expect(dueText("2026-12-11", today)).toBe("today");
    expect(dueText("2026-12-01", today)).toBe("today"); // overdue: due now
    expect(dueText("2026-12-12", today)).toBe("tomorrow");
    expect(dueText("2026-12-14", today)).toBe("in 3 days (Mon 14 Dec)");
    expect(dueText("2027-01-15", today)).toBe("in 35 days (Fri 15 Jan)");
    expect(dueText(null, today)).toBe("learned");
  });
});
