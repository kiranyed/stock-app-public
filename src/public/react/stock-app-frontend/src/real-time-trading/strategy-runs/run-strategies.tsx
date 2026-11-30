import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "primereact/button";
import {
  AutoComplete,
  AutoCompleteChangeEvent,
  AutoCompleteCompleteEvent,
} from "primereact/autocomplete";
import "./run-strategies.scss";
import { StrategyRunTable } from "./strategy-run-table";
import { IStrategyRun, ITransaction, NameIdPair } from "../../shared/types";
import { StockAppAPI } from "../../shared/utilities/stock-app-api";
import React from "react";

function getIdArr(strategies: IStrategyRun[]) {
  return strategies.map((strat) => strat.id);
}

function splitByRunId(
  transactions: ITransaction[],
): Record<number, ITransaction[]> {
  return transactions.reduce(
    (acc: Record<number, ITransaction[]>, transaction) => {
      const { runId } = transaction;
      if (!acc[runId]) acc[runId] = [];
      acc[runId].push(transaction);
      return acc;
    },
    {},
  );
}

const RunStrategiesPage: React.FC = () => {
  const lastTradePingTime = useRef(0);
  const currentRunsRef = useRef<IStrategyRun[]>([]);

  const [runError, setRunError] = useState("");
  const [currentRuns, setCurrentRuns] = useState<IStrategyRun[]>(
    [],
  );
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  //const [prevRuns, setPrevRuns] = useState<unknown[]>([]);
  const [filteredGroupNameIdPairs, setFilteredGroupNameIdPairs] = useState<
    NameIdPair[]
  >([]);
  const [selectedGroup, setSelectedGroup] = useState<NameIdPair>({
    name: "",
    id: 0,
  });
  const [stockGroupNameIdPairs, setStockGroupNameIdPairs] = useState<
    NameIdPair[]
  >([]);
  const [strategyNameIdPairs, setStrategyNameIdPairs] = useState<NameIdPair[]>(
    [],
  );
  const [filteredNameIdPairs, setFilteredNameIdPairs] = useState<NameIdPair[]>(
    [],
  );
  const [strategyNames, setStrategyNames] = useState<NameIdPair[]>([]);
  const [closedTrades, setClosedTrades] = useState<
    Record<string | number, ITransaction[]>
  >({ 0: [] });

  const changeStrategyNames = (e: AutoCompleteChangeEvent) =>
    setStrategyNames(e.value);
  const changeGroupName = (e: AutoCompleteChangeEvent) =>
    setSelectedGroup(e.target.value);
  const toggleAlerts = () => setAlertsEnabled((prev) => !prev);

  const searchNames = (event: AutoCompleteCompleteEvent) => {
    setTimeout(() => {
      const results = strategyNameIdPairs.filter((pair) =>
        pair.name.toLowerCase().startsWith(event.query.toLowerCase()),
      );
      setFilteredNameIdPairs(results);
    }, 200);
  };

  const searchGroups = (event: AutoCompleteCompleteEvent) => {
    setTimeout(() => {
      const results = stockGroupNameIdPairs.filter((pair) =>
        pair.name.toLowerCase().startsWith(event.query.toLowerCase()),
      );
      setFilteredGroupNameIdPairs(results);
    }, 200);
  };

  const removeRun = (id: number) => {
    setCurrentRuns((prev) => prev.filter((run) => run.id !== id));
    setClosedTrades((prev) => {
      const { [id]: _, ...rest } = prev;
      void _;
      return rest;
    });
  };

  const appendClosedTrades = useCallback(
    (transactions: ITransaction[]) => {
      const split = splitByRunId(transactions);
      setClosedTrades((state) => {
        const newState: Record<string, ITransaction[]> = { ...state };
        for (const [key, value] of Object.entries(split)) {
          newState[key] = state[key] ? [...state[key], ...value] : value;
        }
        return newState;
      });
    },
    [],
  );

  const validateRun = () => {
    let errorText = "";
    if (strategyNames.length === 0 || !selectedGroup) {
      errorText = "Please select at least one strategy and a group";
    } else {
      for (const sim of strategyNames) {
        if (
          currentRuns.findIndex((run) => run.id === sim.id) > -1
        ) {
          errorText = `${sim.name} already has a running strategy run.`;
          break;
        }
      }
    }
    return errorText;
  };

  const startStrategyRuns = () => {
    const error = validateRun();
    if (error) {
      setRunError(error);
      return;
    }
    StockAppAPI.startStrategyRuns(
      strategyNames.map((s) => s.id),
      selectedGroup.id,
      alertsEnabled,
    )
      .then((resp) => {
        console.log("success starting strategy runs");
        setRunError("");
        setCurrentRuns((state) => [
          ...state,
          ...resp.runs.map(
            (run: { id: number; strategy_id: number; start_time: string }) => ({
              id: run.id,
              strategyName:
                strategyNameIdPairs.find((pair) => pair.id === run.strategy_id)
                  ?.name || "",
              groupName: selectedGroup.name,
              startTime: run.start_time,
            }),
          ),
        ]);
        setStrategyNames([]);
        getClosedTrades(0);
      })
      .catch((err) => {
        setRunError(err.response?.data?.message);
        console.log("Error:", err.response?.data?.message);
      });
  };

  const getClosedTrades = useCallback(
    (pingTime: number, runIds?: number[]) => {
      const ids = runIds ?? getIdArr(currentRunsRef.current);
      if (!ids.length) return;
      return StockAppAPI.getClosedTrades(ids, pingTime)
        .then((data) => {
          appendClosedTrades(data.transactions);
        })
        .catch(console.log);
    },
    [appendClosedTrades],
  );

  useEffect(() => {
    currentRunsRef.current = currentRuns;
  }, [currentRuns]);

  const refreshClosedTrades = () => {
    const lastPing = lastTradePingTime.current;
    lastTradePingTime.current = Date.now();
    return getClosedTrades(lastPing);
  };

  useEffect(() => {
    StockAppAPI.getAllStrategyNames().then(setStrategyNameIdPairs);
    StockAppAPI.getAllStockGroupNames().then(setStockGroupNameIdPairs);

    StockAppAPI.getCurrentStrategyRuns()
      .then((runs) => {
        if (runs.length > 0) setCurrentRuns(runs);
        if (runs.length > 0) {
          const lastPing = lastTradePingTime.current;
          lastTradePingTime.current = Date.now();
          getClosedTrades(lastPing, getIdArr(runs));
        }
      })
      .catch((err) => console.log(err.response?.data?.message));
  }, [getClosedTrades]);

  return (
    <div className="run-strategies-page">
      <h2 className="section-header">Strategy runs</h2>

      <div className="card">
        <div className="form-grid">
          <AutoComplete
            field="name"
            multiple
            completeMethod={searchNames}
            suggestions={filteredNameIdPairs}
            placeholder="Strategy Name"
            value={strategyNames}
            onChange={changeStrategyNames}
            className="w-full"
          />
          <AutoComplete
            field="name"
            completeMethod={searchGroups}
            suggestions={filteredGroupNameIdPairs}
            placeholder="Stock Group Name"
            value={selectedGroup}
            onChange={changeGroupName}
            className="w-full"
          />
          <label className="notify-toggle">
            <input
              type="checkbox"
              checked={alertsEnabled}
              onChange={toggleAlerts}
            />
            <span>Send entry and exit alerts</span>
          </label>
          {runError && <p className="error-text">{runError}</p>}
          <Button
            label="Start strategy runs"
            icon="pi pi-play"
            className="p-button-success"
            onClick={startStrategyRuns}
          />
        </div>

        {currentRuns.map((run) => (
          <StrategyRunTable
            key={run.id}
            id={run.id}
            strategyName={run.strategyName}
            groupName={run.groupName}
            removeRun={removeRun}
            transactions={closedTrades[run.id]}
          />
        ))}
      </div>

      <div className="actions">
        <Button
          label="Refresh closed trades"
          icon="pi pi-sync"
          className="p-button-secondary"
          onClick={refreshClosedTrades}
        />
      </div>

    </div>
  );
};

export default RunStrategiesPage;
