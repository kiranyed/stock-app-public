import { EASTERN, zonedTime } from "../../providers/candles";
import {
  EARLY_CLOSE_TIME,
  dayBarMinute,
  dayBarMinuteAt,
  isEarlyClose,
  sessionCloseAt,
  sessionCloseMinute,
} from "../../shared/market-calendar";

const parse = (date: string) => date.split("-").map(Number) as [number, number, number];
const early = (date: string) => isEarlyClose(...parse(date));
const etTime = (date: string, hhmm: string) => {
  const [year, month, day] = parse(date);
  const [hour, minute] = hhmm.split(":").map(Number);
  return zonedTime({ year, month, day, hour, minute }, EASTERN);
};

describe("market calendar", () => {
  // the NYSE's published 13:00 closes
  it.each([
    "2018-07-03", "2018-11-23", "2018-12-24",
    "2019-07-03", "2019-11-29", "2019-12-24",
    "2020-11-27", "2020-12-24",
    "2021-11-26",
    "2022-11-25",
    "2023-07-03", "2023-11-24",
    "2024-07-03", "2024-11-29", "2024-12-24",
    "2025-07-03", "2025-11-28", "2025-12-24",
    "2026-11-27", "2026-12-24",
  ])("%s closes at 13:00", (date) => {
    expect(early(date)).toBe(true);
    expect(sessionCloseMinute(...parse(date))).toBe(EARLY_CLOSE_TIME);
    expect(dayBarMinute(...parse(date))).toBe(12 * 60 + 59);
  });

  it.each([
    ["2020-07-03", "a Friday: the observed Independence Day holiday"],
    ["2020-07-02", "the Thursday before that holiday"],
    ["2026-07-03", "a Friday holiday again"],
    ["2021-12-24", "a Friday: the observed Christmas holiday"],
    ["2022-07-01", "the Friday before a Monday July 4"],
    ["2026-11-26", "Thanksgiving itself"],
    ["2026-11-20", "a Friday a week before"],
    ["2025-11-21", "a Friday in the same week range"],
    ["2026-12-23", "the day before Christmas Eve"],
    ["2026-12-31", "New Year's Eve"],
    ["2025-06-23", "an ordinary day"],
  ])("%s is a full day (%s)", (date) => {
    expect(early(date)).toBe(false);
    expect(sessionCloseMinute(...parse(date))).toBe(16 * 60);
    expect(dayBarMinute(...parse(date))).toBe(15 * 60 + 59);
  });

  it("finds Thanksgiving whatever weekday November starts on", () => {
    // November 1 on each weekday: Thanksgiving is the 28th down to the 22nd
    const dayAfter: Record<number, string> = {
      2018: "2018-11-23", 2019: "2019-11-29", 2020: "2020-11-27", 2021: "2021-11-26",
      2022: "2022-11-25", 2023: "2023-11-24", 2024: "2024-11-29",
    };
    for (const [year, date] of Object.entries(dayAfter)) {
      const fridays = Array.from({ length: 30 }, (_, i) => `${year}-11-${String(i + 1).padStart(2, "0")}`).filter(early);
      expect(fridays).toEqual([date]);
    }
  });

  it("goes by the Eastern date of a time, not the UTC one", () => {
    // 20:00 Eastern on December 24 is already December 25 in UTC
    expect(sessionCloseAt(etTime("2026-12-24", "20:00"))).toBe(EARLY_CLOSE_TIME);
    expect(sessionCloseAt(etTime("2026-12-24", "00:30"))).toBe(EARLY_CLOSE_TIME);
    expect(sessionCloseAt(etTime("2026-12-23", "23:30"))).toBe(16 * 60);
    expect(dayBarMinuteAt(etTime("2025-07-03", "09:30"))).toBe(12 * 60 + 59);
    expect(dayBarMinuteAt(etTime("2025-07-02", "09:30"))).toBe(15 * 60 + 59);
  });
});
