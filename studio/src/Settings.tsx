import { X } from 'lucide-react';
import noticeText from '../NOTICE?raw';
import type { Mode } from './data';
import { defaultFlowOptions, flowPeriods, type FlowOptions } from './flow-options';
import { ModalDialog } from './ModalDialog';

export type SourcePreference = Mode | 'auto';

export function Settings({ preference, setPreference, flow, setFlow, close, equityLive }: {
  preference: SourcePreference; setPreference: (value: SourcePreference) => void;
  flow: FlowOptions; setFlow: (value: FlowOptions) => void; close: () => void;
  equityLive?: 'iex' | 'sip' | null;
}) {
  return <ModalDialog className="dialog settings-drawer" ariaLabel="Ayarlar" onClose={close}>
    <div className="dialog-title"><div><h2>Ayarlar</h2><p>Crocodile Studio {__STUDIO_VERSION__}</p></div><button type="button" className="tool" aria-label="Kapat" onClick={close}><X size={20} /></button></div>
    <div className="settings-body">
      <label className="alert-form-item">Veri kaynağı <select aria-label="Veri kaynağı tercihi" value={preference} onChange={event => setPreference(event.target.value as SourcePreference)}>
        <option value="auto">Otomatik</option><option value="live">Binance Spot</option><option value="stock">Hisse piyasaları</option><option value="lake">Crocodile arşivi</option>
      </select></label>
      <p className="muted">Otomatik arama, seçilen sembole uygun kaynağı kullanır.</p>
      <p className="muted">Hisseler için canlı WebSocket akışı (Yahoo) aktif. {equityLive ? `ABD hisselerinde Alpaca ${equityLive.toUpperCase()} işlem defteri de yapılandırıldı.` : ''}</p>
      <h3>Emir akışı</h3>
      <div className="strategy-range">
        <label className="alert-form-item">Delta dönemi <select value={flow.periodMinutes ?? defaultFlowOptions.periodMinutes} onChange={event => setFlow({ ...flow, periodMinutes: Number(event.target.value) })}>
          {flowPeriods.map(({ minutes, label }) => <option value={minutes} key={minutes}>{label}</option>)}
        </select></label>
        <label className="alert-form-item">Fiyat kademeleri <select value={flow.levels} onChange={event => setFlow({ ...flow, levels: Number(event.target.value) })}>
          <option value={12}>12</option><option value={16}>16</option><option value={24}>24</option><option value={48}>48</option>
        </select></label>
      </div>
      <label className="alert-form-item">Arşiv sağlayıcısı <input value={flow.archiveSource} maxLength={64} placeholder="Otomatik"
        onChange={event => setFlow({ ...flow, archiveSource: event.target.value })} /></label>
      <details className="notice-details">
        <summary>Üçüncü parti lisanslar ve bildirimler (NOTICE)</summary>
        <pre className="notice-text">{noticeText}</pre>
      </details>
    </div>
  </ModalDialog>;
}
