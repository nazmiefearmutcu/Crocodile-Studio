/** Generic lower-bound index (first position where keyOf(item) >= target). */
export function lowerBound<T>(items: readonly T[], target: number, keyOf: (item: T) => number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (keyOf(items[mid]) < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Exact time lookup in an ascending-time series; returns -1 when not present. */
export function findByTime<T extends { time: number }>(items: readonly T[], time: number): number {
  const index = lowerBound(items, time, item => item.time);
  return index < items.length && items[index].time === time ? index : -1;
}

/** Optional exact time lookup returning undefined when items or time are absent. */
export function findBarIndex<T extends { time: number }>(
  items: readonly T[] | undefined,
  time: number | undefined,
): number | undefined {
  if (!items || time === undefined) return undefined;
  const index = findByTime(items, time);
  return index >= 0 ? index : undefined;
}
