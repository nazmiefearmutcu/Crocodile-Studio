import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.env.STUDIO_ORIGIN ?? 'http://127.0.0.1:8804/';
const browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER ?? 'msedge', headless: true });
const errors = [];
const now = Math.floor(Date.now() / 1000);
const day = Math.floor(now / 86400) * 86400;
const minute = Math.floor(now / 60) * 60;
const binance = { id: 'binance:spot', provider: 'binance', scope: 'spot', session: 'continuous', adjustment: 'raw' };
const yahoo = { id: 'yahoo_chart:regular', provider: 'yahoo_chart', scope: 'regular', session: 'regular', adjustment: 'raw', transport: 'poll' };
const iex = { id: 'alpaca:iex', provider: 'alpaca', scope: 'iex', session: 'unknown', adjustment: 'raw', transport: 'stream' };
const feed = (identity, transport) => ({ ...identity, transport });
const bar = (time, close, closed = true) => ({ time, open: close - .5, high: close + 1, low: close - 1, close, volume: 400, closed });
const format = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const quoteText = (page, value) => page.waitForFunction(text => document.querySelector('.instrument-value strong')?.textContent === text, format.format(value));
const candleText = (page, value) => page.locator('.chart-legend').getByText(`K ${format.format(value)}`, { exact: true }).waitFor();

async function workspace(mode, symbol, interval) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ mode, symbol, interval }) => {
    const prefix = 'crocodile.studio.v1.';
    localStorage.setItem(`${prefix}mode`, JSON.stringify(mode));
    localStorage.setItem(`${prefix}layout`, '1');
    localStorage.setItem(`${prefix}${mode}-slots`, JSON.stringify([{ symbol, interval }]));
    localStorage.setItem(`${prefix}studies`, '[]');
  }, { mode, symbol, interval });
  await page.route('**/api/health', route => route.fulfill({ json: { engine: 'Crocodile', equityLive: 'iex', lake: false } }));
  await page.route('**/api/overview', route => route.fulfill({ json: { rows: [], observedAt: now } }));
  await page.route('**/api/alerts', route => route.fulfill({ json: { rules: [], events: [] } }));
  return page;
}

async function stockIsolation() {
  const page = await workspace('stock', 'NVDA', '1d');
  try {
    let socket;
    await page.routeWebSocket('**/api/stream?**', route => { socket = route; });
    await page.route('**/api/quote?**', route => route.fulfill({ json: {
      symbol: 'NVDA', source: 'yahoo_chart', feed: yahoo, price: 166.25, time: minute + 5,
      observedAt: minute + 6, sessionStart: day, sessionEnd: day + 86400,
    } }));
    await page.route('**/api/bars?**', route => {
      const query = new URL(route.request().url()).searchParams;
      const interval = query.get('interval');
      const daily = interval === '1d';
      const stamp = daily ? day : minute;
      const step = daily ? 86400 : 60;
      const past = Array.from({ length: 32 }, (_, index) => bar(stamp - step * (32 - index), 150 + index / 4));
      return route.fulfill({ json: {
        symbol: 'NVDA', label: 'NVDA', mode: 'stock', interval, source: 'yahoo_chart',
        feed: { ...yahoo, adjustment: daily ? 'split_adjusted' : 'raw' }, observedAt: minute + 6,
        supportedIntervals: ['1m', '1d'], bars: query.has('before') ? [] : past,
        openBar: query.has('before') ? undefined : {
          ...bar(stamp, 166, false), feed: yahoo, startTime: stamp, sampledAt: minute, endTime: stamp + step,
        },
      } });
    });
    await page.goto(url);
    await quoteText(page, 166.25);
    await candleText(page, 166.25);
    assert.ok(socket, 'Alpaca socket should be available in fixture');
    socket.send(JSON.stringify({ type: 'execution', id: 'e1', feed: iex, price: 201, time: (minute + 10) * 1000, receivedAt: Date.now() }));
    await page.getByRole('button', { name: 'Canlı fiyat çizgisi' }).click();
    await quoteText(page, 201);
    assert.match(await page.locator('.instrument-value').getAttribute('title'), /Alpaca IEX/);
    await page.getByRole('button', { name: 'Canlı fiyat çizgisi' }).click();
    await quoteText(page, 166.25);
    await candleText(page, 166.25);
    assert.match(await page.locator('.instrument-value').getAttribute('title'), /Yahoo Chart/);
    await page.getByRole('button', { name: '1 dk', exact: true }).click();
    await quoteText(page, 166.25);
    await candleText(page, 166.25);
    console.log('PASS NVDA daily and 1m remain coherent; independent Alpaca execution is visible on its own trace');
  } finally {
    await page.close();
  }
}

async function spotRecovery() {
  const page = await workspace('live', 'binance:BTCUSDT', '1m');
  try {
    let socket;
    await page.routeWebSocket('**/api/stream?**', route => { socket = route; });
    await page.route('**/api/bars?**', route => {
      const query = new URL(route.request().url()).searchParams;
      const past = Array.from({ length: 45 }, (_, index) => bar(minute - (45 - index) * 60, 100));
      return route.fulfill({ json: { symbol: 'binance:BTCUSDT', label: 'BTC/USDT', mode: 'live', interval: '1m',
        source: 'binance', feed: feed(binance, 'poll'), observedAt: now, bars: query.has('before') ? [] : past } });
    });
    const send = value => socket.send(JSON.stringify({ ...value, feed: feed(binance, 'stream'), receivedAt: Date.now() }));
    const trade = (id, price) => send({ type: 'trade', id: String(id), firstId: id, lastId: id,
      time: (minute + 2) * 1000, eventTime: (minute + 2) * 1000, price, amount: .1, side: 'buy' });
    const anchor = (id, price) => send({ type: 'bar', lastId: id, eventTime: (minute + 3) * 1000, bar: bar(minute, price, false) });
    await page.goto(url);
    await candleText(page, 100);
    assert.ok(socket, 'Spot socket should be available in fixture');
    anchor(100, 101);
    trade(101, 103);
    await quoteText(page, 103);
    await candleText(page, 103);
    const refresh = page.waitForRequest(request => new URL(request.url()).searchParams.get('reconcile') === '1');
    send({ type: 'status', state: 'reconnecting', coverage: 'gap', resyncBars: true, reason: 'trade_id_gap' });
    await refresh;
    await page.getByText('Akışta boşluk algılandı', { exact: true }).waitFor();
    await candleText(page, 100);
    trade(500, 120);
    await quoteText(page, 120);
    await candleText(page, 100);
    anchor(500, 121);
    trade(501, 122);
    await quoteText(page, 122);
    await candleText(page, 122);
    assert.ok(await page.getByText('Akışta boşluk algılandı', { exact: true }).isVisible());
    console.log('PASS BTC gap discards unconfirmed candles, refreshes REST history and waits for a new native anchor');
  } finally {
    await page.close();
  }
}

try {
  await stockIsolation();
  await spotRecovery();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
