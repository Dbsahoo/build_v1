export const defaultConfig = () => ({
  capital: 1_000_000,
  riskPerTradePct: 1.0,
  maxPositions: 5,
  maxPositionPct: 20,
  maxSectorPositions: 2,
  maxTotalExposurePct: 80,
  minMedianTurnover: 5e7, // Rs 5 crore/day
  minRR: 1.5,
  maxRSI: 80,
  historyDays: 400,
  strong: 85, watch: 75, observe: 60, // proposed thresholds, not validated probabilities
  maxChaseATR: 0.5,
  benchmarks: { regimePrimary: "NIFTY 50", regimeSecondary: "NIFTY 500", rs: "NIFTY 200" },
});
