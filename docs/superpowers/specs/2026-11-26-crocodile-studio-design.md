# Crocodile Studio geliştirme planı

**26 Kasım 2026 · Aşama 0 ve ilk veri dilimi onaylandı · Başlangıç sürümü 0.8.3**

## 1. Ürün hedefi

Crocodile Studio, fiyatı izleme, grafikte karar verme, alarm kurma ve sonradan aynı piyasa olayını inceleme işlemlerini tek çalışma alanında birleştirecek. İlk hedef kullanıcı, Windows’ta aynı oturumda kripto ve hisse takip eden aktif bireysel kullanıcı. Öncelikli senaryolar Binance Spot BTC/USDT, Nasdaq’ta listelenen NVDA ve BIST’te THYAO. Bunlar üç ayrı veri ve seans davranışını sınar.

İlk sürümde üç ölçülebilir üstünlük hedefi var. **Grafik geçişi** sırasında seçili sembolün son fiyatı, açık mumu ve çizimleri korunacak. **Alarm kurma** için hedefi grafikte seçmek ve onaylamak yeterli olacak. **Olay inceleme** sırasında kullanıcı alarm kaydından ilgili mum, işlem veya defter olayına ve aynı veriyi kullanan tekrarlanabilir strateji sonucuna ulaşacak. Geniş ürün kıyası, aynı senaryo ve lisanslı veriyle ölçüm yapılabilen alanlarla sınırlı olacak.

Önceki geri bildirimler doğrudan ürün şartı olarak kalır. Geçmiş sola kaydırıldığında kendiliğinden yüklenir. Veri kaynağı varsayılan olarak Otomatik çalışır ve seçim Ayarlar çekmecesindedir. Şirket adı ve kaynak kimliği gerektiğinde ayrıntıda görünür. Grafik başlıkları tek satırda kalır. İzleme listesinden bir sembol boş alana sürüklenince ikinci grafik açılır. Emir akışı açıldığında başlangıç ve bitiş tarihi girişi gerekmez. Strateji testi Alış ve Satış ile başlar. İleri seçenekler kullanıcının isteğiyle açılır.

## 2. Başlangıç durumu ve hangi problemleri çözeceğiz?

Başlangıç paketi `Crocodile-Studio-0.8.3.zip`, 1.900.817 bayt. SHA-256 `E74312C7E9D6D11D3BDCEA98230DCEA3A078336A7ED903FA3AAB45A31747EA34`. Çalışma ağacı `feat/crocodile-studio`, motor referansı `b697cd2`. `studio/` şu anda bu çalışma ağacında Git tarafından izlenmiyor. Python sunucu testleri ve çalışma alanı dışındaki tarayıcı betikleri mevcut. İlk iş, açık kullanıcı verilerinden ayrı, sürümlenebilir ve tekrar derlenebilir bir Studio tabanı kurmaktır. [Mevcut kapsam](../../../studio/README.md) · [Paketleme betiği](../../../../package_studio.py)

| Alan | 0.8.3’te doğrulanan durum | Kök sorun ve hedef |
| --- | --- | --- |
| Hisse fiyatı ve mum | Yahoo fiyatı odakta yaklaşık 3 saniyede sorgulanıyor. Son mumlar yaklaşık 12 saniyede veya aralık değişince kontrol ediliyor. Alpaca seçeneği işlem ve kotasyon okuyabiliyor. | Ayrı kaynakların fiyatı ve mumu karışabiliyor. Bir sembolün seçili akış kimliği ve seans politikası, fiyatın ve mumun ortak sözleşmesi olacak. |
| Hisse deltası | Kısa geçmiş için 1 dk, geniş geçmiş için 5 dk OHLCV yön tahmini. Verinin kapsadığı son süre ekranda. | Hisse için yönlü işlem verisi bulunursa ayrı kaliteyle gösterilecek. Aksi durumda tahmin ve örnekleme çözünürlüğü görünür kalacak. |
| Grafik | 1, 2, 4, 8 ve 16 panel seçilebiliyor. Beş grafik türü, yedi gösterge, geçmiş önbelleği ve otomatik sayfalama var. Dörtten itibaren paneller mum ve hacme kısıtlı. | Panel kimliği sembol ve aralığa bağlandığı için geçişte bileşen ve istemci soketi yeniden kurulabiliyor. Düzenin tek piyasa modu karma varlıkları sınırlıyor. |
| Akış | Binance işlemi, kotasyon ve mum kanalları var. Footprint, TPO ve kümülatif delta var. Defter görünümü anlık görüntü alıyor. | Akıştan ham olay kaydına, sıra denetimine ve boşluklu yeniden oynatmaya ortak oturum modeli lazım. Kümülatif delta ile footprint kapsamı ayrı gösterilecek. |
| Alarm | Grafikten hızlı kurulum ve SQLite kayıtları var. Sunucu mum koşullarını yaklaşık 15 saniyelik döngüyle değerlendiriyor. | Kullanıcının “fiyat gelince” ve “mum kapanınca” tercihleri ayrı tetik kaynakları olmalı. Bağlantı ve bildirim durumları olay geçmişine yazılmalı. |
| Strateji | Hızlı alış/satış, kurallı ayrıntı, 15.000 bar, tek uzun pozisyon, dönem bölme ve veri özeti dışa aktarımı var. | Gerçek test derinliği için veri sürümü, emir gerçekleşme varsayımları, işlemin nedeni, ilerleyen pencere ve çoklu zaman dilimi doğrulaması gerekiyor. |
| Yayın | ZIP ve yerel başlatıcı var. Durum SQLite, IndexedDB ve tarayıcı ayarlarına dağılmış durumda. | Sürüm geçişi, yedek, geri dönüş, test ve performans raporu yayın artefaktının parçası olacak. |

23 Kasım’daki beş NVDA tarayıcı örneğinde Yahoo fiyatının yaşı 1,4–2,8 saniyeydi. Bu dar örnek tüm seansın gecikme dağılımını temsil etmez. 26 Kasım 2026’da Nasdaq kapalı. 27 Kasım normal seans erken, Türkiye saatiyle 21.00’de kapanıyor. Bugünkü kayıt ve kapalı piyasa senaryoları değerlendirilir. Açık seans gecikmesi ayrı örneklenir. [Nasdaq 2026 seans takvimi](https://www.nasdaq.com/holiday-trading-hours)

26 Kasım’da 0.8.3’ü izole kurulumda yeniden çalıştırdım. AMD Ryzen 7 PRO 5750G, 29,9 GiB RAM ve 1440 × 900 Edge testinde BTC soğuk açılış **2,52 sn**, mevcut grafiğe dönüşler **57–86 ms**. Dört panelde tek denemedeki kare aralığı p95 **17 ms**. Bunlar ilk referans, tekrar sayısı yüksek karşılaştırma Aşama 0’da yapılacak. BTC otomatik geçmişi **650 → 1.300 → 1.950** bara, görünür konumu koruyarak ulaştı. 70 Python testi ve Ruff geçti. Test kurulumunda Alpaca yetkisi ve bağlı yerel arşiv yoktu. [Grafik hızı testi](../../../../qa/chart-speed.mjs) · [Otomatik geçmiş testi](../../../../qa/chart-auto-history.mjs)

## 3. TradingView ile kıyas ve kapsam

TradingView’in ilan ettiği grafik paneli sınırları Essential, Plus, Premium ve Ultimate için sırasıyla 2, 4, 8 ve 16. Ultimate grafik başına 50 gösterge, 40.000 geçmiş bar ve 1.000’er fiyat ve teknik alarm sunuyor. Deep Backtesting daha büyük geçmiş barları tarayabiliyor ve sonuçları raporda gösteriyor. Bazı piyasalarda borsa verisi ücreti platform aboneliğinden ayrı. Bu değerler ürün hedefleri ve riskleri anlamak için referanstır. [Paket karşılaştırması](https://www.tradingview.com/pricing/) · [Derin strateji testi](https://www.tradingview.com/support/solutions/43000666265-how-deep-backtesting-works/) · [Ek piyasa verisi](https://www.tradingview.com/support/solutions/43000471705-how-to-purchase-additional-market-data/)

| İş akışı | V1 hedefi | İleri eşdeğerlik kapsamı |
| --- | --- | --- |
| Grafik çalışma alanı | Tek panelde hızlı grafik ve fareyle doğal keşif. Aynı düzende BTC, NVDA ve THYAO. Zaman/imleç bağlama, çizim taşıma ve çalışma alanı yedeği. | 8/16 panel stres testi, çoklu pencere, daha fazla grafik türü, özel aralık ve spread formülü. |
| Analiz | Parametreli hacim, MA, EMA, RSI, MACD, Bollinger, ATR ve VWAP. Sağlayıcıya göre delta, CVD, profil ve footprint. | Göstergeden gösterge, çoklu aralık, otomatik formasyon ve koşullu tarama. |
| Alarm | İki etkileşimle çizgiden fiyat alarmı. Kaynak, durum ve tetikleme nedeni. Sembol listesi veya çizim bağlantısı sonraki teslimde. | Cihaz bildirimi, çoklu koşul, liste alarmı, webhook ve kota testi. |
| Replay ve strateji | Olaydan replay’e geç, ilgili işlemi grafiğe işle ve aynı veriyle tekrar üret. | Uzun arşiv testi, kısa ve uzun pozisyon, portföy testi, tarama ile strateji şablonu paylaşımı. |
| Piyasa | Yeterlilik etiketli kripto, ABD hissesi, ETF ve BIST. Sağlayıcıyla doğrulanmış kapsama göre emir akışı. | Finansallar, kazanç ve temettü takvimi, opsiyon zinciri, VİOP, tahvil/FX ve diğer borsalar. |
| Ekosistem | Yerel yedek, taşınabilir düzen ve rapor. | Cihazlar arası eşitleme, web/mobil, broker, topluluk ve yayın özellikleri ayrı ürün kararları. |

Üstünlük iddiası için ölçüm kartı yayımlanır. Fiyatın kaynağı ve piyasası, seans, düzeltme biçimi, grafik yükü, cihaz ve ekran eşleşiyorsa kendi verimizle yürütülen senaryolar ve izinli ürün karşılaştırması kullanılır. İlk üç iş akışının her birinde asgari hata oranı sağlanmalı ve kıyas yapılabiliyorsa medyan tamamlanma süresi en az %20 iyileşmeli. Operatör sayısı ve ölçüm adedi raporda yazılır. Resmî plan karşılaştırması tek başına hız kıyası sayılmaz. TradingView, tasarım ve özellik araştırmasında kamuya açık dokümantasyon referansıdır. [TradingView kullanım koşulları](https://www.tradingview.com/policies/) · [Replay veri kapsamı](https://www.tradingview.com/support/solutions/43000692816-how-much-data-is-available-for-bar-replay/)

## 4. Üç uygulama yaklaşımı

| Yaklaşım | Fayda | Bedel ve karar |
| --- | --- | --- |
| Mevcut ekrana yama ekleme | Tekil fiyat ve mum hatalarını birkaç günde düzeltebilir. | Kaynak seçimi, panel yaşam döngüsü ve alarm ayrı ayrı ilerledikçe regresyon yeniden oluşur. Acil hatalar için seçilebilir. |
| **Crocodile motorunu koruyup dikey dilimlerle yenileme** | Aynı fiyat, mum, delta, alarm ve replay sözleşmesinden beslenir. Küçük sürümlerle geri dönüş ve kullanıcı testi mümkün olur. | İlk adım veri sözleşmesi ve ölçüm ister. **Önerilen yöntem.** |
| Grafik motoru ve istemciyi baştan yazma | Özel çizim, kare bütçesi ve bağımsız grafik motoru üzerinde tam kontrol sağlar. | Çizimler, ölçek, mobil giriş, erişilebilirlik, export ve uzun tarih için fazla başlangıç maliyeti. Mevcut motor doğrulanmış performans veya işlev kapısında yetersiz kalırsa küçük prototiple kıyaslanır. |

İlk adımda React/TypeScript arayüzü ve Python Crocodile servisi korunur. Lightweight Charts, küçük bir çizim adaptörünün arkasında kalır. Ürün Crocodile’a ait sade Türkçe arayüzle tasarlanır. Mevcut açık kaynak kütüphane kullanılırken lisans bildirimi ve gerekli atıf görünür ve erişilebilir olur. Özel çizici değerlendirmesi ayrı performans deneyidir. [Lightweight Charts atıf seçeneği](https://tradingview.github.io/lightweight-charts/docs/5.2/api/interfaces/LayoutOptions)

## 5. Sistem tasarımı

```mermaid
flowchart LR
    A[Sağlayıcı bağlantıları ve yetkiler] --> B[Crocodile olay normalizasyonu]
    B --> C[Sıra denetimi ve ham kayıt]
    C --> D[Mum, kotasyon ve derinlik durumu]
    C --> E[Arşiv ve deterministik replay]
    D --> F[Önbellek ve ortak tarayıcı akışı]
    F --> G[Grafik, izleme listesi ve emir akışı]
    D --> H[Alarm değerlendirmesi ve olay geçmişi]
    E --> I[Strateji testi ve sonuç dosyası]
```

### 5.1 Kaynak ve veri kimliği

- `InstrumentKey` varlık sınıfı, borsa/MIC, kontrat, fiyat birimi, fiyat adımı ve takvim kimliğini taşır. Sağlayıcının sembolü ve listelenen borsa ayrı alanlardır. IEX ve SIP aynı kapsam kimliğini paylaşmaz. Endeks, kontrat ve işlem gören hisse ayrı enstrümandır.
- `FeedIdentity` sağlayıcı, feed kapsamı, kanal, haklar, normal/uzatılmış seans ve düzeltme biçimini taşır. `Event` doğal kimlik ve varsa sırası, olay zamanı, sunucuya geliş, normalleştirme durumu ve revizyonu taşır. Nanosaniye ve büyük sıra numaraları JSON’da ondalık metin olarak gönderilir. Tarayıcı sayaçları yerel monotonik saatten okunur.
- `Bar` açılış/son zaman damgası, OHLCV, seans, geçici veya kesinleşmiş durum ve revizyonla kaydedilir. Piyasa kapalı, duraklatılmış, gecikmeli, yeniden eşitleniyor ve kapsam yok ayrıdır. Hisse seansları tatil, yarım gün ve yaz saati değişimine göre belirlenir. İptal ve düzeltme günlükleri ilk verinin üzerine sessizce yazılmaz.
- `Coverage` doğrulanmış başlangıç ve bitiş, boşluklar, örnekleme çözünürlüğü ve kalite kökenini içerir. Crocodile’ın mevcut doğal/türetilmiş/sentetik/kullanılamaz veri şeması kullanılır. Sağlayıcının doğrulanmamış fiyat yaşı, `observedAt` ya da veri çekme saatiyle ikame edilmez.
- Otomatik eşleme, grafiğe uygun en eksiksiz yetkili kaynak ve seansı seçer. Örneğin canlı ve geçmiş hisse aynı Alpaca feed’i ve ham fiyat biçimindeyse birleşir. Bir kanal yoksa kapsamı gösterilir. Başka kaynağa geçiş açıkça işaretlenir ve serinin geçmiş-canlı birleşim noktası korunur.

### 5.2 Geçmiş, canlı ve çizim

Bir sembol açıldığında ortak istemci akışı aynı yetkili feed’e abone olur ve kapsama anahtarıyla yerel görünümü okur. Geçmiş istenirken canlı olaylar tamponlanır. Sağlayıcının kimlikleriyle örtüşme giderilir, boşluk durumunda yeniden eşitleme yapılır ve ancak kapsama doğrulandıktan sonra güncel durum yayınlanır. Tarih sayfaları en eski doğal kayıtla istenir. Yeni sayfa gelince görünür zaman ve imleç konumu sabit kalır. Bar kapanışını sağlayıcı veya seans kuralı belirler. Son işlem yeni muma aitken kapanmış mum değişmez.

Panelin kalıcı kimliği, sembol veya aralık değişince bile korunur. Panel varsayılan olarak yalnızca görüntülenen aralığı çizer. Göstergelerin ısınma geçmişi ayrıca alınır. Ham olaylar arşiv hattına kaydedilir. İstemci, tek karede gereken son değişimi çizer. Yük arttığında boyama bir karede birleştirilebilir ve bu sayaçla ölçülür. Ham olay, alarm veya replay hattında sessiz veri atlama oluşursa kapsama bozulmuş sayılır. Büyük arşiv taramaları ve hesaplama yoğun işler kullanıcı arayüzünden ayrı yürür.

Fiyat çizgisi seçili serinin gerçek açık mumuna bağlanır. Kaynak yalnızca kotasyon verdiğinde son fiyat başlıkta, son mum değeri eksende ayrı görünür. Sembol başlığı kısa kod ve gerektiğinde para birimiyle gösterilir. Seans göstergesi, kaynak yaşı ve ayrıntı tek küçük menüye girer. Grafik yanında tek satırlık araç barı, yandan açılan ayarlar, sürükle bırakla boş alanı dolduran düzen, fare ve klavye ile geri alma birlikte tasarlanır. Ekran alanı testi, uygulama üst çubuğu ve kenar çubuğu dışındaki grafik çalışma alanının en az %95’inin tek ve çift panelli tipik masaüstü görünümünde grafiğe ayrılmasını hedefler. İki grafik her iki hücrede de mevcut yüksekliği kullanır.

Çizim modeli fiyat ve zaman çifti, aidiyet, kilit, grup, görünür aralık, stil, sürüm ve taşıma biriminden oluşur. İlk araç önceliği trend/ışın, yatay alarm seviyesi, kanal, Fibonacci retracement/extension, ölçüm, pozisyon risk kutusu ve bağlantılı etiket. İkinci teslimde sabit ve seansa bağlı VWAP, Anchored Volume Profile, çok noktalı formasyon, magnet tercihleri ve toplu düzen. Kullanıcı sembol, panel veya çalışma alanı bazında çizim kapsamı seçebilir. Çizimler ekran pikseline göre kaydedilmez.

### 5.3 Emir akışı ve arşiv

- Binance’te yön bilgisi taşıyan gerçek işlemler ve borsanın yönlü mum hacmi kullanılır. Hesaplar aynı aralık ve kapsama sabitlenir. `Alış - Satış` delta, toplam hacim ve kapsama tutarlı olmalı. `aggTrade` gruplanmış olaydır. Native taker yönü, bilinmeyen kısım ve yeniden hesaplanan değer ayrı gösterilir. [Binance Spot akış sözleşmesi](https://developers.binance.com/docs/binance-spot-api-docs/web-socket-streams)
- ABD ve BIST’te sağlayıcı doğrudan yön veriyorsa kullanılabilir. Eşzamanlı bid/ask veya fiyat kuralıyla sınıflanan işlem tahmindir. Yahoo alt mumla hesaplanan tahmin, çubuk veya ipucu düzeyinde çözünürlük ve son örnek saatini gösterir. Sıfır, örnek yokluğu ve yönü belirsiz hacim ayrı davranışlardır. [Alt mumla delta hesaplama referansı](https://www.tradingview.com/support/solutions/43000725057-volume-delta/)
- Yerel L2 defteri doğrulanabilir snapshot ve sıralı diff ile çalışır. Ağ kopması, sıra boşluğu ve eksik kayıt durumunda kesin derinlik statüsü durur. Ham statü, kontrol noktası ve doğrulanmış veri aralığı ayrı saklanır. Geçmişe inildiğinde son sağlam kontrol noktası ve devamındaki kayıtlar okunur. Piyasa geçmişini toplamak için sağlanan işlem arşivi, L2 geçmişi sağlamış sayılmaz. [Binance halka açık arşiv](https://github.com/binance/binance-public-data)
- Emir akışı varsayılan olarak seçili sembolün mevcut seansını veya son kullanılabilir dönemi açar. Seans, 1sa, 24sa, 7g ve özel aralık seçenekleri grafik başlığında görünür. Kümülatif delta için seçili dönem, footprint için kapsanan aralık tablo başlığında ayrı yazılır. Kullanıcı boş noktaya tıklayınca o zamanın veri durumu açıklanır.

### 5.4 Alarm, strateji ve taşınabilirlik

**Alarm.** Son işleme veya mum kapanışına dayalı tetik seçimi, otomatik uygun başlangıç ve anlaşılır Türkçe. Grafik seviyesi tıklanır, kısa panelde “Yukarı geçerse / Aşağı geçerse” ve tekrar tercihi gerekirse değişir. Yerel SQLite işlemi kural revizyonu, `sonDeğerlendirilenOlay`, tetikleme kimliği ve bekleyen bildirimi aynı işlemde kaydeder. Ağla gönderilen bildirimler yeniden denenir ve idempotent olay kimliği taşır. Bildirim hedefi tekilleştirme destekliyorsa kullanıcıya aynı olay bir kez gösterilir. Kullanıcı alarmın hangi fiyat ve koşulla tetiklendiğini görür. Önceki mum kapanışı kuralları taşınırken tetik türü korunur.

**Strateji.** Başlangıç ekranında “Ne zaman al?”, “Ne zaman sat?” blokları ve çalıştırma düğmesi. İleri panelde AND/OR, çoklu aralık, risk/komisyon/kayma, tutar/pozisyon, stop/hedef, yeniden örnekleme ve dönem ayırma. Aynı kural ağacı grafikte önizleme, alarm ve backtest için kullanılan ortak bir ifade şemasına derlenir. Kullanıcı grafiğinde yalnızca o anda kullanılabilen veriyle karar verilir. Her işlem için kural, sinyal zamanı, gerçekleşme nedeni ve varsayım görünür. Stop ve hedef aynı barda görüldüğünde kullanılan sıralama rapora yazılır. Piyasa boşlukları ve komisyon/kayma politikaları test edilir. Arayüzde ilerleme, tahmini veri belleği kullanımı ve iptal vardır. Genel amaçlı script çalıştırma ileri fazdır.

**Taşınabilir dosya.** Sürüm, panel düzeni, izleme listesi, çizimler, alarm tanımları, gösterge ve strateji blokları tek manifestte. Sağlayıcının depolama ve dışa aktarım hakkı uygunsa seçilen veri aralığı veya yerel arşiv referansı ve SHA-256 özeti eklenir. API anahtarı ve kişisel veri dosyaya girmez. Dry-run önizlemesi hangi nesnenin eklendiğini veya çakıştığını söyler. Başarısız içe aktarma kısmi durum bırakmaz. Tekrar edilen strateji, aynı veri ve ayarlarda aynı simüle işlemleri, aynı olay sırasını ve aynı özeti üretir. [TradingView grafik veri dışa aktarımı](https://www.tradingview.com/support/solutions/43000537255-how-to-export-chart-data/)

## 6. Sağlayıcılar, lisans ve bütçe

| Piyasa | Başlangıçta kullanılabilir yol | Açılma koşulu |
| --- | --- | --- |
| Binance Spot | Doğrudan yayın, herkese açık tarihsel işlemler ve yerel test kayıtları. | 0 TL ek abonelikle teknik doğrulama. Kurulumun yeniden dağıtma, arşivleme ve veri paylaşımı koşulları kullanıma göre ayrıca değerlendirilir. |
| ABD hisseleri | Yahoo REST ve varsa yetkili Alpaca IEX. IEX tek piyasa kapsamı. | Konsolide canlı SIP için yetkili hesap, geçmiş-canlı feed uyumu ve açık seans ölçümü. Yetki yoksa mevcut sorgulanan sağlayıcı açık etiketle kullanılır. |
| BIST | Kullanılabilir gecikmeli veri ve yerel arşivle sembol/seans doğrulaması. | Borsa İstanbul yetkili dağıtıcısı. Matriks gibi adaylarda görüntüleme, hesaplama/alarmlar, yerel saklama ve veri dışa aktarma yetkileri teyit edilir. L1/L2/L2+ ayrı seçim. |
| Forex, vadeli, opsiyon, tahvil | Var olan motor adaptörlerinin enstrüman bazlı kapsamı envantere alınır. | Sağlayıcı, kullanım hakkı ve veri aralığı doğrulanmadan canlı, yönlü işlem veya derinlik etiketi açılmaz. |

İlk dört aşama yerel test ve kripto kapsamı için **0 TL ek abonelik hedefiyle** yürütülebilir. Süre, disk ve donanım bir operasyon maliyetidir. ABD için 26 Kasım’da resmî belgedeki bireysel Alpaca Basic ücretsiz IEX, Algo Trader Plus ise **99 USD/ay**. Ürün olarak dağıtım, ek haklar ve vergiler ayrıca değerlendirilir. BIST ve diğer ticari feed’ler için yazılı teklif gerekir. Ücretli hesap, anahtar ekleme ve veri yayınlama ayrı kullanıcı kararlarıdır. [Alpaca piyasa veri planları](https://docs.alpaca.markets/us/docs/about-market-data-api) · [BIST veri dağıtımı](https://www.borsaistanbul.com/en/data/data-dissemination) · [BIST veri dağıtım sözleşmesi](https://www.borsaistanbul.com/en/data/data-dissemination/borsa-istanbul-data-distribution-agreement)

Arşiv kapasitesi, ilk 24 saatlik pilotta ölçülen olay/saniye × kodlanmış bayt/olay × saklama süresi ve sıkıştırma ile hesaplanır. Pilot önce BTC/USDT ile sınırlı. Defter ve trade arşivi için saklama sınırı ayrı olur. Disk kotasının %80’inde durum gösterilir. Veri hakkına uygun otomatik rotasyon ve devam eden strateji koşusunu koruyan dosya sabitleme test edilir.

## 7. Uygulama sırası ve teslimler

Süreler bir geliştiricinin yaklaşık iş günü tahminidir. Aynı anda yürüyebilen işler, veri yetkisi ve kullanıcı incelemesi nedeniyle takvimde değişebilir. Yerel araştırma sürümü için **8–12 hafta** planlama aralığı. Ücretli borsa yetkileri, küresel ürün kapsamı ve mağaza yayını bu tahmine dahil değildir.

| Aşama | Tahmin | Teslim | Çıkış kanıtı |
| --- | --- | --- | --- |
| **0. Referans ve yayın temeli** | 2–4 gün | 0.8.3 dosya manifesti, temiz derleme/kurulum komutu, testlerin çalışma ağacına alınması, ayar ve alarm şeması yedeği, ölçüm betiği. | Temiz dizinde paket açılır. İki başlatma ve yeniden başlatma testi geçer. Algoritma ve performans için deterministik örnekler ile canlı test ayrı çalışır. |
| **1. Tek veri hattı** | 5–9 gün | Ortak instrument/feed/coverage sözleşmesi, Bar ve Quote eşleştirme, kaynak ve seans durumu, aynı feed geçmiş-canlı bağlama. BTC önce, NVDA test akışı ve Yahoo geriye uyum. | Binance ve kayıtlı hisse örneklerinde açık mum, fiyat, gecikme, seans ve düzeltme kabul testleri. Veri kaynağı seçim kararı kayıtlı. |
| **2. Grafiğin akıcılığı ve çalışma alanı** | 6–10 gün | Ortak tarayıcı akışı, kalıcı panel kimliği, otomatik tarih sayfalama ön getirme, karma sembol düzeni, yandan Ayarlar ve grafik yerleşimi. Temel çizim iyileştirmesi. | Geçişte mevcut sembol fiyatı doğru kalır. Kaydırmadan sonra tarih sabit. 1 ve 4 panel performans kapısı, 8/16 panel yük raporu. |
| **3. Doğrulanabilir kripto emir akışı** | 8–13 gün | BTC trade ve L2 kayıt/replay, boşluk ve yeniden eşitleme, gerçek ve tahmini katman, CVD aralık seçici, footprint kapsama. | 24 saatlik pilot ve olay kaydı, kontrol noktası hash karşılaştırması, gap enjeksiyonu, hacim denkliği, local replay yeniden üretimi. |
| **4. Hızlı alarm ve açıklanabilir tetik** | 4–7 gün | Grafikten fiyat, kapanış ve liste kuralı, bildirim geçmişi, sunucu açıkken tarayıcı kapalı akış. | Bir olay iki gelince tek kayıt. Yeniden başlatmada biriktirilmiş bildirim ve kullanıcı verileri korunur. Kullanıcı görev testi. |
| **5. Strateji, arşiv ve taşınabilirlik** | 7–11 gün | Al/Sat başlangıcı, ileri bloklar, ayrı veri ve gerçekleşme varsayımları, kayıt→replay→strateji bağlantısı, sürümlü dışa aktarım. | Aynı veriyle yeniden çalıştırma özeti ve işlem listesi eşit. Gelecek bilgisi, yarım seans, boşluk, aynı mum stop/hedef ve çakışmalı içe aktarım testleri. |
| **6. Lisanslı hisse akışı** | Entegrasyon için 5–10 gün / pazar | ABD canlı yetkili kaynak, BIST ayrı feed. Gecikme, düzeltme, işlem hacmi ve defter kapsamı doğrulama. | Açık seansta aynı sağlayıcıyla tarih-canlı devamlılığı ve 30 dk ölçüm, veri hakları onayı, 429/bağlantı kaybı senaryoları. Yetkisiz modlar gizli fallback yapmaz. |
| **7. Geniş kapsam** | Dilim bazlı | Özel/tick/range mumlar, derin çizim araçları, tarayıcı, finansallar, opsiyonlar, bildirim/paket ekleri. | Önceki performans ve veri doğruluğu kapılarından geriye düşüş olmadan her özellik için kullanıcı görev testi. |

Aşama 0’ın uygulama sırası açık. İlk olarak yayımlanmış ZIP ve mevcut çalışma ağacını stabil referans olarak kaydet. İkinci olarak derleme, test ve paket manifestini aynı projede çalıştır. Üçüncü olarak izole bir durum dizininde yeni açılış ve eski durumdan geçişi sınayıp gerçek zaman ve çizim ölçümünü ayır. Dördüncü olarak bulguları sürüm raporuna bağla. Bu teslimle beraber Aşama 1’in ilk dikey diliminde BTC/USDT için tek feed kimliği, doğru açık/kapanmış mum ve boşluklu reconnect tamamlanır. NVDA ile aynı kodun seans sınırı testi çalışır. Üretimde yetkili Alpaca veya BIST verisini etkinleştirmek için ilgili şartlar ayrıca sağlanır.

### Değişecek mevcut bileşenler

| Sorumluluk | Başlangıç noktası | Sınır |
| --- | --- | --- |
| Veri tipi, takvim, etiket | `src/crocodile/core/schema`, `core/markets`, `core/coverage`, `studio/market.py`, `studio/stocks.py` | Motorun mevcut record biçimlerini ve arşivlerini okur. Studio sürümlü JSON adaptörü ekler. |
| Canlı taşıma ve açık mum | `studio/live.py`, `studio/equity_live.py`, `studio/src/live-feed.ts`, `studio/src/Workspace.tsx` | Sağlayıcı başına bağlantılar, istemci başına ortak akış, anlık görüntü/kurtarma sözleşmesi. |
| Grafik ve ayarlar | `studio/src/main.tsx`, `Chart.tsx`, `Drawings.tsx`, `chart-cache.ts` | Zaman ölçeği ve çizim etkileşimi uygulama katmanında. Sağlayıcı seçimi politika katmanında. |
| Native arşiv | `src/crocodile/core/capture`, `core/replay`, `crypto/exchanges/binance`, `studio/flow.py` | Depolama ve order book mantığını motordan yeniden kullan. |
| Alarm ve strateji | `studio/alert_service.py`, `strategy_data.py`, `backtest.py` | Gerektiğinde kapanış anı ve çalışma varsayımları paylaşılır. Emir ve bildirim davranışları ayrı kalır. |
| Test ve sürüm | `studio/tests/`, çalışma alanındaki `work/qa/`, `work/package_studio.py` | İzole kurulum ve arşivle test. Kullanıcının açık sunucusu, ayarları ve alarm DB’si doğrulanan yükseltmeye kadar kendi portunda kalır. |

## 8. Ölçülebilir kabul koşulları

| Kontrol | Hedef | Deney |
| --- | --- | --- |
| Sıcak sembol veya aralık değişimi | Doğru sembol ve aralık çizilmiş halde p95 ≤150 ms | Referans Windows ve aynı tarayıcı sürümü. En az 30 geçiş. Veri hazırlanması, ilk doğru görsel ve geçiş süresi ayrı. |
| Soğuk açılış | Yerel önbellek p95 ≤300 ms. Sağlayıcıdan ilk yanıt ayrı raporlanır. | En az 10 temiz başlangıç. Diskten ve sıfır önbellekten başlatma ayrı. |
| Yerel gerçek zaman | Sunucuya gelişten boyamaya p95 ≤50 ms tek panel, ≤85 ms dört panel | İşlem ve çizim örnekleri aynı sıra kimliğiyle bağlanır. Kaynak zamanı→sunucu saati ayrıca ölçülür. |
| Grafik etkileşimi | 1/4 panel kaydırma ve imleç p95 kare aralığı ≤20 ms, p99 ≤35 ms | 60 Hz sınıfı referans koşulu, 4 grafik ve 40.000 yüklü bar hedefi. 8 ve 16 panelin yükü ayrıca hesaplanır. |
| Fiyat tutarlılığı | Aynı feed’in son kotasyonu tüm desteklenen aralıklarda aynı. Açık mum kapanışı aynı aralıkta ve fiyat adımı hassasiyetinde doğru. | ETH/BTC, NVDA, THYAO ve özel seans örnekleri. Açılış, kapanış, yarım gün, DST, bölünme ve doldurulamayan boşluk. |
| Kapsama bütünlüğü | Kontrollü 10.000 olayda ham kayıp ve çift sayım 0. Enjekte edilen tüm boşluklar raporda. | Tekrarlı, sırasız, geç revizyonlu, bağlantısı kesilen ve 429 ile yavaşlayan kaynak fixture’ları. Yerel simülasyon ve açık piyasa örneği ayrı. |
| Replay ve delta | Aynı ham kayıt aynı sonuç özetini üretir. Yönlü hacimler toplamla tutarlı. Bilinmeyen yön ve kapsam dışı dönem ayrı görünür. | Sağlayıcı toplamı ve aynı feed ile yeniden hesaplama. 1m/5m tahmin etiketi ayrıca sınanır. |
| Hızlı alarm | Fiyat seviyesi seçildikten sonra en çok 2 etkileşim, kullanıcı görev testinde p90 ≤5 sn. Reconnect veya restart duplicate tetiklemez. | 3–5 kullanıcıyla fiyat, durum ve hatalı seviye senaryosu. Makine gecikmesi ve kullanıcı görevi ayrı. |
| Yükseltme ve düzen | Eski çizimler, düzenler ve alarmlar korunur. Bozuk içe aktarma kısmi kayıt bırakmaz. | 0.8.3→aday→geri dönüş, izole SQLite ve tarayıcı profili; mobil ve klavye kontrolü. |

Aşama raporu, commit/kaynak referansı, SHA-256, tarayıcı ve makine, fixture aralığı, gerçek seans bilgisi, başarı/başarısız kabul ölçütleri, görseller, canlı veya tahmini veri kapsamı ve bilinen sapmaları içerir. Canlı kaynaktan alınan örnek, borsa ve sağlayıcı gecikmesini ayrıca gösterir. Hedefler ölçüm tamamlanınca güncellenir. Kapıları geçemeyen özellik kullanım durumuyla raporlanır ve yeni paket aktif düzene bağlanmadan önce düzeltme veya ayrı test yayınına alınır.

## 9. Riskler, geri dönüş ve onay

| Risk | Önlem | Karar |
| --- | --- | --- |
| Hisse fiyatı birkaç saniye yaşlı kalıyor | Sağlayıcının zaman damgasını, Crocodile’a geliş ve boyama süresini ayrı ölç. REST sorgu sıklığını feed’in gerçek akışıyla karıştırma. | Yetkili canlı kaynak şartlarını doğrula. Yetki yoksa yalnızca ölçülen Yahoo yenileme davranışı gösterilir. |
| Grafik geçişi eski seri ve alarmı karıştırıyor | `InstrumentKey + FeedIdentity + Revision` filtreleme, panel kimliği, asenkron istek iptali, geçmiş imleci. | Kapanış ve geçiş fixture’ları geçene kadar yeni veri sözleşmesini mevcut çalışma alanında varsayılan yapma. |
| Derinlik eksikleri görünmez oluyor | Snapshot/diff sıra denetimi ve uygun yerlerde kayıttan telafi. Kurtarılamayan alan arşivde boşluk olarak kalır. | Kesin L2 veya tick replay kapsamı yalnızca doğrulanmış aralık için ilan edilir. |
| Yeni araçlar ekranı tekrar karmaşıklaştırıyor | Önce grafikten yapılan günlük görevler, ileri ayarlar yandan veya katlanır. İlk kullanıcı denemelerinde arama, alarm ve backtest görevleri zamanlanır. | İhtiyaç veya ölçülmüş kazanım göstermeyen kontrol ana ekrana eklenmez. |
| Sağlayıcı veya paket değişiminde erişim kesiliyor | Önce izole port ve durum dizini. Sürüm manifesti, yedek ve şema geçişi doğrula. Geçici ağ hatasında kaynak durumu görünür. | Aktif kurulum doğrulama kapısından sonra güncellenir. Başlangıç paketi ve durum yedeği geri dönüş noktasıdır. |

Onaylanan uygulama kapsamı **Aşama 0 ve Aşama 1’in BTC/USDT + NVDA veri tutarlılığı dilimi**. Ücretli piyasa verisi, veri dağıtımı ve geniş özellik dilimleri ilgili karar kapısında değerlendirilir. Kullanıcı incelemesinden çıkan değişiklikler, bu plan ve kabul ölçütleri üzerinde işlenir.

## 10. İlk teslimin kanıtı

**0.9.0 paketi:** 422 dosya. SHA-256 `6b46547613ffa1dd001d4351f87245fa46ba1dcaf971199412cc7e91b2505827`. Aynı yerel girdilerden üretilen iki arşiv bayt düzeyinde eşit. İzole yükseltmede paketlenmiş altı web dosyası ve 0.8.3’te oluşturulan bir test alarmı doğrulandı. Ruff ve 77 Python testi geçti. Paketleme ve ölçüm araçları Studio kaynak ağacında.

| Kontrol | İlk teslim sonucu |
| --- | --- |
| NVDA kaynağı | Yahoo günlük ve 1 dk açık mumları, aynı Yahoo kotasyonuyla doğrulandı. Alpaca IEX işlemi kontrollü tarayıcı testinde ayrı Akış görünümünde kaldı. Gerçek NVDA kontrolü 26 Kasım tatilinde günlük geçmiş ve son kotasyonu kapsadı. |
| BTC veri kaybı | Enjekte edilen sıra boşluğunda geçici mum kaldırıldı. Uygulama aynı Binance feed’inden son mumları yeniden istedi ve yeni doğal mum gelene kadar yetim işlemi çizmedi. Boşluk uyarısı akış devam ederken görünür kaldı. |
| BTC otomatik geçmiş | Gerçek piyasa verisinde 650 → 1.300 → 1.950 bar. Görünür konum korundu ve haftalık kaynaktaki bitiş bir kez bildirildi. |
| Yerel süreler | 10 temiz başlatma p95 **254,6 ms**. 30 sıcak zaman aralığı geçişi p95 **84,4 ms**. Başlangıç 0.8.3 örneğinde sırasıyla **255,9 ms** ve **67,0 ms**. İki koşu aynı Edge 158, 1440 × 900 ekran ve AMD Ryzen 7 PRO 5750G cihazda sabit veriyle yapıldı. |

İlk veri dilimi kaynak tutarlılığı ve bağlantı kurtarmasına odaklandı. P2 performans çalışması, sıcak geçişteki p95 farkını tekrarlı karşılaştırmayla inceleyecek. Aynı feed’den Alpaca geçmiş-canlı birleşimi, hakları doğrulanmış canlı BIST ve L2 olay arşivi sonraki aşamaların teslimidir.
