import type { Messages } from '../index';

/** Turkish (tr-TR) message catalog. Mirrors en.ts exactly. */
export const tr: Messages = {
  consent: {
    title: 'Gizlilik tercihiniz',
    body: 'İnsanların başlamasına neyin yardımcı olduğunu görmek için gizliliğe duyarlı analiz kullanmak istiyoruz. Siz seçim yapana kadar hiçbir şey yüklenmez ve bunu istediğiniz zaman değiştirebilirsiniz.',
    acceptAll: 'Kabul et',
    decline: 'Reddet',
    preferences: 'Tercihler',
    save: 'Seçimleri kaydet',
    privacyLink: 'Gizlilik politikası',
    cookiesLink: 'Çerez politikası',
    categories: {
      analyticsLabel: 'Ürün analitiği',
      analyticsDesc: 'Katılımı iyileştirmek için gizliliğe duyarlı kullanım istatistikleri. Reklam yok, asla satılmaz.',
      marketingLabel: 'Pazarlama',
      marketingDesc: 'Hangi kampanyaların gerçekten fayda sağlayan kişileri getirdiğini ölçmemize yardımcı olur.',
    },
  },
  chrome: {
    nav: {
      features: 'Özellikler',
      pricing: 'Fiyatlandırma',
      customers: 'Müşteriler',
      docs: 'Dokümanlar',
    },
    cta: {
      signIn: 'Giriş yap',
      getStarted: 'Ücretsiz başla',
    },
    localeSwitcherLabel: 'Dil',
    themeToggleLabel: 'Açık veya koyu temayı değiştir',
    menuLabel: 'Gezinme menüsü',
    footer: {
      tagline: 'Kendi kendine çalışan dijital tabela. AB’de üretildi.',
      groups: {
        product: 'Ürün',
        useCases: 'Kullanım alanları',
        company: 'Şirket',
        legal: 'Yasal',
      },
      links: {
        features: 'Özellikler',
        pricing: 'Fiyatlandırma',
        docs: 'Dokümanlar',
        changelog: 'Değişiklikler',
        restaurants: 'Restoranlar ve kafeler',
        retail: 'Perakende',
        office: 'Ofis karşılama',
        about: 'Hakkımızda',
        customers: 'Müşteriler',
        contact: 'İletişim',
        privacy: 'Gizlilik',
        terms: 'Koşullar',
        security: 'Güvenlik',
        cookies: 'Çerezler',
        cookieSettings: 'Çerez ayarları',
      },
      copyright: (year: number) =>
        `© ${year} Vewport. Tüm hakları saklıdır.`,
      version: 'v0.1 · herkese açık beta',
    },
  },
  home: {
    hero: {
      badge: 'Şimdi herkese açık betada — 1 ekrana kadar ücretsiz',
      title: 'Ekranı değiştirmek için ekranın başına gitmeyin.',
      subtitle:
        'Oynatıcı URL’sini herhangi bir ekranda açın — akıllı bir TV, eski bir dizüstü, tezgâhın arkasındaki 35 €’luk bir Raspberry Pi — ve 6 karakterlik bir kod girin. Artık masanızdan yönettiğiniz bir ekran. Tasarlayın, planlayın; siz işinize bakarken o kendi kendine oynamayı sürdürür.',
      ctaPrimary: 'Ücretsiz başla',
      ctaSecondary: 'Nasıl çalıştığını gör',
      disclaimer: 'Kredi kartı yok. 100 MB medya. 1 ekran. 1 ay ücretsiz.',
      heroTrust: [
        'Varsayılan olarak AB’de barındırılır',
        'Ekran başına lisans yok',
        'Zaten sahip olduğunuz donanımda çalışır',
      ] as const,
    },
    problem: {
      eyebrow: 'Mevcut durum',
      heading: 'Tabela yazılımı sizi gereksiz yere çalıştırır.',
      subheading:
        'Vewport’tan önce bir ekranı güncellemek genellikle şunlardan biri anlamına gelir — ve araçların çoğu yalnızca birini çözer.',
      points: [
        {
          title: 'Biri USB bellekle oraya gider',
          copy: 'Menü değişti, bu yüzden birinin ekranı güncellemek için fiziksel olarak oraya gitmesi gerekir — her seferinde, her lokasyon için.',
        },
        {
          title: 'Bir ekran söner ve kimse fark etmez',
          copy: 'Pano yok, uyarı yok — bir şeylerin yanlış gittiğinin ilk işareti, vitrindeki kararmış ekrandan bahseden bir müşteridir.',
        },
        {
          title: 'Her yeni ekran bir kutu ve bir kayıt demektir',
          copy: 'Satın alınıp gönderilip yapılandırılması gereken özel bir medya oynatıcı, artı tek bir piksel değişmeden önce BT’ye açılan bir kayıt.',
        },
      ],
    },
    trust: {
      eyebrow: 'Şunlar için',
      categories: [
        'Restoranlar',
        'Perakende',
        'Ofisler',
        'Okullar',
        'Sağlık',
        'Konaklama',
      ],
    },
    featureGrid: {
      heading: 'Bir tabela platformunun iyi yapması gereken üç iş.',
      subheading:
        'Bir ekran hazırlayın, ne zaman görüneceğine karar verin ve açık kalacağına güvenin. Çoğu araç bu üçünden yalnızca birinde iyidir. Vewport her birini şöyle ele alıyor.',
      items: [
        {
          title: 'Tasarımcı olmadan ekran hazırlayın',
          copy:
            'Tarayıcıda bir şablonu ya da boş bir tuvali açın, logonuzu ve bir fotoğrafı bırakın, öğeleri hizalanana dek sürükleyin — kılavuzlar sizin için yerine oturtur. Kaydedin, yeniden kullanın; ekipteki bir sonraki kişi boş bir sayfadan değil, sizin sürümünüzden başlasın.',
        },
        {
          title: 'Ne zaman görüneceğine karar verin',
          copy:
            'Bir ekrana kahvaltı panosunu 11:00’e kadar, öğle menüsünü 14:00’e kadar, ardından akşam döngüsünü göstermesini söyleyin. Bir kez ayarlayın. Aynı kuralları tek bir ekrana ya da koca bir gruba yöneltin — kafeler kimse kumandaya dokunmadan birlikte geçiş yapsın.',
        },
        {
          title: 'Zaten duvarda olanla çalıştırın',
          copy:
            'Oynatıcı bir web sayfasıdır; bu yüzden akıllı bir TV, HDMI’ye bağlı eski bir dizüstü, bir Raspberry Pi ya da kiosk modundaki bir tablet, hepsi çalışır — 6 karakterlik bir kodla eşleştirilir, kurulacak hiçbir şey yoktur. Wi-Fi kesilirse önbelleğe alınan döngüyü oynatmayı sürdürür ve bağlantı dönünce yeniden eşitlenir.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'Nasıl çalışır',
      heading: 'Üç adımda, eşleştirilmemiş bir TV’den canlı bir ekrana.',
      subheading:
        'Kurulum yok, postayla gelen bir kutu yok, BT’ye açılan bir kayıt yok. Ekranı eşleştirin, göstereceğini hazırlayın, ne zaman göstereceğini ayarlayın — sonra ona dokunmayın.',
      steps: [
        {
          title: 'Ekranı eşleştirin',
          copy:
            'TV’de, dizüstüde, Pi’de ya da tablette oynatıcı URL’sini açın ve panonuzdaki 6 karakterlik kodu girin. Birkaç saniye içinde çevrimiçi olur. Uygulama mağazası yok, cihaz başına lisans yok, kaydedilecek MAC adresi yok.',
        },
        {
          title: 'Göstereceğini hazırlayın',
          copy:
            'Bir şablonla ya da boş bir tuvalle başlayın, medya ekleyin ve öğeleri yerine oturtun. Tüm ekibin yeniden kullanabileceği bir tasarım olarak kaydedin; böylece ikinci ekran sıfırdan başlamak yerine dakikalar alsın.',
        },
        {
          title: 'Ne zaman göstereceğini ayarlayın, sonra çekilin',
          copy:
            'Gün içi saat ve yinelenen kurallar ekleyin, tek bir ekrana ya da bir gruba gönderin; Vewport bunu gözetimsiz çalıştırır — bir ağ kesintisi boyunca oynatmayı sürdürür ve bağlantı dönünce kendi kendine yeniden eşitlenir.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Fiyatlandırma',
      heading: 'Çalışma alanı başına sabit fiyat — asla ekran başına değil.',
      lead: 'Üç sabit plan, ya da 5 €/ekrandan kendi planınızı oluşturun. Asla koltuk başına ücret yok.',
      compareLink: 'Tüm planları ve Custom yapılandırıcısını karşılaştırın',
    },
    compatibility: {
      eyebrow: 'Ekranım çalışır mı?',
      heading: 'Bir web tarayıcısı açıyorsa, Vewport’u çalıştırır.',
      subheading:
        'Oynatıcı bir web sayfasıdır, bu yüzden çoğu modern ekran zaten uygundur. Donanım satmıyoruz — zaten sahip olduğunuz ekranlarda çalıştırın ya da kendi başına internette gezinemeyenlere 35 €’luk bir cihaz ekleyin.',
      worksLabel: 'Vewport’u doğrudan çalıştırır',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Oynatıcı URL’sini panelin yerleşik tarayıcısında ya da URL başlatıcısında açın.',
        },
        {
          title: 'LG webOS',
          copy: 'Oynatıcı URL’sini yerleşik tarayıcıda ya da URL başlatma uygulamasında açın.',
        },
        {
          title: 'Android SoC & Android TV',
          copy: 'Chrome ya da herhangi bir kiosk tarayıcısı — Amazon Fire TV çubukları dahil.',
        },
        {
          title: 'ChromeOS, Chromebox & Chromecast',
          copy: 'Bir Chromebox’ı kiosk modunda çalıştırın ya da oynatıcı URL’sini ekrana yayınlayın.',
        },
        {
          title: 'Herhangi bir HTML5 ekran',
          copy: 'Akıllı TV’ler, mini-PC’ler, 35 €’luk bir Raspberry Pi ya da kiosk modundaki bir tablet.',
        },
      ],
      fallbackLabel: 'Tarayıcısı olmayan ekran mı?',
      fallbackCopy:
        'Yalnızca HDMI girişi olan çıplak bir panel de çalışır — küçük bir tarayıcı cihazı ekleyin (bir Raspberry Pi, bir Android / Fire TV çubuğu ya da bir mini-PC), oynatıcı URL’sini bir kez açın ve onu diğer ekranlar gibi eşleştirin.',
      note: 'Kurulacak yerel uygulama yok, uygulama mağazasına gönderim yok, cihaz başına lisans yok — oynatıcı yalnızca bir URL.',
    },
    faq: {
      heading: 'En çok sorulanlar, yanıtlandı.',
      seeMorePrefix: 'Daha fazlası',
      seeMoreLink: 'fiyat SSS’sinde',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'Hangi donanıma ihtiyacım var?',
          a: 'Modern bir web tarayıcısı çalıştıran her şey — oynatıcı yalnızca bir web sayfasıdır. Samsung (Tizen/SSSP) ve LG (webOS) signage panelleri, Android SoC ekranlar, ChromeOS ya da Chromecast, akıllı TV’ler, 35 €’luk bir Raspberry Pi, mini-PC’ler ve kiosk modundaki tabletler hepsi çalışır. Bir panelde yalnızca HDMI girişi varsa ve tarayıcı yoksa, ucuz bir tarayıcı cihazı takın (bir Pi, bir Fire TV çubuğu ya da bir mini-PC). Satın alınacak bir Vewport kutusu yok ve cihaz başına lisans yok.',
        },
        {
          q: 'Ekran eşleştirme nasıl çalışır?',
          a: 'Ekranda oynatıcı URL’sini açın, panoda gösterdiğimiz 6 karakterlik kodu yazın, tamam. Mağazadan kurulum yok, cihaz başına lisans yok, MAC adresi kilidi yok. Donanım değişirse yeni ekrana saniyeler içinde yeniden eşleştirin.',
        },
        {
          q: 'İnternet kesilince ne olur?',
          a: 'Oynatıcı önbelleğe alınan zamanlama ve içeriklerle çalışmaya devam eder — menünüz «sinyal yok» ekranına dönmez. Ağ geri geldiğinde oynatıcı arka planda yeniden eşitlenir.',
        },
        {
          q: 'Verilerim nerede saklanıyor?',
          a: 'Varsayılan olarak AB’de barındırılır (ekip AB’de). Uyumluluk ekibiniz sunucuları kendi altyapınızda istiyorsa, Odoo dağıtımıyla kendi sunucunuzda barındırma birinci sınıf bir seçenektir.',
        },
        {
          q: 'Nasıl yardım alırım?',
          a: 'Her ücretli planda e-posta; Pro’da e-posta + canlı sohbet; Business’ta 4 saatlik SLA; Custom’da özel bir CSM. Dokümantasyonu bir satış görüşmesinin arkasına saklamayız.',
        },
      ],
    },
    cta: {
      heading: 'İlk ekranınızı bu öğleden sonra yayınlayın.',
      subheading:
        'Birisi sipariş imzalamadan önce mekânınızda çalıştığını kanıtlamaya yetecek kadar — 1 ekrana ve 100 MB medyaya kadar 1 ay boyunca ücretsiz.',
      button: 'Ücretsiz başla',
    },
  },
  contact: {
    eyebrow: 'İletişim',
    title: 'Bize ulaşın.',
    intro: 'Neye ihtiyacınız olduğunu yazın, doğru ekip yanıtlasın. E-postayı mı tercih edersiniz? Aşağıdaki kutulardan birine yazın.',
    labelName: 'Adınız',
    labelEmail: 'İş e-postası',
    labelCompany: 'Şirket',
    labelTopic: 'Konu nedir?',
    labelMessage: 'Mesaj',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'siz@sirket.com',
    placeholderCompany: 'Şirketiniz',
    placeholderMessage: 'Kaç ekran, nerede ve ne göstermesini istiyorsunuz.',
    topicSales: 'Satış ve demolar',
    topicSupport: 'Destek',
    topicSecurity: 'Güvenlik',
    topicOther: 'Başka bir konu',
    optionalTag: '(isteğe bağlı)',
    submit: 'Mesaj gönder',
    sending: 'Gönderiliyor…',
    successTitle: 'Mesaj gönderildi.',
    successBody: 'Bize ulaştığınız için teşekkürler — kısa süre içinde e-posta ile döneceğiz.',
    errorRequiredName: 'Lütfen adınızı girin.',
    errorRequiredEmail: 'Lütfen e-postanızı girin.',
    errorInvalidEmail: 'Lütfen geçerli bir e-posta adresi girin.',
    errorRequiredMessage: 'Lütfen bir mesaj yazın.',
    errorMessage: 'Mesajınız gönderilirken bir sorun oluştu. Lütfen tekrar deneyin veya doğrudan bize e-posta gönderin.',
    emailFallbackHeading: 'E-postayı mı tercih edersiniz?',
    salesHeading: 'Satış ve demolar',
    salesBody: 'Fiyat soruları, özel plan teklifleri, 5+ ekranlı ekipler için demolar.',
    supportHeading: 'Destek',
    supportBody: 'Mevcut müşteri desteği. Yanıt süresi plana göre değişir (her ücretli planda e-posta; Business planında 4 saatlik SLA).',
    securityHeading: 'Güvenlik',
    securityBody: 'Güvenlik açığı bildirimi. Lütfen yeniden oluşturma adımlarını ekleyin; 48 saat içinde onaylıyoruz.',
    pressHeading: 'Basın ve iş ortaklıkları',
  },
  docs: {
    index: {
      eyebrow: 'Dokümantasyon',
      title: 'Ekranlarınızı kurun ve çalıştırın.',
      subtitle:
        'İlk yüklemenizden filo genelindeki zamanlamalara kadar her şey için adım adım kılavuzlar — operatörler için yazıldı, kod yazmak gerekmez.',
      breadcrumb: 'Dokümanlar',
      modelHeading: 'Vewport parçaları nasıl birleşir',
      modelSubheading: 'İçerik, bir kitap gibi katman katman oluşur.',
      modelAnalogyLabel: 'Benzetme',
      groups: {
        getStarted: 'Başlayın',
        build: 'İçeriğinizi oluşturun',
        operate: 'Ekranlarınızı çalıştırın',
        administer: 'Yönetin',
      },
    },
    article: {
      allGuides: 'Tüm kılavuzlar',
      onThisPage: 'Bu sayfada',
      back: 'Dokümanlara dön',
      prevNext: 'Kılavuz gezinmesi',
      previous: 'Önceki',
      next: 'Sonraki',
      openApp: 'Vewport’u aç',
      openAppPrompt:
        'Denemeye hazır mısınız? Ücretsiz bir çalışma alanı oluşturun ve adım adım ilerleyin.',
      englishNote:
        'Bu kılavuz henüz çevrilmedi — İngilizce sürümü gösteriliyor.',
    },
  },
};
