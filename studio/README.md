# Crocodile Studio 0.14.0

Crocodile Engine (`0.6.0`) üzerinde çalışan yerel finansal grafik, piyasa tarama, emir akışı, teknik alarm ve strateji geri test (backtest) terminali.

## Öne çıkan özellikler

- **Gerçek zamanlı veri akışı:** Kripto paralar için Binance WebSocket, hisseler ve BIST için düşük gecikmeli Yahoo Finance streaming + anlık bar birleştirme.
- **63 teknik gösterge ve çizim aracı:** EMA, SMA, RSI, MACD, Bollinger, VWAP, Supertrend, Ichimoku ve gelişmiş grafik çizim araçları.
- **Piyasa tarayıcı & Emir akışı:** Tek ekranda kripto ve hisse senetleri, hacim/fiyat değişimleri, derinlik ve emir akışı analizi.
- **Alarmlar & Strateji testi:** Teknik indikatör koşullarına bağlı alarmlar ve geçmiş veri üzerinde backtest çalıştırıcısı.
- **Genişletilmiş seans & anlık fiyat tutarlılığı:** 1m ve 1d gibi tüm periyotlarda güncel canlı fiyat, kapanış/açılış öncesi-sonrası (pre/post-market) verileri.

## Windows Tek Dosya `.exe` ile Çalıştırma

GitHub Releases sayfasından `Crocodile-Studio-0.14.0-win64.exe` dosyasını indirip doğrudan çift tıklayabilirsiniz:

- Harici Python, Node.js veya kurulum gerektirmez.
- Yerel sunucuyu başlatır ve varsayılan tarayıcıyı otomatik olarak açar (`http://127.0.0.1:8787/`).
- Durum ve veri dosyaları `%LOCALAPPDATA%\Crocodile Studio` altında saklanır.
- Seçenekler: `--port 8787`, `--no-open`, `--state-dir <dizin>`, `--data-dir <dizin>`.

## Kaynaktan Çalıştırma ve Derleme

```powershell
# Bağımlılıkları kurun (repo kökünde)
uv sync --no-dev

# Frontend paketini derleyin
cd studio
npm install
npm run build
cd ..

# Yerel sunucuyu başlatın
uv run --no-dev python studio/server.py --open
```

### Standalone Windows `.exe` Derleme

```powershell
# PyInstaller + Pillow kurulu ortamda:
python studio/tools/build_exe.py
```

Çıktı ve SHA-256 özeti `outputs/Crocodile-Studio-0.14.0-win64.exe` ve `outputs/SHA256SUMS.txt` olarak üretilir.

## Atıflar

- Grafik motoru: [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/) (Apache-2.0)
- Piyasa veri motoru: Crocodile Engine (`0.6.0`)
