import type { Messages } from '../index';

/**
 * Polish (pl-PL) message catalog. Mirrors en.ts exactly.
 * Best-effort translation pending a native review pass (Slavic).
 */
export const pl: Messages = {
  consent: {
    title: 'Twój wybór dotyczący prywatności',
    body: 'Chcielibyśmy korzystać z analityki przyjaznej prywatności, aby zobaczyć, co pomaga w rozpoczęciu. Nic nie ładuje się, dopóki nie dokonasz wyboru, a możesz go zmienić w każdej chwili.',
    acceptAll: 'Akceptuję',
    decline: 'Odrzuć',
    preferences: 'Preferencje',
    save: 'Zapisz wybory',
    privacyLink: 'Polityka prywatności',
    cookiesLink: 'Polityka plików cookie',
    categories: {
      analyticsLabel: 'Analityka produktu',
      analyticsDesc: 'Przyjazne prywatności statystyki użycia, aby ulepszyć wdrożenie. Bez reklam, nigdy nie sprzedawane.',
      marketingLabel: 'Marketing',
      marketingDesc: 'Pomaga nam mierzyć, które kampanie przyciągają osoby, które naprawdę odnoszą korzyść.',
    },
  },
  chrome: {
    nav: {
      features: 'Funkcje',
      pricing: 'Cennik',
      customers: 'Klienci',
      docs: 'Dokumentacja',
    },
    cta: {
      signIn: 'Zaloguj się',
      getStarted: 'Zacznij za darmo',
    },
    localeSwitcherLabel: 'Język',
    themeToggleLabel: 'Przełącz motyw jasny lub ciemny',
    menuLabel: 'Menu nawigacji',
    footer: {
      tagline: 'Digital signage, które działa samo. Stworzone w UE.',
      groups: {
        product: 'Produkt',
        useCases: 'Zastosowania',
        company: 'Firma',
        legal: 'Informacje prawne',
      },
      links: {
        features: 'Funkcje',
        pricing: 'Cennik',
        docs: 'Dokumentacja',
        changelog: 'Zmiany',
        restaurants: 'Restauracje i kawiarnie',
        retail: 'Handel detaliczny',
        office: 'Recepcja biura',
        about: 'O nas',
        customers: 'Klienci',
        contact: 'Kontakt',
        privacy: 'Prywatność',
        terms: 'Warunki',
        security: 'Bezpieczeństwo',
        cookies: 'Pliki cookie',
        cookieSettings: 'Ustawienia plików cookie',
      },
      copyright: (year: number) =>
        `© ${year} Vewport. Wszelkie prawa zastrzeżone.`,
      version: 'v0.1 · beta publiczna',
    },
  },
  home: {
    hero: {
      badge: 'Teraz w becie publicznej — bezpłatnie do 1 ekranu',
      title: 'Zmień zawartość ekranu, nie podchodząc do ekranu.',
      subtitle:
        'Otwórz adres odtwarzacza na dowolnym wyświetlaczu — Smart TV, starym laptopie, Raspberry Pi za 35 € pod ladą — i wpisz 6-znakowy kod. Od tej chwili to ekran sterowany z biurka. Zaprojektuj go, ustaw harmonogram, a on odtwarza dalej samodzielnie, podczas gdy Ty zajmujesz się swoimi sprawami.',
      ctaPrimary: 'Zacznij za darmo',
      ctaSecondary: 'Zobacz, jak to działa',
      disclaimer: 'Bez karty. 100 MB mediów. 1 ekran. Bezpłatnie przez 1 miesiąc.',
      heroTrust: [
        'Domyślnie hostowane w UE',
        'Bez licencji na ekran',
        'Działa na sprzęcie, który już masz',
      ] as const,
    },
    problem: {
      eyebrow: 'Status quo',
      heading: 'Oprogramowanie do signage każe Ci ciężko pracować.',
      subheading:
        'Przed Vewport aktualizacja ekranu zwykle oznacza jedno z poniższych — a większość narzędzi rozwiązuje tylko jedno z nich.',
      points: [
        {
          title: 'Ktoś jedzie tam z pendrive’em',
          copy: 'Menu się zmieniło, więc ktoś musi fizycznie dojechać do ekranu, żeby go zaktualizować — za każdym razem, w każdej lokalizacji.',
        },
        {
          title: 'Ekran gaśnie i nikt o tym nie wie',
          copy: 'Brak panelu, brak alertu — pierwszym sygnałem, że coś jest nie tak, jest klient wspominający o czarnym ekranie w witrynie.',
        },
        {
          title: 'Każdy nowy ekran to pudełko i zgłoszenie',
          copy: 'Zastrzeżony odtwarzacz multimedialny do kupienia, wysłania i skonfigurowania, plus zgłoszenie do działu IT, zanim zmieni się choć jeden piksel.',
        },
      ],
    },
    trust: {
      eyebrow: 'Stworzone dla',
      categories: [
        'Restauracje',
        'Handel',
        'Biura',
        'Szkoły',
        'Ochrona zdrowia',
        'Hotelarstwo',
      ],
    },
    featureGrid: {
      heading: 'Trzy zadania, które platforma signage musi robić dobrze.',
      subheading:
        'Stwórz ekran, zdecyduj, kiedy ma się wyświetlać, i miej pewność, że nie przestanie działać. Większość narzędzi radzi sobie dobrze z jednym z tych trzech zadań. Oto jak Vewport zajmuje się każdym z nich.',
      items: [
        {
          title: 'Stwórz ekran bez projektanta',
          copy:
            'Otwórz szablon lub puste płótno w przeglądarce, wrzuć logo i zdjęcie, przeciągaj elementy, aż się ułożą — prowadnice przyciągają je za Ciebie. Zapisz, używaj ponownie, a kolejna osoba w zespole zaczyna od Twojej wersji, a nie od pustej strony.',
        },
        {
          title: 'Zdecyduj, kiedy ma się wyświetlać',
          copy:
            'Każ ekranowi pokazywać tablicę śniadaniową do 11:00, menu obiadowe do 14:00, a potem wieczorną pętlę. Ustaw raz. Skieruj te same reguły na jeden ekran lub całą grupę — kawiarnie przełączają się razem, bez sięgania po pilota.',
        },
        {
          title: 'Działa na tym, co już wisi na ścianie',
          copy:
            'Odtwarzacz to strona internetowa, więc Smart TV, stary laptop na HDMI, Raspberry Pi czy tablet w trybie kiosku — wszystko działa, sparowane 6-znakowym kodem, nic do instalowania. Gdy Wi-Fi zniknie, ekran dalej odtwarza zapisaną w pamięci pętlę i synchronizuje się ponownie, gdy sieć wróci.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'Jak to działa',
      heading: 'Od niesparowanego telewizora do działającego ekranu w trzech krokach.',
      subheading:
        'Bez instalatora, bez urządzenia wysyłanego pocztą, bez zgłoszenia do działu IT. Sparuj ekran, zbuduj to, co ma pokazywać, ustaw, kiedy ma to pokazywać — a potem zostaw go w spokoju.',
      steps: [
        {
          title: 'Sparuj ekran',
          copy:
            'Na telewizorze, laptopie, Raspberry Pi lub tablecie otwórz adres odtwarzacza i wpisz 6-znakowy kod z panelu. W kilka sekund jest online. Bez sklepu z aplikacjami, bez licencji na urządzenie, bez rejestrowania adresu MAC.',
        },
        {
          title: 'Zbuduj to, co ma pokazywać',
          copy:
            'Zacznij od szablonu lub pustego płótna, dodaj media i przyciągnij elementy na miejsce. Zapisz to jako projekt, który cały zespół może użyć ponownie, dzięki czemu drugi ekran zajmuje minuty, zamiast zaczynać od nowa.',
        },
        {
          title: 'Ustaw, kiedy ma to pokazywać, i odejdź',
          copy:
            'Dodaj reguły pory dnia i cykliczne, wyślij na jeden ekran lub grupę, a Vewport prowadzi to bez nadzoru — odtwarza dalej mimo przerwy w sieci i sam synchronizuje się ponownie, gdy połączenie wróci.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Cennik',
      heading: 'Stała cena za workspace — nigdy za ekran.',
      lead: 'Trzy stałe plany albo zbuduj własny od 5 €/ekran. Nigdy opłat za użytkownika.',
      compareLink: 'Porównaj wszystkie plany i konfigurator Custom',
    },
    compatibility: {
      eyebrow: 'Czy mój ekran zadziała?',
      heading: 'Jeśli otwiera przeglądarkę internetową, uruchomi Vewport.',
      subheading:
        'Odtwarzacz to strona internetowa, więc większość nowoczesnych ekranów już się kwalifikuje. Nie sprzedajemy sprzętu — uruchom go na ekranach, które już masz, albo dodaj urządzenie za 35 € do tych, które nie potrafią same przeglądać sieci.',
      worksLabel: 'Uruchamia Vewport bezpośrednio',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Otwórz adres odtwarzacza we wbudowanej przeglądarce panelu lub w jego launcherze URL.',
        },
        {
          title: 'LG webOS',
          copy: 'Otwórz adres odtwarzacza we wbudowanej przeglądarce lub w aplikacji uruchamiającej URL.',
        },
        {
          title: 'Android SoC i Android TV',
          copy: 'Chrome lub dowolna przeglądarka w trybie kiosku — w tym karty Amazon Fire TV.',
        },
        {
          title: 'ChromeOS, Chromebox i Chromecast',
          copy: 'Uruchom Chromebox w trybie kiosku albo prześlij adres odtwarzacza na ekran przez Chromecast.',
        },
        {
          title: 'Dowolny ekran HTML5',
          copy: 'Smart TV, mini-PC, Raspberry Pi za 35 € lub tablet w trybie kiosku.',
        },
      ],
      fallbackLabel: 'Ekran bez przeglądarki?',
      fallbackCopy:
        'Goły panel z samym wejściem HDMI też działa — dodaj małe urządzenie z przeglądarką (Raspberry Pi, kartę Android / Fire TV albo mini-PC), otwórz adres odtwarzacza raz i sparuj go jak każdy inny ekran.',
      note: 'Brak natywnej aplikacji do zainstalowania, brak zgłoszenia do sklepu z aplikacjami, brak licencji na urządzenie — odtwarzacz to po prostu adres URL.',
    },
    faq: {
      heading: 'Najważniejsze pytania, z odpowiedziami.',
      seeMorePrefix: 'Więcej w',
      seeMoreLink: 'FAQ cennika',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'Jakiego sprzętu potrzebuję?',
          a: 'Wszystkiego, co uruchamia nowoczesną przeglądarkę internetową — odtwarzacz to po prostu strona internetowa. Panele do digital signage Samsung (Tizen/SSSP) i LG (webOS), ekrany Android SoC, ChromeOS lub Chromecast, Smart TV, Raspberry Pi za 35 €, mini-PC i tablety w trybie kiosku — wszystko działa. Jeśli panel ma tylko wejście HDMI i nie ma przeglądarki, podłącz tanie urządzenie z przeglądarką (Pi, kartę Fire TV albo mini-PC). Nie ma żadnego urządzenia Vewport do kupienia ani licencji na urządzenie.',
        },
        {
          q: 'Jak działa parowanie ekranu?',
          a: 'Otwórz adres odtwarzacza na ekranie, wpisz 6-znakowy kod z panelu, gotowe. Bez instalacji ze sklepu, bez licencji na urządzenie, bez blokady adresu MAC. Sparuj nowy ekran w kilka sekund.',
        },
        {
          q: 'Co się dzieje, gdy zniknie internet?',
          a: 'Odtwarzacz dalej działa z zapisanym harmonogramem i zasobami — Twoje menu nie zmienia się w ekran „brak sygnału". Gdy sieć wróci, odtwarzacz synchronizuje się w tle.',
        },
        {
          q: 'Gdzie przechowywane są moje dane?',
          a: 'Domyślnie hostowane w UE (zespół jest w UE). Self-hosting to pełnoprawna opcja przez dystrybucję Odoo, jeśli Twój zespół ds. zgodności potrzebuje serwerów we własnej infrastrukturze.',
        },
        {
          q: 'Jak uzyskać pomoc?',
          a: 'E-mail w każdym płatnym planie; e-mail + czat na żywo w Pro; SLA 4 godziny w Business; dedykowany CSM w Custom. Nie ukrywamy dokumentacji za rozmową handlową.',
        },
      ],
    },
    cta: {
      heading: 'Opublikuj swój pierwszy ekran jeszcze dziś po południu.',
      subheading:
        'Bezpłatnie do 1 ekranu i 100 MB mediów przez 1 miesiąc — wystarczy, by udowodnić, że działa w Twojej przestrzeni, zanim ktokolwiek podpisze zamówienie.',
      button: 'Zacznij za darmo',
    },
  },
  contact: {
    eyebrow: 'Kontakt',
    title: 'Skontaktuj się z nami.',
    intro: 'Napisz, czego potrzebujesz, a odpowie właściwy zespół. Wolisz e-mail? Napisz na jedną ze skrzynek poniżej.',
    labelName: 'Twoje imię',
    labelEmail: 'Służbowy e-mail',
    labelCompany: 'Firma',
    labelTopic: 'Czego dotyczy sprawa?',
    labelMessage: 'Wiadomość',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'ty@firma.com',
    placeholderCompany: 'Twoja firma',
    placeholderMessage: 'Ile ekranów, gdzie i co mają wyświetlać.',
    topicSales: 'Sprzedaż i demo',
    topicSupport: 'Wsparcie',
    topicSecurity: 'Bezpieczeństwo',
    topicOther: 'Coś innego',
    optionalTag: '(opcjonalnie)',
    submit: 'Wyślij wiadomość',
    sending: 'Wysyłanie…',
    successTitle: 'Wiadomość wysłana.',
    successBody: 'Dziękujemy za wiadomość — wkrótce odpowiemy e-mailem.',
    errorRequiredName: 'Podaj swoje imię.',
    errorRequiredEmail: 'Podaj swój adres e-mail.',
    errorInvalidEmail: 'Podaj prawidłowy adres e-mail.',
    errorRequiredMessage: 'Wpisz wiadomość.',
    errorMessage: 'Coś poszło nie tak podczas wysyłania wiadomości. Spróbuj ponownie lub napisz do nas bezpośrednio.',
    emailFallbackHeading: 'Wolisz e-mail?',
    salesHeading: 'Sprzedaż i demo',
    salesBody: 'Pytania o ceny, wyceny planów na zamówienie, demo dla zespołów z 5+ ekranami.',
    supportHeading: 'Wsparcie',
    supportBody: 'Wsparcie dla obecnych klientów. Czas odpowiedzi zależy od planu (e-mail w każdym planie płatnym; SLA 4 godziny w planie Business).',
    securityHeading: 'Bezpieczeństwo',
    securityBody: 'Zgłaszanie podatności. Dołącz kroki do odtworzenia; potwierdzamy w ciągu 48 godzin.',
    pressHeading: 'Prasa i współpraca',
  },
  docs: {
    index: {
      eyebrow: 'Dokumentacja',
      title: 'Twórz i zarządzaj swoimi ekranami.',
      subtitle:
        'Przewodniki krok po kroku do wszystkiego — od pierwszego przesłania pliku po harmonogramy dla całej floty. Napisane dla operatorów, bez programowania.',
      breadcrumb: 'Dokumentacja',
      modelHeading: 'Jak Vewport łączy się w całość',
      modelSubheading: 'Treść powstaje warstwami, jak książka.',
      modelAnalogyLabel: 'Analogia',
      groups: {
        getStarted: 'Pierwsze kroki',
        build: 'Twórz treści',
        operate: 'Zarządzaj ekranami',
        administer: 'Administracja',
      },
    },
    article: {
      allGuides: 'Wszystkie przewodniki',
      onThisPage: 'Na tej stronie',
      back: 'Powrót do dokumentacji',
      prevNext: 'Nawigacja po przewodnikach',
      previous: 'Poprzedni',
      next: 'Następny',
      openApp: 'Otwórz Vewport',
      openAppPrompt:
        'Chcesz to wypróbować? Utwórz darmowy workspace i działaj na bieżąco.',
      englishNote:
        'Ten przewodnik nie został jeszcze przetłumaczony — wyświetlamy wersję angielską.',
    },
  },
};
