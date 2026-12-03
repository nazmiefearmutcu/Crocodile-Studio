export const categories = [
  ['crypto', 'Kripto'], ['stock', 'Hisseler'], ['etf', 'ETF'], ['index', 'Endeksler'],
  ['forex', 'Döviz'], ['futures', 'Vadeliler'], ['bonds', 'Tahvil getirileri'], ['options', 'Opsiyonlar'], ['archive', 'Arşiv'],
] as const;

export type Category = (typeof categories)[number][0];
