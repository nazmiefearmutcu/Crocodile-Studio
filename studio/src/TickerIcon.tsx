const CRYPTO_COLORS: Record<string, [string, string]> = {
  BTC: ['#f7931a', '#fff'],
  ETH: ['#627eea', '#fff'],
  SOL: ['#14f195', '#0a1926'],
  BNB: ['#f3ba2f', '#141923'],
  XRP: ['#23292f', '#85f0d4'],
  DOGE: ['#c2a633', '#141923'],
  ADA: ['#2a71d0', '#fff'],
  AVAX: ['#e84142', '#fff'],
  LINK: ['#2a5ada', '#fff'],
  SUI: ['#4da2ff', '#fff'],
  TRX: ['#eb0029', '#fff'],
  BCH: ['#0ac18e', '#fff'],
  LTC: ['#345d9d', '#fff'],
  UNI: ['#ff007a', '#fff'],
  DOT: ['#e6007a', '#fff'],
  ATOM: ['#5b618a', '#fff'],
  USDT: ['#26a17b', '#fff'],
  USDC: ['#2775ca', '#fff'],
  TON: ['#0098ea', '#fff'],
  NEAR: ['#202c3d', '#85f0d4'],
  APT: ['#1f3044', '#a7f5e1'],
  ARB: ['#28a0f0', '#fff'],
  OP: ['#ff0420', '#fff'],
  PEPE: ['#3a913f', '#fff'],
  SHIB: ['#ffa409', '#141923'],
  XLM: ['#2b3e56', '#d8ebff'],
};

const BRAND_COLORS: Record<string, [string, string]> = {
  NVDA: ['#76b900', '#0b1421'],
  AAPL: ['#32445a', '#f2f6fc'],
  MSFT: ['#0078d4', '#fff'],
  TSLA: ['#cc2027', '#fff'],
  AMZN: ['#232f3e', '#ff9900'],
  GOOGL: ['#3367d6', '#fff'],
  GOOG: ['#3367d6', '#fff'],
  META: ['#0668e1', '#fff'],
  AMD: ['#1a2534', '#7ce7c7'],
  NFLX: ['#b81d24', '#fff'],
  PLTR: ['#1b2a3c', '#9eead5'],
  COIN: ['#0052ff', '#fff'],
  MSTR: ['#d9232a', '#fff'],
  SPY: ['#184a70', '#85f0d4'],
  QQQ: ['#0068b5', '#fff'],
  THYAO: ['#c8102e', '#fff'],
  ASELS: ['#00549f', '#fff'],
  AKBNK: ['#d71920', '#fff'],
  GARAN: ['#00843d', '#fff'],
  TUPRS: ['#d4232a', '#fff'],
  EREGL: ['#1e4c8a', '#fff'],
  KCHOL: ['#1d3f72', '#f7b538'],
  BIMAS: ['#154a96', '#fff'],
  SAHOL: ['#17365d', '#93d5ff'],
  VOD: ['#c60000', '#fff'],
  '7203': ['#d71920', '#fff'],
  SAP: ['#008fd3', '#fff'],
  XAU: ['#d4a438', '#141923'],
  GC: ['#d4a438', '#141923'],
  SI: ['#9fb0c5', '#141923'],
  CL: ['#2b3a4a', '#e8c47a'],
};

const PALETTE: Array<[string, string]> = [
  ['#24527a', '#ecf5ff'],
  ['#215a53', '#b8faea'],
  ['#4e3e7a', '#ede6ff'],
  ['#6a4152', '#ffe0eb'],
  ['#5f4b28', '#ffebbf'],
  ['#2d4d6b', '#cfe7ff'],
];

export function extractTickerCode(symbol: string): string {
  const withoutSource = symbol.slice(symbol.lastIndexOf(':') + 1);
  const withoutExchange = withoutSource.replace(/@[^@]+$/, '').replace(/\.(IS|L|T|DE|HK|TO|AX|SI)$/i, '');
  if (symbol.startsWith('binance:')) {
    return withoutExchange.replace(/(USDT|USDC|BUSD|FDUSD|BTC|ETH)$/i, '') || withoutExchange;
  }
  return withoutExchange.replace(/^(\^)/, '').replace(/(=X|=F)$/i, '') || withoutExchange;
}

function hashPalette(code: string): [string, string] {
  let hash = 0;
  for (let i = 0; i < code.length; i++) hash = (hash * 31 + code.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

function emblemGlyph(code: string, kind: string | undefined, fg: string) {
  if (code === 'BTC') {
    return <path d="M12.4 7.5v1.6h1.3c1.1 0 1.8.6 1.8 1.5 0 .7-.4 1.2-1 1.4.8.2 1.3.8 1.3 1.6 0 1.1-.8 1.8-2.1 1.8h-1.3v1.6h-1.2v-1.6h-1.1v1.6H8.9v-1.6H7.4v-1.3h1.2v-5H7.4V9.1h1.5V7.5h1.2v1.6h1.1V7.5h1.2Zm-2.1 2.8v1.8h2c.7 0 1.1-.3 1.1-.9s-.4-.9-1.1-.9h-2Zm0 2.9v2h2.2c.8 0 1.2-.3 1.2-1s-.4-1-1.2-1h-2.2Z" fill={fg} />;
  }
  if (code === 'ETH') {
    return <>
      <path d="M12 5.3 7.8 12.2 12 14.6l4.2-2.4L12 5.3Z" fill={fg} opacity=".95" />
      <path d="M12 15.6 7.8 13.2 12 18.8l4.2-5.6-4.2 2.4Z" fill={fg} opacity=".78" />
    </>;
  }
  if (code === 'SOL') {
    return <>
      <path d="M7.5 8.2h8l1.2-1.6h-8L7.5 8.2Z" fill={fg} />
      <path d="M8.7 12.8h8l-1.2-1.6h-8l1.2 1.6Z" fill={fg} />
      <path d="M7.5 17.4h8l1.2-1.6h-8l-1.2 1.6Z" fill={fg} />
    </>;
  }
  if (code === 'BNB') {
    return <path d="M12 6.8 9.2 9.6l1.3 1.3L12 9.4l1.5 1.5 1.3-1.3L12 6.8Zm-4.2 4.2L6.5 12.3l1.3 1.3 1.3-1.3-1.3-1.3Zm8.4 0-1.3 1.3 1.3 1.3 1.3-1.3-1.3-1.3ZM12 11l-1.3 1.3L12 13.6l1.3-1.3L12 11Zm-2.8 3.7L12 17.5l2.8-2.8-1.3-1.3L12 14.9l-1.5-1.5-1.3 1.3Z" fill={fg} />;
  }
  if (code === 'GC' || code === 'XAU') {
    return <path d="M8 15.5h8l-1.4-4H9.4L8 15.5Zm1.7-5h4.6l-1-3h-2.6l-1 3Z" fill={fg} />;
  }
  if (kind === 'forex') {
    return <>
      <circle cx="9.6" cy="12" r="4" fill="none" stroke={fg} strokeWidth="1.5" />
      <circle cx="14.4" cy="12" r="4" fill="none" stroke={fg} strokeWidth="1.5" opacity=".82" />
    </>;
  }
  const short = code.replace(/[^A-Z0-9]/g, '').slice(0, 3) || code.slice(0, 2);
  const fontSize = short.length <= 2 ? 9.5 : 7.5;
  return (
    <text
      x="12"
      y="12.4"
      textAnchor="middle"
      dominantBaseline="central"
      fill={fg}
      fontSize={fontSize}
      fontWeight="750"
      fontFamily="Segoe UI, system-ui, sans-serif"
      letterSpacing="-0.04em"
    >
      {short}
    </text>
  );
}

export function TickerIcon({ symbol, kind, size = 22 }: { symbol: string; kind?: string; size?: number }) {
  const code = extractTickerCode(symbol);
  const isCrypto = symbol.startsWith('binance:');
  const [bg, fg] = isCrypto
    ? (CRYPTO_COLORS[code] ?? hashPalette(code))
    : (BRAND_COLORS[code] ?? hashPalette(code));

  return (
    <svg
      className="ticker-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      {isCrypto ? (
        <circle cx="12" cy="12" r="11" fill={bg} stroke="#ffffff24" strokeWidth="0.9" />
      ) : (
        <rect x="1.2" y="1.2" width="21.6" height="21.6" rx="6" fill={bg} stroke="#ffffff22" strokeWidth="0.9" />
      )}
      {emblemGlyph(code, kind, fg)}
    </svg>
  );
}
