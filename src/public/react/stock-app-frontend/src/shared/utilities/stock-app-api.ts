import axios, { AxiosResponse } from "axios";
import {
  IAppSettings,
  IProviderSwitch,
  IFilter,
  IStrategy,
  IUser,
  IUserToken,
  IVariableDefinition,
  ISchwabStatus,
} from "../types";
import { Nullable } from "primereact/ts-helpers";

export class StockAppAPI {
  public static runBackTests(
    strategyIds: number[],
    startDate: number | undefined,
    endDate: number | undefined,
    groupId: number,
    stored: boolean,
  ) {
    const str = strategyIds.reduce(
      (prev, cur, idx) =>
        idx === 0 ? prev + cur : prev + "&strategyId=" + cur,
      "?strategyId=",
    );
    return this.request(
      `api/run/back-test${str}&startTime=${startDate}&endTime=${endDate}&groupId=${groupId}&stored=${stored}`,
      "patch",
    );
  }

  public static getBacktestResults(groupId: number, strategyIds?: number[]) {
    const strategyQuery = strategyIds?.length
      ? strategyIds.map((id) => `&strategyId=${id}`).join("")
      : "";
    return this.request(
      `api/run/back-test-results?groupId=${groupId}${strategyQuery}`,
      "get",
    );
  }

  public static logout(): Promise<AxiosResponse> {
    return this.request(`api/logout`, "delete");
  }

  public static register(credentials: IUser): Promise<AxiosResponse> {
    return this.request(
      `user/register`,
      "post",
      credentials,
    );
  }
  public static login(username: string, password: string): Promise<IUserToken> {
    return this.request(`/user/login`, "post", {
      username,
      password,
    });
  }

  public static createStrategy(strat: IStrategy) {
    return this.request(`api/strategy`, "post", strat);
  }

  /* not sure whether I should make getData a post request */
  public static getData(
    scenarioFilters: IFilter[],
    dataFilters: IFilter[],
    period: number,
    startDate: Nullable<Date>,
    endDate: Nullable<Date>,
    groupId: number,
  ) {
    return this.request(
      `api/analysis/get-data`,
      "post",
      {
        scenarioFilters,
        dataFilters,
        period,
        startTime: startDate?.getTime(),
        endTime: endDate?.getTime(),
        groupId,
      },
    );
  }

  public static checkVariables(
    variables: IVariableDefinition[],
    groupId: number,
    startDate?: Nullable<Date>,
    endDate?: Nullable<Date>,
  ) {
    return this.request(
      `api/analysis/check-variables`,
      "post",
      {
        variables,
        groupId,
        startTime: startDate?.getTime(),
        endTime: endDate?.getTime(),
      },
    );
  }

  public static getClosedTrades(
    runIds: number[],
    pingTime: number,
  ) {
    let str = "runId=";
    for (let i = 0; i < runIds.length; i++) {
      if (i < runIds.length - 1) {
        str += runIds[i] + "&runId=";
      } else {
        str += runIds[i];
      }
    }
    return this.request(
      `api/transaction/closed-trades?${str}&pingTime=${pingTime}`,
      "get",
    );
  }

  /** @deprecated Use getClosedTrades; retained for older frontend callers. */
  public static getSimulationsTransactions(runIds: number[], pingTime: number) {
    const str = runIds.map((id) => `runId=${id}`).join("&");
    return this.request(`api/transaction/simulation?${str}&pingTime=${pingTime}`, "get");
  }

  public static getClosedTradesForRun(runId: number, pingTime: number) {
    return this.request(
      `api/transaction/closed-trades?runId=${runId}&pingTime=${pingTime}`,
      "get",
    );
  }

  public static startStrategyRun(strategyId: number, groupId: number) {
    return this.request(
      `api/run/strategy-runs?strategyId=${strategyId}&groupId=${groupId}&test=true`,
      "patch",
    );
  }

  public static startStrategyRuns(
    stratIds: number[],
    groupId: number,
    notify = false,
  ) {
    let str;
    if (stratIds.length > 1) {
      str = stratIds.reduce(
        (prev, cur, idx) =>
          idx === 0 ? prev + cur + "&strategyId=" : prev + "&strategyId=" + cur,
        "?strategyId=",
      );
    } else {
      str = "?strategyId=" + stratIds[0];
    }
    return this.request(
      `api/run/strategy-runs${str}&groupId=${groupId}${notify ? "&alerts=true" : ""}`,
      "patch",
    );
  }

  /** @deprecated Use startStrategyRuns; retained for older frontend callers. */
  public static runSimulations(strategyIds: number[], groupId: number, alerts = false) {
    const strategyQuery = strategyIds.map((id) => `strategyId=${id}`).join("&");
    return this.request(
      `api/run/simulation?${strategyQuery}&groupId=${groupId}${alerts ? "&notify=true" : ""}`,
      "patch",
    );
  }

  public static getCurrentStrategyRuns() {
    return this.request(
      `api/run/current-strategy-runs`,
      "get",
    );
  }

  /** @deprecated Use getCurrentStrategyRuns. */
  public static getCurrentRunningSimulations() {
    return this.request("api/run/current-simulations", "get");
  }

  public static getAllStrategyNames() {
    return this.request(`api/strategy/names`, "get");
  }

  public static getStrategy(name: string) {
    return this.request(
      `api/strategy/getByName?name=${name}`,
      "get",
    ).then((data) => data.strategy);
  }

  public static saveStrategy(strategy: IStrategy) {
    return this.request(
      `api/strategy/${strategy.id}`,
      "put",
      strategy,
    );
  }

  public static pauseStrategyRun(id: number) {
    return this.request(
      `api/run/pause-strategy-run`,
      "patch",
      { id },
    );
  }

  public static resumeStrategyRun(id: number) {
    return this.request(
      `api/run/resume-strategy-run`,
      "patch",
      { id },
    );
  }

  public static endStrategyRun(id: number) {
    return this.request(
      `api/run/end-strategy-run`,
      "patch",
      { id },
    );
  }

  /** @deprecated Use the strategy-run action methods. */
  public static pauseSimulation(id: number) { return this.request("api/run/pause-simulation", "patch", { id }); }
  /** @deprecated Use the strategy-run action methods. */
  public static resumeSimulation(id: number) { return this.request("api/run/resume-simulation", "patch", { id }); }
  /** @deprecated Use the strategy-run action methods. */
  public static endSimulation(id: number) { return this.request("api/run/end-simulation", "patch", { id }); }

  public static getAllStrategies() {
    return this.request(
      `api/strategy/all`,
      "get",
    ).then((data) => data.strategies);
  }

  public static deleteStrategy(id: number) {
    return this.request(
      `api/strategy/${id}`,
      "delete",
    );
  }

  public static deleteStrategies(ids: number[]) {
    const str = ids.reduce(
      (prev, cur, idx) => (idx === 0 ? prev + cur : prev + "&id=" + cur),
      "?id=",
    );
    return this.request(
      `api/strategy${str}`,
      "delete",
    );
  }

  public static getAllStockGroupNames() {
    return this.request(`api/group/names`, "get");
  }

  public static getAllStockGroups() {
    return this.request(`api/group/all`, "get");
  }

  public static createStockGroup(name: string, symbols: string[]) {
    return this.request(`api/group`, "post", {
      name,
      symbols,
    });
  }

  public static saveStockGroup(name: string, symbols: string[], id: number) {
    return this.request(`api/group/${id}`, "put", {
      name,
      symbols,
      id,
    });
  }

  public static deleteGroup(id: number) {
    return this.request(`api/group/${id}`, "delete");
  }

  public static deleteGroups(ids: number[]) {
    const str = ids.reduce(
      (prev, cur, idx) => (idx === 0 ? prev + cur : prev + "&id=" + cur),
      "?id=",
    );
    return this.request(`api/group${str}`, "delete");
  }

  public static getSimulationRuns(sims: number[]) {
    const str = sims.reduce(
      (prev, cur, idx) => (idx === 0 ? prev + cur : prev + "&id=" + cur),
      "?id=",
    );
    return this.request(
      `api/run/get-runs${str}`,
      "get",
    );
  }

  /** The install's data provider, alert channels and back-test settings (read only). */
  public static getSettings(): Promise<IAppSettings> {
    return this.request("api/settings", "get");
  }

  /** Admin only. 409 while any live run is active or paused. */
  public static switchProvider(provider: string): Promise<IProviderSwitch> {
    return this.request("api/settings/market-data", "put", { provider });
  }

  public static getSchwabStatus(): Promise<ISchwabStatus> {
    return this.request("api/schwab/status", "get");
  }

  public static getSchwabAuthorizeUrl(): Promise<{ url: string }> {
    return this.request("api/schwab/authorize-url", "get");
  }

  /** `url`: the address Schwab redirected the browser to after login. */
  public static schwabSignIn(url: string): Promise<ISchwabStatus> {
    return this.request("api/schwab/sign-in", "post", { url });
  }

  private static request(url: string, method: string, data?: unknown) {
    const str = localStorage.getItem("token");
    const headers = {
      "Content-Type": "application/json",
      "x-access-token": "",
    };
    if (str) {
      headers["x-access-token"] = JSON.parse(str).token;
    }
    const methods = ["get", "post", "delete", "patch", "put"];
    if (methods.indexOf(method) === -1) {
      throw Error("Invalid method type");
    }
    return axios({ method: method, url, data, headers })
      .then((resp) => {
        return resp.data;
      })
      .catch((err) => {
        if (err.response) {
          if (err.response.status === 401) {
            if (
              localStorage.getItem("token") &&
              err.response.data.message === "Token expired"
            ) {
              alert("Token expired, please log in again");
            }
            if (err?.request?.responseURL?.includes("/api/")) {
              localStorage.setItem("token", "");
              window.location.assign("/"); // refresh page
            }
          }
        } else {
          //alert(err);
        }
        return Promise.reject(err);
      });
  }

}
