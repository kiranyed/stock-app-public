import { CONSTANTS } from "../constants";
import { ICandle } from "../../types/back-test-types";

const { BEGIN_TIME, END_TIME } = CONSTANTS;

export class StockDataUtil {
  public static getTime(candle: ICandle) {
    const date = new Date(candle.datetime);
    return date.getHours() * CONSTANTS.MINS_IN_HOUR + date.getMinutes();
  }

  public static inBounds(candle: ICandle) {
    const date = new Date(candle.datetime);
    return (
      date.getDay() <= 5 &&
      date.getHours() * CONSTANTS.MINS_IN_HOUR + date.getMinutes() >=
        BEGIN_TIME &&
      date.getHours() * CONSTANTS.MINS_IN_HOUR + date.getMinutes() < END_TIME
    );
  }
}
