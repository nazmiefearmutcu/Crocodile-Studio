import { localDateInput, seconds, type Interval, type Mode, type TechnicalCondition, type AlertField, type AlertOperator } from './data';

export type RuleGroup = { match: 'all' | 'any'; conditions: TechnicalCondition[] };
export type StrategyNumbers = {
  initialCapital: number; allocationPct: number; feePct: number; slippagePct: number;
  stopPct: number; takePct: number; maxBars: number;
};
export type StrategySettings = StrategyNumbers & { closeAtEnd: boolean; entry: RuleGroup; exit: RuleGroup };
export type StrategyQuery = {
  mode: Mode; symbol: string; interval: Interval; start: number; end: number; splitAt: number | null; settings: StrategySettings;
};
export type CurvePoint = { time: number; equity: number; benchmark: number; drawdownPct: number };
export type Trade = {
  entryTime: number; entrySignalTime: number; exitTime: number; exitSignalTime: number | null;
  entryPrice: number; exitPrice: number; quantity: number; entryFee: number; exitFee: number;
  pnl: number; returnPct: number; barsHeld: number; reason: 'rule' | 'stop' | 'target' | 'time' | 'end';
};
export type OpenPosition = {
  entryTime: number; entrySignalTime: number; entryPrice: number; quantity: number; entryFee: number; unrealizedPnl: number;
};
export type Metrics = {
  initialCapital: number; finalEquity: number; netReturnPct: number; benchmarkReturnPct: number; maxDrawdownPct: number;
  closedTrades: number; winRatePct: number | null; profitFactor: number | null;
  avgWin?: number | null; avgLoss?: number | null; expectancy?: number | null; expectancyPct?: number | null;
  maxConsecutiveLosses?: number; sharpeRatio?: number | null;
  fees: number; realizedPnl: number;
  exposurePct: number; ambiguousBars: number; unavailableSignals: number;
};
export type StrategyRun = {
  label: 'single' | 'research' | 'validation'; start: number; end: number; bars: number; firstAt: number;
  lastAt: number; missingBars: number | null;
  result: { metrics: Metrics; curve: CurvePoint[]; trades: Trade[]; openPosition: OpenPosition | null };
};
export type StrategyReport = {
  scope: { mode: Mode; symbol: string; interval: Interval; source: string | null; currency: string | null;
    start: number; end: number; splitAt: number | null; bars: number; warmupBars: number; rejectedBars: number; dataSha256: string };
  runs: StrategyRun[];
};
export type DraftCondition = { field: AlertField; operator: AlertOperator; target: string; kind: 'number' | 'study' };
export type DraftGroup = { match: 'all' | 'any'; conditions: DraftCondition[] };
export type Preset = 'average' | 'rsi' | 'breakout' | 'custom';

export const defaults = { initialCapital: '10000', allocationPct: '100', feePct: '0.10', slippagePct: '0.05', stopPct: '0', takePct: '0', maxBars: '0' };
export const runNames = { single: 'Tüm dönem', research: 'Araştırma', validation: 'Doğrulama' };
export const reasonNames = { rule: 'Çıkış kuralı', stop: 'Zarar durdur', target: 'Kâr al', time: 'Bar sınırı', end: 'Dönem sonu' };

function group(field: AlertField, operator: AlertOperator, target: string, kind: DraftCondition['kind']): DraftGroup {
  return { match: 'all', conditions: [{ field, operator, target, kind }] };
}

export function presetRules(preset: Exclude<Preset, 'custom'>) {
  if (preset === 'rsi') {
    return { entry: group('rsi14', 'cross-up', '30', 'number'), exit: group('rsi14', 'cross-down', '70', 'number') };
  }
  if (preset === 'breakout') {
    return { entry: group('close', 'cross-up', 'upper', 'study'), exit: group('close', 'cross-down', 'lower', 'study') };
  }
  return { entry: group('ema20', 'cross-up', 'sma50', 'study'), exit: group('ema20', 'cross-down', 'sma50', 'study') };
}

export function serializeRules(group: DraftGroup): RuleGroup {
  return { match: group.match, conditions: group.conditions.map(condition => ({
    field: condition.field, operator: condition.operator,
    target: condition.kind === 'study' ? condition.target as AlertField : condition.target.trim() ? Number(condition.target) : Number.NaN,
  })) };
}

export function recentPeriod(interval: Interval, bars?: number) {
  const size = seconds[interval];
  const offset = interval === '1w' ? 4 * 86400 : 0;
  const end = Math.floor((Date.now() / 1000 - offset) / size) * size + offset;
  const start = Math.max(offset, end - (bars ?? Math.min(3000, Math.floor(63072000 / size))) * size);
  const split = start + Math.floor((end - start) * .7 / size) * size;
  const precise = interval === '1s';
  return { start: localDateInput(start, precise), end: localDateInput(end, precise), split: localDateInput(split, precise) };
}
