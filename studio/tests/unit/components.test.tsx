import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ErrorBoundary } from '../../src/ErrorBoundary';
import { IndicatorSettings } from '../../src/IndicatorSettings';
import { INDICATOR_MAP } from '../../src/indicators/catalog';
import { createStudyInstance } from '../../src/indicators/types';
import { Market } from '../../src/Market';
import { MarketHeatmap } from '../../src/MarketHeatmap';
import { ModalDialog } from '../../src/ModalDialog';
import { Settings } from '../../src/Settings';
import { TechnicalAlerts } from '../../src/TechnicalAlerts';
import { defaultFlowOptions } from '../../src/flow-options';

test('ErrorBoundary renders children normally and exposes reset button in fallback state', () => {
  const okHtml = renderToStaticMarkup(<ErrorBoundary><span>Sağlam İçerik</span></ErrorBoundary>);
  assert.ok(okHtml.includes('Sağlam İçerik'));

  const derived = ErrorBoundary.getDerivedStateFromError(new Error('Bozuk depo verisi'));
  assert.equal(derived.error?.message, 'Bozuk depo verisi');

  const broken = new ErrorBoundary({ children: <span>X</span> });
  broken.state = derived;
  const fallbackHtml = renderToStaticMarkup(broken.render());
  assert.ok(fallbackHtml.includes('role="alert"'));
  assert.ok(fallbackHtml.includes('Çalışma Alanını Sıfırla'));
});

test('ModalDialog renders dialog landmark with accessible label', () => {
  const html = renderToStaticMarkup(
    <ModalDialog className="dialog" ariaLabel="Test Penceresi" onClose={() => undefined}>
      <p>İçerik</p>
    </ModalDialog>,
  );
  assert.ok(html.includes('<dialog'));
  assert.ok(html.includes('aria-label="Test Penceresi"'));
  assert.ok(html.includes('İçerik'));
});

test('IndicatorSettings renders accessible tablist, tabpanel, and pressed swatch states', () => {
  const rsi = createStudyInstance(INDICATOR_MAP.rsi, { id: 'rsi-ssr' });
  const html = renderToStaticMarkup(
    <IndicatorSettings instance={rsi} onPreview={() => undefined} onCommit={() => undefined} onCancel={() => undefined} />,
  );
  assert.ok(html.includes('role="tablist"'));
  assert.ok(html.includes('role="tab"'));
  assert.ok(html.includes('role="tabpanel"'));
  assert.ok(html.includes('aria-controls='));
  assert.ok(html.includes('aria-labelledby='));

  const volume = createStudyInstance(INDICATOR_MAP.volume, { id: 'vol-ssr' });
  const volHtml = renderToStaticMarkup(
    <IndicatorSettings instance={volume} onPreview={() => undefined} onCommit={() => undefined} onCancel={() => undefined} />,
  );
  assert.ok(volHtml.includes('role="tabpanel"'));
});

test('Market and MarketHeatmap render overview rows, sort attributes, error retry, and empty safety', () => {
  const html = renderToStaticMarkup(
    <Market
      overview={{
        observedAt: 1_700_000_000,
        rows: [
          {
            id: 'binance:BTCUSDT', label: 'BTC/USDT', exchange: 'binance', kind: 'spot', currency: 'USDT',
            price: 65000, change: 2.5, high: 66000, low: 63000, quoteVolume: 1_000_000, volume: 15,
          },
          {
            id: 'binance:ETHUSDT', label: 'ETH/USDT', exchange: 'binance', kind: 'spot', currency: 'USDT',
            price: 3200, change: -1.1, high: 3300, low: 3100, quoteVolume: 500_000, volume: 150,
          },
        ],
      }}
      onOpen={() => undefined}
      onPin={() => undefined}
      watch={['binance:BTCUSDT']}
    />,
  );
  assert.ok(html.includes('Piyasa tarayıcısı'));
  assert.ok(html.includes('aria-sort="descending"'));
  assert.ok(html.includes('BTC/USDT'));

  const errHtml = renderToStaticMarkup(
    <Market error="Sunucu hatası" retry={() => undefined} onOpen={() => undefined} onPin={() => undefined} watch={[]} />,
  );
  assert.ok(errHtml.includes('role="alert"'));
  assert.ok(errHtml.includes('Tekrar dene'));

  const emptyHeat = renderToStaticMarkup(<MarketHeatmap rows={[]} onOpen={() => undefined} />);
  assert.equal(emptyHeat, '');
});

test('TechnicalAlerts and Settings render accessible status, metrics, and preferences', () => {
  const alertsHtml = renderToStaticMarkup(
    <TechnicalAlerts
      error="Alarm servisi yanıt vermedi"
      selection={{ mode: 'live', symbol: 'binance:BTCUSDT', interval: '1h' }}
      refresh={() => undefined}
    />,
  );
  assert.ok(alertsHtml.includes('Alarmlar'));
  assert.ok(alertsHtml.includes('Tekrar dene'));

  const settingsHtml = renderToStaticMarkup(
    <Settings
      equityLive="iex"
      preference="auto"
      setPreference={() => undefined}
      flow={defaultFlowOptions}
      setFlow={() => undefined}
      close={() => undefined}
    />,
  );
  assert.ok(settingsHtml.includes('Ayarlar'));
  assert.ok(settingsHtml.includes('Crocodile Studio'));
  assert.ok(settingsHtml.includes('Üçüncü parti lisanslar ve bildirimler (NOTICE)'));
  assert.ok(settingsHtml.includes('TradingView Lightweight Charts'));
});
