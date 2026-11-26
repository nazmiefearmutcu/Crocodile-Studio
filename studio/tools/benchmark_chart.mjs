import assert from 'node:assert/strict';
import { cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const playwrightPath = process.env.STUDIO_PLAYWRIGHT_PATH;
const { chromium } = playwrightPath
  ? await import(pathToFileURL(resolve(playwrightPath)).href)
  : await import('playwright');
const origin = new URL(process.env.STUDIO_ORIGIN ?? 'http://127.0.0.1:8787/');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname), 'Use a local Studio URL.');

const viewport = { width: 1440, height: 900 };
const channel = process.env.STUDIO_CHROMIUM_CHANNEL ?? 'msedge';
const browser = await chromium.launch({ channel, headless: true });
const errors = [];
const fixtureTime = 1_793_801_600;
const fixtureCloses = { '1m': 30310, '1h': 30420 };
const supports = Object.keys(fixtureCloses);

function sampleBars(interval) {
  const step = interval === '1m' ? 60 : 3600;
  const result = [];
  for (let index = 0; index < 650; index++) {
    const close = fixtureCloses[interval] - (649 - index) * 0.25;
    result.push({
      time: Math.floor(fixtureTime / step) * step - (649 - index) * step,
      open: close - 0.5, high: close + 1, low: close - 1, close, volume: 1 + index / 100,
      buyVolume: 0.5, sellVolume: 0.5 + index / 100, trades: 2, closed: true,
    });
  }
  return result;
}

async function freshContext() {
  const context = await browser.newContext({ viewport, locale: 'tr-TR' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.routeWebSocket('**/api/stream?**', socket => socket.close());
  await page.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin !== origin.origin) return route.abort();
    const interval = target.searchParams.get('interval') ?? '1h';
    const symbol = target.searchParams.get('symbol') ?? 'binance:BTCUSDT';
    switch (target.pathname) {
      case '/api/bars':
        return route.fulfill({ json: {
          interval, symbol, source: 'binance', label: 'BTC/USDT', currency: 'USDT', mode: 'live',
          observedAt: fixtureTime,
          bars: !target.searchParams.has('before') && supports.includes(interval) ? sampleBars(interval) : [],
        } });
      case '/api/health':
        return route.fulfill({ json: { engine: 'Crocodile', version: 'fixture', lake: false } });
      case '/api/overview':
        return route.fulfill({ json: { rows: [], observedAt: fixtureTime } });
      case '/api/alerts':
        return route.fulfill({ json: { rules: [], events: [] } });
      default:
        return target.pathname.startsWith('/api/') ? route.abort() : route.continue();
    }
  });
  return { context, page };
}

async function ready(page, interval) {
  const format = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2 });
  const close = format.format(fixtureCloses[interval]);
  await page.waitForFunction(({ expectedClose, expectedInterval }) => {
    const pane = document.querySelector('.workspace-pane');
    if (!pane?.querySelector('.chart-host canvas')) return false;
    if (pane.querySelector('.instrument-name h1')?.textContent !== 'BTC/USDT') return false;
    if (pane.querySelector('.pane-interval-select')?.value !== expectedInterval) return false;
    return Array.from(pane.querySelectorAll('.chart-legend span')).some(
      label => label.querySelector('i')?.textContent === 'K' && label.textContent.includes(expectedClose),
    );
  }, { expectedClose: close, expectedInterval: interval });
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function time(operation) {
  const start = performance.now();
  await operation();
  return performance.now() - start;
}

function summary(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(1));
  return { n: samples.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}

try {
  const cold = [];
  for (let index = 0; index < 10; index++) {
    const { context, page } = await freshContext();
    try {
      cold.push(await time(async () => {
        await page.goto(origin.href, { waitUntil: 'domcontentloaded' });
        await ready(page, '1h');
      }));
    } finally {
      await context.close();
    }
  }

  const { context, page } = await freshContext();
  const warm = [];
  try {
    await page.goto(origin.href, { waitUntil: 'domcontentloaded' });
    await ready(page, '1h');
    async function select(interval) {
      const name = interval === '1m' ? '1 dk' : '1 sa';
      await page.getByRole('button', { name, exact: true }).click();
      await ready(page, interval);
    }
    await select('1m');
    for (let index = 0; index < 30; index++) {
      warm.push(await time(() => select(index % 2 === 0 ? '1h' : '1m')));
    }
  } finally {
    await context.close();
  }

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    profile: 'local fixture, no upstream requests', browser: `${channel} ${browser.version()}`,
    viewport, cpu: cpus()[0]?.model, ramGiB: Math.round(totalmem() / 1024 ** 3 * 10) / 10,
    system: `${platform()} ${release()}`, unit: 'ms', cold: summary(cold), warm: summary(warm),
  }));
} finally {
  await browser.close();
}
