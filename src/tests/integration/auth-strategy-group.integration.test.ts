import * as supertest from "supertest";
import * as dotenv from "dotenv";
import { HttpStatusCode } from "axios";
import { PeriodType } from "../../shared/constants";
import { IStrategy } from "../../types/strategy-types";
import { IStockGroup } from "../../types/entity-types";
import StrategyRepository from "../../shared/services/repos/strategy-repository";
import StockGroupRepository from "../../shared/services/repos/stock-group-repository";
import { SchwabAuth } from "../../providers/schwab/schwab-auth";
import { DatabaseAPI } from "../../shared/services/db-api";
import AppServer from "../../startup/app-server";
import { allowSignUps } from "./sign-up";

allowSignUps();

const GET = "get";
const POST = "post";
const DELETE = "delete";

describe("Integration - Auth/Strategy/Group", () => {
  let agent: ReturnType<typeof supertest.agent>;
  let userToken = "";
  let userId = -1;

  const username = `integrationuser${Date.now()}`;
  const password = "Passw0rd9";

  const strategy1: IStrategy = {
    description: "",
    id: -1,
    period: PeriodType.DAY,
    name: "testStrat1",
    screeners: [
      {
        buySellFilters: {
          enter: {
            connectors: [],
            filters: [
              {
                varName: "percentchange",
                operator: ">",
                compareVal: "7",
                timeAgo: "2",
              },
            ],
          },
          exit: {
            connectors: [],
            filters: [
              {
                varName: "percentchange",
                operator: "<",
                compareVal: "-5",
                timeAgo: "2",
              },
            ],
          },
        },
      },
    ],
  };

  const strategy2: IStrategy = {
    description: "",
    id: -1,
    period: PeriodType.THIRTY_MINUTES,
    name: "testStrat2",
    screeners: [
      {
        buySellFilters: {
          enter: {
            connectors: [],
            filters: [
              {
                varName: "percentchange",
                operator: ">",
                compareVal: "0.8",
                timeAgo: "2",
              },
            ],
          },
          exit: {
            connectors: [],
            filters: [
              {
                varName: "percentchange",
                operator: "<",
                compareVal: "-0.3",
                timeAgo: "1",
              },
            ],
          },
        },
      },
    ],
  };

  const group: IStockGroup = {
    name: Math.random().toString(36).slice(2),
    symbols: ["AAPL", "MSFT", "AMZN", "GOOGL", "META", "NVDA", "TSLA"],
    id: -1,
  };

  const group2: IStockGroup = {
    name: Math.random().toString(36).slice(2),
    symbols: ["META"],
    id: -1,
  };

  const request = (url: string, method: string, payload?: string | object) => {
    switch (method) {
      case GET:
        return agent.get(url).set("x-access-token", userToken);
      case POST:
        return agent.post(url).set("x-access-token", userToken).send(payload);
      case DELETE:
        return agent.delete(url).set("x-access-token", userToken);
      default:
        return agent.get(url).set("x-access-token", userToken);
    }
  };

  beforeAll(async () => {
    dotenv.config();
    const appServer = new AppServer();
    agent = supertest.agent(appServer.getExpressInstance());
    await SchwabAuth.initialize();
    await DatabaseAPI.createConnection();
    await DatabaseAPI.startTransaction();
  }, 60000);

  it("registers and logs in", async () => {
    const res = await agent.post("/user/register").send({ username, password });
    expect(res.status).toBe(HttpStatusCode.Ok);
    expect(res.body.id).toBeTruthy();
    userId = res.body.id;

    const login = await agent.post("/user/login").send({ username, password });
    expect(login.status).toBe(HttpStatusCode.Ok);
    expect(login.body.token).toBeTruthy();
    userToken = login.body.token;
  });

  it("creates strategies and groups", async () => {
    const strat1Resp = await request("/api/strategy", POST, strategy1);
    strategy1.id = strat1Resp.body.id;
    const [stored1] = await StrategyRepository.getByName(
      [strategy1.name],
      userId,
    );
    expect(stored1).toBeTruthy();

    const strat2Resp = await request("/api/strategy", POST, strategy2);
    strategy2.id = strat2Resp.body.id;
    const [stored2] = await StrategyRepository.getByName(
      [strategy2.name],
      userId,
    );
    expect(stored2).toBeTruthy();

    const grpResp = await request("/api/group", POST, group);
    group.id = grpResp.body.id;
    const [storedGrp] = await StockGroupRepository.getGroupById(group.id);
    expect(storedGrp).toBeTruthy();

    const grpResp2 = await request("/api/group", POST, group2);
    group2.id = grpResp2.body.id;
    const [storedGrp2] = await StockGroupRepository.getGroupById(group2.id);
    expect(storedGrp2).toBeTruthy();
  });

  it("deletes strategy and group", async () => {
    const [strat] = await StrategyRepository.getByName(
      [strategy1.name],
      userId,
    );
    expect(strat).toBeTruthy();
    await request("/api/strategy/" + strat.id, DELETE);
    const remainingStrats = await StrategyRepository.getByName(
      [strategy1.name],
      userId,
    );
    expect(remainingStrats.length).toBe(0);

    const [grp] = await StockGroupRepository.getGroupById(group.id);
    expect(grp).toBeTruthy();
    await request("/api/group/" + group.id, DELETE);
    const remainingGroups = await StockGroupRepository.getGroupById(group.id);
    expect(remainingGroups.length).toBe(0);
  });

  afterAll(async () => {
    try {
      await DatabaseAPI.rollbackTransaction();
    } finally {
      await DatabaseAPI.closeConnection();
    }
  });
});
