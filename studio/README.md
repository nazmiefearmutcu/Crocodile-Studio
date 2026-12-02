# Crocodile Studio 0.15.0

Crocodile Engine (`0.6.0`) üzerinde çalışan, Edge WebView2 tabanlı yerel Windows masaüstü finansal grafik, piyasa tarama, emir akışı, teknik alarm ve strateji geri test (backtest) uygulaması.

## Öne çıkan özellikler

- **Gerçek Masaüstü Uygulaması:** Harici web tarayıcısı veya terminal penceresi açmadan doğrudan kendi bağımsız masaüstü penceresinde çalışır.
- **Gerçek zamanlı veri akışı:** Kripto paralar için Binance WebSocket, hisseler ve BIST için düşük gecikmeli Yahoo Finance streaming + anlık bar birleştirme.
- **63 teknik gösterge ve çizim aracı:** EMA, SMA, RSI, MACD, Bollinger, VWAP, Supertrend, Ichimoku ve gelişmiş grafik çizim araçları.
- **Piyasa tarayıcı & Emir akışı:** Tek ekranda kripto ve hisse senetleri, hacim/fiyat değişimleri, derinlik ve emir akışı analizi.
- **Alarmlar & Strateji testi:** Teknik indikatör koşullarına bağlı alarmlar ve geçmiş veri üzerinde backtest çalıştırıcısı.
- **Genişletilmiş seans & anlık fiyat tutarlılığı:** 1m ve 1d gibi tüm periyotlarda güncel canlı fiyat, kapanış/açılış öncesi-sonrası (pre/post-market) verileri.

## Windows Masaüstü `.exe` ile Çalıştırma

GitHub Releases sayfasından `Crocodile-Studio-0.15.0-win64.exe` dosyasını indirip doğrudan çift tıklayabilirsiniz:

- Harici Python, Node.js veya kurulum gerektirmez (Windows yerleşik Microsoft Edge WebView2 çalışma zamanını kullanır).
- Tarayıcı sekmesi veya siyah konsol penceresi açmadan doğrudan **Crocodile Studio** masaüstü penceresini başlatır.
- Durum, log (`studio.log`), WebView2 profili ve kullanıcı verileri `%LOCALAPPDATA%\Crocodile Studio` altında saklanır.
- Seçenekler: `--headless` (yalnızca arka uç sunucusu), `--port 8787`, `--state-dir <dizin>`, `--data-dir <dizin>`, `--debug`.

## Kaynaktan Çalıştırma ve Derleme

```powershell
# Bağımlılıkları kurun (repo kökünde)
uv sync --no-dev

# Frontend paketini derleyin
cd studio
npm install
npm run build
cd ..

# Masaüstü uygulamasını kaynaktan başlatın (pywebview kurulu ortamda)
python studio/desktop.py
```

### Standalone Windows `.exe` Derleme

```powershell
# PyInstaller + Pillow + pywebview kurulu ortamda:
python studio/tools/build_exe.py
```

Çıktı ve SHA-256 özeti `outputs/Crocodile-Studio-0.15.0-win64.exe` ve `outputs/SHA256SUMS.txt` olarak üretilir.

## Atıflar

- Grafik motoru: [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/) (Apache-2.0)
- Piyasa veri motoru: Crocodile Engine (`0.6.0`)
