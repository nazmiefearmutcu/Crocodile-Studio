# Crocodile Studio

Crocodile 0.5.0 üzerinde çalışan yerel piyasa izleme ve teknik analiz terminali.

## Windows’ta aç

İndirilen paketi çıkar ve `studio\BASLAT.cmd` dosyasını çalıştır. İlk açılışta [uv](https://docs.astral.sh/uv/getting-started/installation/) Python ortamını kurar. Terminal hazır olduğunda varsayılan tarayıcı [Crocodile Studio](http://127.0.0.1:8787/) adresini açar. Uygulama açıkken komut penceresini açık tut.

Kendi Crocodile arşivini bağlamak veya farklı bir port kullanmak için kurulumun kök dizininde çalıştır:

```powershell
uv run --frozen --no-dev python studio/server.py --open --data-dir "D:\piyasa-verisi" --port 8788
```

Sembol araması varsayılan olarak **Otomatik** çalışır. Bağlı arşivdeki sembolleri doğrudan ara veya aramayı **Ayarlar → Veri kaynağı → Crocodile arşivi** ile sınırla. Studio, arşivdeki doğal OHLCV kayıtlarını sembol ve aralığa göre okur. Geçmiş sayfaları aynı arşiv sağlayıcısından getirir. Düzenler, çizimler ve izleme listeleri tarayıcıda tutulur. Alarm geçmişi kurulumun durum dizinindedir.

## 0.9 kapsamı

| Alan | Çalışan işlev |
| --- | --- |
| Veriler | Binance Spot işlem ve mum WebSocket akışı, yerel Crocodile Parquet arşivi, BIST ve uluslararası hisseler, ETF, endeks, döviz, vadeli, tahvil getirisi ve Deribit BTC opsiyonları |
| Grafikler | Mum, OHLC, çizgi, alan ve Heikin Ashi, 1 saniye–1 hafta arası hazır aralıklar, logaritmik ölçek, sembol karşılaştırma, 1/2/4/8/16 grafik, isimli düzenler. İzleme listesindeki sembolü grafiğe sürükleyerek ikinci grafik açılır veya hedef grafik değiştirilir. |
| Teknik analiz | Hacim, EMA 20, SMA 50, RSI 14, MACD, Bollinger ve taker hacim deltası. Düzenlenebilir çizgiler, ışınlar, dikdörtgen, Fibonacci, paralel kanal, ölçüm, etiket ve risk/getiri çizimi |
| Geçmiş | Sola kaydırınca otomatik geçmiş yükleme, konumu koruyarak sayfalama, son açılan grafiklerin tarayıcı önbelleği, Replay, CSV ve PNG dışa aktarma |
| Piyasa | Hisse ve varlık sınıfı tarayıcıları, ısı haritası ve izleme listesi. Arşiv sekmesi Crocodile şemasındaki veri sınıflarını ve bağlı arşivdeki son kayıtları gösterir. |
| Emir akışı | Seçili sembol için otomatik footprint, TPO, hacim profili, kümülatif delta ve kademe CSV’si. Binance Spot derinlik ve son işlemler. |
| Alarmlar | Fiyat eksenindeki artı işaretinden, grafikte sağ tıklayarak veya zil düğmesinden fiyat alarmı. Hedefe göre yön seçilir. Alarmlar sayfasında kayıtlı kurallar, tetiklenme geçmişi ve çok koşullu gösterge editörü. |
| Strateji | Hızlı alış ve satış kuralı seçimi. Ayrıntılı ayarlarda ek koşullar, komisyon, kayma, pozisyon boyutu, stop, hedef, bağımsız doğrulama ve 15.000 bara kadar test penceresi. |

Binance Spot’ta tüm hazır aralıkların açık mumu ve grafik üzerindeki göstergeler gelen işlemlerle güncellenir. Mum verisi borsanın mum akışıyla eşitlenir. Alt zaman dilimleri ve geçmiş uzunluğu sağlayıcıya göre değişir. Hisse verisi için sağlayıcının bildirdiği gecikme ekranda gösterilir. Opsiyon görünümü Deribit BTC zincirini kapsar.

Studio son açılan grafiklerin mumlarını aynı tarayıcıda 24 saate kadar saklar. Önbellekten açılan grafikler arka planda yenilenir. Normal seans sırasında bir veya iki grafik açıksa odaktaki hisse grafiği yaklaşık 3 saniyede bir fiyat sorgular. Son mumlar yaklaşık 12 saniyede bir veya fiyat yeni bir mum aralığına geçtiğinde kontrol edilir. Fiyatın yanındaki saat veri sağlayıcısının zaman damgasıdır.

Başlık son piyasa fiyatını ve ayrıntıda kaynağını gösterir. Hisse grafiği seans açıkken sağlayıcının oluşturduğu güncel mumu da çizer. Sembolü, kaynağı, seansı ve fiyat biçimi eşleşen daha yeni bir kotasyon varsa fiyat çizgisi ve açık mum birlikte güncellenir. Güncel mum henüz gelmediyse grafikteki çizgi son çizilen mumun değerindedir. Geçmiş oynatma ve CSV kapanmış hisse mumlarını kullanır.

Binance Spot hacim deltası borsanın yönlü hacim verisini kullanır. Hisse grafiğindeki **Tahmini hacim deltası**, daha kısa aralıklardaki fiyat yönlerine göre toplam hacmi işaretler. Son mumlar kapsama uygunsa bir dakikalık alt mumlardan hesaplanır. Beş dakikalık alt mumlar daha geniş geçmiş sağlar. Studio, son hesaplamanın hangi saate kadar veri içerdiğini gösterir. Bir dakikalık hisse grafiği için gereken saniyelik mumlar mevcut Yahoo kaynağında bulunmaz.

**Akış** görünümü son 20 saniyenin en iyi alış, en iyi satış ve işlem fiyatlarını üç ayrı çizgide gösterir. Zaman ekseni Crocodile’ın mesajları aldığı zamanı kullanır. Binance Spot’ta piyasa verisi bağlantısı otomatik açılır.

ABD hisselerinin **Akış** görünümünü açmak için Studio başlatıcısının yerel ortamına `ALPACA_API_KEY` ve `ALPACA_API_SECRET` eklenebilir. `ALPACA_FEED` varsayılan olarak `iex` kullanır. Yetkili hesaplarda `sip` seçilebilir. Hisse mum geçmişi Yahoo verisinden gelir. Alpaca işlemleri ve kotasyonları kendi etiketli Akış görünümünde gösterilir. BIST grafikleri mevcut mum kaynağını kullanır.

Binance Spot akışı koparsa, sırada boşluk görülürse veya iletim kuyruğu taşarsa Studio açık mumun geçici katmanını temizler. Son mumları Binance’tan tekrar ister. İşlemlerin açık mumu yeniden güncelleyebilmesi için borsadan yeni mum gözlemi beklenir. Kesintiyi gösteren durum, canlı iletim yeniden başlasa da geçmiş işlemlerin tamamının doğrulandığı anlamına gelmez.

**Emir akışı** ekranında kümülatif delta için 1 dakikadan 7 güne kadar hazır dönemler vardır. Binance Spot deltası, dönemdeki mumların taker alış hacmi ile taker satış hacmi arasındaki farkı toplar. Kademe tablosu son işlem örneğini ve yeni işlemleri kullanır. Tablonun ilk ve son kayıt zamanları ayrıca görünür. Bağlı arşivde dönem en son kayda göre belirlenir. Arşiv delta hesabı yönü bilinen işlemleri kullanır. TPO, fiyat kademesinin işlem gördüğü zaman dilimi sayısıdır.

**Alarmlar** Crocodile sunucusu çalıştığı sürece tarayıcı kapalıyken de değerlendirilir. Bir koşul grubu sağlanırsa ve bir önceki değerlendirmede sağlanmamışsa tetiklenir. Tek seferlik kurallar tetiklenince duraklatılır. Binance barlarında borsanın kapanış damgası, arşivde ise zaman dilimi sonrasındaki gözlem damgası aranır. Sunucu yeniden başladığında kayıtlı kurallarla devam eder ve en fazla son 240 barı okur. Alarm dosyası varsayılan olarak `studio-data/alerts.sqlite3` içindedir. Yeni bir çalışma klasörü için `--state-dir` kullanılabilir. Önceki tarayıcı alarmları açılışta bir dakikalık kapanış kurallarına aktarılır.

**Strateji laboratuvarı** seçili sembol ve veri kaynağındaki kapanışı doğrulanabilen barları kullanır. Test başına pencere 15.000 barla sınırlıdır. Göstergeler varsa 160 önceki barla ısınır. Binance'te bir bar eksikse iki bar arasında kesişim hesaplanmaz. Daha önce oluşmuş bir emir bir sonraki mevcut açılışta uygulanır. Araştırma ve doğrulama dönemlerinin her biri başlangıç sermayesinden ve nakitten başlar. Simülatör tek uzun pozisyon açabilir. Fiyat boşluğunda risk eşiği aşılmışsa açılış fiyatı kullanılır. Stop ve hedef aynı mumda görülürse stopa öncelik verilir. JSON dışa aktarımı çalıştırılan kuralları, tarihleri, sonuçları ve kullanılan barların SHA-256 özetini içerir.

Arşiv testi, bitiş zamanından önce kayıtları olan en güncel kaynağı seçer ve test boyunca bu kaynağı kullanır. Veriler arşivdeki son düzeltmeleri içerir. Günlük hisse barında ayrıntılı borsa takvimi varsa seans açılış ve kapanış saatleri kullanılır.

## Ultimate kapsamına kalanlar

TradingView Ultimate karşılaştırması, 16 grafiğe ve 40 bin bara ek olarak grafik türleri ve özel aralıklar, çizim araçları, tarayıcılar, otomatik formasyonlar, şartlı alarmlar, strateji çalışma zamanı ve ek veri ürünleri içeriyor. [TradingView paket karşılaştırması](https://www.tradingview.com/pricing/)

| Alan | Kalan iş ve bağımlılık |
| --- | --- |
| Varlık ve veri kapsamı | BIST, ABD hisseleri, forex ve diğer borsalar için düşük gecikmeli sağlayıcılar ve ilgili veri hakları. Hisse opsiyonları, şirket olayları, temel veriler, uzatılmış seans ve temettü düzeltmeleri. |
| Grafik ve çizim | Özel dakika/saniye aralıkları, tick/range grafikleri, fiyat bazlı türler, spread formülleri, çizim grupları ve daha geniş araç kataloğu. |
| Göstergeler ve emir akışı | Parametre düzenleme, göstergeden gösterge türetme, otomatik formasyonlar, footprint dengesizlik işaretleri ve opsiyon hacim profili. Tarihsel kapsam, mevcut işlem arşivine bağlıdır. |
| Alarmlar | Liste alarmları, webhook, zaman bazlı sona erme ve cihaz bildirimleri. |
| Strateji ve tarama | Kullanıcı göstergeleri için çalışma zamanı, Pine uyumluluk kapsamı, tick düzeyinde yürütme, hisse/ETF/tahvil tarayıcıları ve çoklu zaman dilimi taraması. |
| Diğer ürün alanları | Portföy, ekonomik takvim, haber akışı, broker entegrasyonu, paylaşım ve topluluk, cihazlar arası eşitleme, yapay zekâ araçları. |

## Kaynaktan derle

Kök dizinden:

```powershell
npm --prefix studio ci
npm --prefix studio run build
uv run --frozen --no-dev python studio/server.py --open
```

Piyasa verisi ve göstergeler Crocodile Python katmanından gelir. Grafik motoru [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/). Lisans atfı uygulamanın altındaki metin bağlantısında ve `NOTICE` dosyasında yer alır. Arayüzün bağımlılık sürümleri `package-lock.json` içinde kayıtlıdır.

### Geliştirme doğrulaması ve paket

Kaynak çalışma ağacında derlemeden sonra paketleyici, Git’te izlenen motor kaynakları ve yerel Studio girdileriyle sıralı bir ZIP üretir. Paket, dosya bazında SHA-256 manifesti içerir. Üretimde lisans dosyaları yerelden okunur.

```powershell
uv run python -m pytest studio/tests studio/tools/test_package_release.py -q
uv run --frozen --no-dev python studio/tools/package_release.py --output Crocodile-Studio-0.9.0.zip
uv run --frozen --no-dev python studio/tools/package_release.py --verify Crocodile-Studio-0.9.0.zip
uv run --frozen --no-dev python studio/tools/smoke_release.py Crocodile-Studio-0.9.0.zip
```

Tarayıcı testleri `STUDIO_ORIGIN` ile belirtilen izole Studio örneğini ve Edge’i kullanır. Kaynak eşleştirme ve bağlantı boşluğu testi kendi kaydedilmiş girdilerini kullanır. Ölçüm betiği sıcak aralık geçişi ve temiz açılışı ayrı raporlar.

```powershell
$env:STUDIO_ORIGIN = 'http://127.0.0.1:8805/'
npm --prefix studio run test:coherence
npm --prefix studio run benchmark:chart
```
