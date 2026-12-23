import { CONSTANTS } from "./constants";
import { StockTradeUtil } from "./utilities/stock-trade";

/** 13:00 Eastern, in minutes since midnight: when the regular session ends on an early-close day. */
export const EARLY_CLOSE_TIME = 780;

/** The Eastern calendar date of `time` (ms), month 1–12. */
const easternDate = (time: number) => {
  const d = StockTradeUtil.getEastCoastDate(new Date(time));
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
};

/** The Eastern date of `time` (ms) as "YYYY-MM-DD", which sorts in date order. */
export const easternDayKey = (time: number): string => {
  const { year, month, day } = easternDate(time);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

/** 0 is Sunday. */
const weekday = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).getUTCDay();

/**
 * Whether the NYSE closes at 13:00 on this Eastern date (month 1–12). The scheduled early closes:
 * - July 3, when it falls Monday to Thursday. When July 4 is a Saturday, July 3 is the holiday.
 * - The Friday after Thanksgiving (the fourth Thursday of November).
 * - December 24, when it falls Monday to Thursday. When December 25 is a Saturday, December 24 is
 *   the holiday.
 * Unscheduled full closures (a national day of mourning, a storm) come from the provider's
 * market-open check instead. An unscheduled early close isn't known here.
 */
export const isEarlyClose = (year: number, month: number, day: number): boolean => {
  const dow = weekday(year, month, day);
  const monToThu = dow >= 1 && dow <= 4;
  if (month === 7 && day === 3) return monToThu;
  if (month === 12 && day === 24) return monToThu;
  if (month === 11 && dow === 5) {
    // the fourth Thursday is between the 22nd and the 28th, so the day after is the 23rd to the 29th
    const firstThursday = 1 + ((4 - weekday(year, 11, 1) + 7) % 7);
    return day === firstThursday + 21 + 1;
  }
  return false;
};

/** When the regular session ends on this Eastern date, in minutes since midnight: 16:00, or 13:00 on an early close. */
export const sessionCloseMinute = (year: number, month: number, day: number): number =>
  isEarlyClose(year, month, day) ? EARLY_CLOSE_TIME : CONSTANTS.END_TIME;

/** {@link sessionCloseMinute} for the Eastern date of `time` (ms). */
export const sessionCloseAt = (time: number): number => {
  const { year, month, day } = easternDate(time);
  return sessionCloseMinute(year, month, day);
};

/** The minute the day's bar is read: the session's last minute (15:59, or 12:59 on an early close). */
export const dayBarMinute = (year: number, month: number, day: number): number =>
  sessionCloseMinute(year, month, day) - (CONSTANTS.END_TIME - CONSTANTS.DAY_PERIOD_TRADE_TIME);

/** {@link dayBarMinute} for the Eastern date of `time` (ms). */
export const dayBarMinuteAt = (time: number): number => {
  const { year, month, day } = easternDate(time);
  return dayBarMinute(year, month, day);
};
