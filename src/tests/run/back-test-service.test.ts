import { BackTestService } from "../../run/back-test-service";
import { BackTestMasterJob } from "../../shared/classes/back-test-master-job";
import { StockTradeUtil } from "../../shared/utilities/stock-trade";
import { ITestConfig } from "../../types/back-test-types";
import { IBackTestScreenerJob, IJob } from "../../types/data-processing-types";
import { IStockGroup } from "../../types/entity-types";
import type { Mock, Mocked } from "vitest";

type BackTestServiceWithIteration = typeof BackTestService & {
  iterateThroughCandlesAndRun(job: IJob, config: ITestConfig): void;
};

vi.mock("../../shared/classes/back-test-master-job");

describe("BackTestService", () => {
  describe("runBackTests", () => {
    let tests: IBackTestScreenerJob[];
    let mockBackTestMasterJob: Mocked<BackTestMasterJob>;
    let group: IStockGroup;
    let config: ITestConfig;

    beforeEach(() => {
      tests = [
        {
          run: vi.fn(),
          getTestResults: vi.fn(),
          getPeriod: vi.fn(),
          getVars: vi.fn(),
          getVariables: vi.fn(() => []),
          getConfigId: vi.fn(),
          getName: vi.fn(() => "Test Job"),
        },
      ];

      group = {
        id: 1,
        name: "Test Group",
        symbols: ["AAPL", "GOOGL"],
      };

      config = {
        startTime: 1622505600,
        endTime: 1622592000,
      };

      mockBackTestMasterJob = {
        getAllTestResults: vi.fn().mockReturnValue(["gainz"]),
        prepareJobs: vi.fn(),
        periods: vi.fn(() => [1]),
        run: vi.fn(),
      } as unknown as Mocked<BackTestMasterJob>;
      (BackTestMasterJob as Mock).mockImplementation(function () {
        return mockBackTestMasterJob;
      });
    });

    it("should run back tests for each job", async () => {
      await BackTestService.runBackTests(tests, group, config);

      expect(BackTestMasterJob).toHaveBeenCalledTimes(1);
      expect(mockBackTestMasterJob.prepareJobs).toHaveBeenCalledTimes(1);
      expect(mockBackTestMasterJob.getAllTestResults).toHaveBeenCalledTimes(1);
      expect(mockBackTestMasterJob.run).toHaveBeenCalled();
    });

    it("should handle errors gracefully", async () => {
      const error = new Error("Test error");
      (mockBackTestMasterJob.run as Mock).mockImplementation(() => {
        throw error;
      });

      await expect(
        BackTestService.runBackTests(tests, group, config),
      ).rejects.toThrow("Test error");
    });
  });

  describe("iterateThroughCandlesAndRun", () => {
    /** The Eastern wall-clock times a job ran at, "MM-DD HH:MM". */
    const walk = (minimumPeriod: number, from: string, to: string) => {
      const times: number[] = [];
      const job = { run: vi.fn((t: number) => times.push(t)) } as unknown as IJob;
      (BackTestService as BackTestServiceWithIteration).iterateThroughCandlesAndRun(job, {
        startTime: Date.parse(from),
        endTime: Date.parse(to),
        minimumPeriod,
      });
      const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      });
      return times.map((t) => {
        const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
        return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
      });
    };

    it("ends an early-close day at 13:00, with its DAY minute at 12:59", () => {
      // Friday November 28, 2025 closes at 13:00; Wednesday and Monday are full days
      const ran = walk(30, "2025-11-26T14:00:00.000Z", "2025-12-01T21:30:00.000Z");
      const friday = ran.filter((t) => t.startsWith("11-28"));
      expect(friday[0]).toBe("11-28 09:30");
      expect(friday.slice(-2)).toEqual(["11-28 12:30", "11-28 12:59"]);
      expect(ran.filter((t) => t.startsWith("11-26")).slice(-2)).toEqual(["11-26 15:30", "11-26 15:59"]);
      expect(ran.filter((t) => t.startsWith("12-01")).slice(-2)).toEqual(["12-01 15:30", "12-01 15:59"]);
      expect(ran.filter((t) => t.startsWith("12-01"))[0]).toBe("12-01 09:30");
    });

    it("a DAY-only walk visits each day's last minute, including an early close's", () => {
      const ran = walk(1440, "2025-11-24T14:00:00.000Z", "2025-12-02T22:00:00.000Z");
      expect(ran).toEqual([
        "11-24 15:59",
        "11-25 15:59",
        "11-26 15:59",
        "11-27 15:59", // Thanksgiving: the walk doesn't know holidays, and there are no candles
        "11-28 12:59",
        "12-01 15:59",
        "12-02 15:59",
      ]);
    });

    it("a DAY-only walk goes back to 15:59 after an early close mid-week", () => {
      // Wednesday December 24, 2025 closes at 13:00
      const ran = walk(1440, "2025-12-22T14:00:00.000Z", "2025-12-26T22:00:00.000Z");
      expect(ran).toEqual(["12-22 15:59", "12-23 15:59", "12-24 12:59", "12-25 15:59", "12-26 15:59"]);
    });

    it("normalizes the start time to the minute before computing offsets", () => {
      const computeOffsetSpy = vi
        .spyOn(StockTradeUtil, "computeOffset")
        .mockReturnValue(0);
      const startWithSeconds = Date.parse("2025-03-20T13:45:37.512Z");
      const normalizedStart = startWithSeconds - (startWithSeconds % 60000);

      const fakeJob = {
        run: vi.fn(),
      } as unknown as IJob;

      const config: ITestConfig = {
        startTime: startWithSeconds,
        endTime: startWithSeconds + 10 * 60 * 1000,
      };

      (
        BackTestService as BackTestServiceWithIteration
      ).iterateThroughCandlesAndRun(fakeJob, config);

      expect(computeOffsetSpy).toHaveBeenCalledWith(normalizedStart);
      computeOffsetSpy.mockRestore();
    });
  });
});
