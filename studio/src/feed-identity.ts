export type FeedIdentity = {
  id: string;
  provider: string;
  scope: string;
  transport: 'stream' | 'poll' | 'archive';
  session: 'continuous' | 'regular' | 'extended' | 'overnight' | 'unknown';
  adjustment: 'raw' | 'split_adjusted' | 'unknown';
};

export const binanceSpot: FeedIdentity = {
  id: 'binance:spot', provider: 'binance', scope: 'spot', transport: 'stream', session: 'continuous', adjustment: 'raw',
};

export function sameFeed(left?: FeedIdentity | null, right?: FeedIdentity | null) {
  return !!left && !!right && left.id === right.id && left.provider === right.provider &&
    left.scope === right.scope && left.session === right.session && left.adjustment === right.adjustment;
}

export function feedLabel(feed?: FeedIdentity | null) {
  if (feed?.id === 'binance:spot') return 'Binance Spot';
  if (feed?.provider === 'yahoo_chart') return 'Yahoo Chart';
  if (feed?.provider === 'alpaca') return `Alpaca ${feed.scope.toUpperCase()}`;
  return undefined;
}
