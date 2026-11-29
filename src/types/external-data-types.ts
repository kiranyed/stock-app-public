export interface SchwabData {
  symbol: string;
  quote: {
    lastPrice: number;
    totalVolume: number;
    highPrice: number;
    lowPrice: number;
  };
}

export interface SchwabDataMap {
  [stockName: string]: SchwabData;
}
