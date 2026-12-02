import type { Messages } from '../index';

/**
 * Dutch (nl-NL) message catalog. Mirrors en.ts exactly.
 *
 * Conventions:
 *  - Use plain Dutch (nl-NL); avoid Flemish-specific phrasing — BE-NL
 *    visitors hit this catalog too and can read nl-NL fluently.
 *  - Keep tone friendly + direct, matching the English voice.
 *  - Where there is no clean Dutch idiom (e.g. "ship a screen"), prefer
 *    a literal Dutch verb over an English loan word.
 */
export const nl: Messages = {
  consent: {
    title: 'Jouw privacykeuze',
    body: 'We gebruiken graag privacyvriendelijke analyse om te zien wat mensen helpt op weg te gaan. Er wordt niets geladen totdat je kiest, en je kunt dit altijd wijzigen.',
    acceptAll: 'Accepteren',
    decline: 'Weigeren',
    preferences: 'Voorkeuren',
    save: 'Keuzes opslaan',
    privacyLink: 'Privacybeleid',
    cookiesLink: 'Cookiebeleid',
    categories: {
      analyticsLabel: 'Productanalyse',
      analyticsDesc: 'Privacyvriendelijke gebruiksstatistieken zodat we de onboarding kunnen verbeteren. Geen advertenties, nooit verkocht.',
      marketingLabel: 'Marketing',
      marketingDesc: 'Helpt ons meten welke campagnes mensen aantrekken die er echt baat bij hebben.',
    },
  },
  chrome: {
    nav: {
      features: 'Functies',
      pricing: 'Prijzen',
      customers: 'Klanten',
      docs: 'Docs',
    },
    cta: {
      signIn: 'Inloggen',
      getStarted: 'Gratis starten',
    },
    localeSwitcherLabel: 'Taal',
    themeToggleLabel: 'Licht of donker thema wisselen',
    menuLabel: 'Navigatiemenu',
    footer: {
      tagline: 'Digitale signage die zichzelf draait. Gebouwd in de EU.',
      groups: {
        product: 'Product',
        useCases: 'Toepassingen',
        company: 'Bedrijf',
        legal: 'Juridisch',
      },
      links: {
        features: 'Functies',
        pricing: 'Prijzen',
        docs: 'Docs',
        changelog: 'Wijzigingslog',
        restaurants: 'Restaurants & cafés',
        retail: 'Retail',
        office: 'Kantoorreceptie',
        about: 'Over ons',
        customers: 'Klanten',
        contact: 'Contact',
        privacy: 'Privacy',
        terms: 'Voorwaarden',
        security: 'Beveiliging',
        cookies: 'Cookies',
        cookieSettings: 'Cookie-instellingen',
      },
      copyright: (year) => `© ${year} Vewport. Alle rechten voorbehouden.`,
      version: 'v0.1 · publieke bèta',
    },
  },
  home: {
    hero: {
      badge: 'Nu in publieke bèta — gratis tot 1 scherm',
      title: 'Verander het scherm zonder naar het scherm te rijden.',
      subtitle:
        'Open de speler-URL op elk display — een smart-tv, een oude laptop, een Raspberry Pi van € 35 achter de toonbank — en typ een code van 6 tekens. Nu is het een scherm dat je vanaf je bureau bestuurt. Ontwerp het, plan het in, en het blijft vanzelf draaien terwijl jij verdergaat met je dag.',
      ctaPrimary: 'Gratis starten',
      ctaSecondary: 'Bekijk hoe het werkt',
      disclaimer: 'Geen creditcard. 100 MB media. 1 scherm. 1 maand gratis.',
      heroTrust: [
        'Standaard in de EU gehost',
        'Geen licentie per scherm',
        'Draait op hardware die je al hebt',
      ] as const,
    },
    problem: {
      eyebrow: 'De status quo',
      heading: 'Signage-software laat je er hard voor werken.',
      subheading:
        'Voordat je Vewport gebruikt, betekent een scherm bijwerken meestal een van deze — en de meeste tools lossen er maar één op.',
      points: [
        {
          title: 'Iemand rijdt erheen met een USB-stick',
          copy: 'Het menu is veranderd, dus moet iemand fysiek naar het scherm om het bij te werken — elke keer weer, voor elke locatie.',
        },
        {
          title: 'Een scherm valt uit en niemand merkt het',
          copy: 'Geen dashboard, geen melding — het eerste teken dat er iets mis is, is een klant die het lege scherm in de etalage noemt.',
        },
        {
          title: 'Elk nieuw scherm betekent een kastje en een ticket',
          copy: 'Een propriëtaire mediaspeler kopen, verzenden en configureren, plus een IT-ticket, voordat er ook maar één pixel verandert.',
        },
      ],
    },
    trust: {
      eyebrow: 'Gebouwd voor',
      categories: ['Restaurants', 'Retail', 'Kantoren', 'Scholen', 'Zorg', 'Hospitality'] as const,
    },
    featureGrid: {
      heading: 'Drie dingen die een signage-stack goed moet doen.',
      subheading:
        'Maak een scherm, bepaal wanneer het iets toont, en vertrouw erop dat het aan blijft. De meeste tools zijn goed in één van die drie. Zo pakt Vewport ze alle drie aan.',
      items: [
        {
          title: 'Maak een scherm zonder ontwerper',
          copy:
            'Open een sjabloon of een leeg canvas in de browser, zet je logo en een foto erin, sleep alles tot het uitlijnt — hulplijnen klikken het voor je vast. Bewaar het, hergebruik het, en de volgende collega begint vanaf jouw versie in plaats van een lege pagina.',
        },
        {
          title: 'Bepaal wanneer het iets toont',
          copy:
            'Laat een scherm het ontbijtbord tonen tot 11:00, het lunchmenu tot 14:00, en daarna de avondloop. Eén keer instellen. Richt dezelfde regels op één scherm of op een hele groep — de cafés schakelen samen over zonder dat iemand een afstandsbediening aanraakt.',
        },
        {
          title: 'Draai op wat al aan de muur hangt',
          copy:
            'De speler is een webpagina, dus een smart-tv, een oude laptop op HDMI, een Raspberry Pi of een tablet in kioskmodus werken allemaal — gekoppeld met een code van 6 tekens, niets te installeren. Valt de wifi weg, dan blijft de gecachete loop spelen en synchroniseert het weer zodra de verbinding terug is.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'Hoe het werkt',
      heading: 'Van een ongekoppelde tv naar een live scherm in drie stappen.',
      subheading:
        'Geen installatieprogramma, geen kastje per post, geen ticket voor IT. Koppel het scherm, bouw wat het toont, stel in wanneer het toont — en laat het daarna met rust.',
      steps: [
        {
          title: 'Koppel het scherm',
          copy:
            'Open op de tv, laptop, Pi of tablet de speler-URL en typ de code van 6 tekens uit je dashboard. Binnen een paar seconden online. Geen app-store, geen licentie per apparaat, geen MAC-adres om te registreren.',
        },
        {
          title: 'Bouw wat het toont',
          copy:
            'Begin met een sjabloon of een leeg canvas, voeg media toe en klik elementen op hun plek. Bewaar het als een ontwerp dat je hele team kan hergebruiken, zodat het tweede scherm minuten kost in plaats van opnieuw beginnen.',
        },
        {
          title: 'Stel in wanneer het toont, en loop weg',
          copy:
            'Voeg tijdvakken en terugkerende regels toe, push naar één scherm of een groep, en Vewport draait het onbeheerd — speelt door een netwerkonderbreking heen en synchroniseert vanzelf zodra de verbinding terug is.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Prijzen',
      heading: 'Vast bedrag per workspace — nooit per scherm.',
      lead: 'Drie vaste tarieven, of stel je eigen plan samen vanaf € 5 per scherm. Nooit kosten per gebruiker.',
      compareLink: 'Vergelijk alle plannen & de Custom-configurator',
    },
    compatibility: {
      eyebrow: 'Werkt mijn scherm?',
      heading: 'Als het een webbrowser opent, draait het Vewport.',
      subheading:
        'De player is een webpagina, dus de meeste moderne schermen voldoen al. We verkopen geen hardware — draai het op de schermen die je al hebt, of voeg een apparaat van € 35 toe aan de schermen die niet zelf kunnen browsen.',
      worksLabel: 'Draait Vewport rechtstreeks',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Open de player-URL in de ingebouwde browser of URL-launcher van het paneel.',
        },
        {
          title: 'LG webOS',
          copy: 'Open de player-URL in de ingebouwde browser of de URL-launch-app.',
        },
        {
          title: 'Android SoC & Android TV',
          copy: 'Chrome of een willekeurige kioskbrowser — Amazon Fire TV-sticks inbegrepen.',
        },
        {
          title: 'ChromeOS, Chromebox & Chromecast',
          copy: 'Zet een Chromebox in kioskmodus, of cast de player-URL naar het scherm.',
        },
        {
          title: 'Elk HTML5-scherm',
          copy: 'Smart-tv’s, mini-pc’s, een Raspberry Pi van € 35 of een tablet in kioskmodus.',
        },
      ],
      fallbackLabel: 'Scherm zonder browser?',
      fallbackCopy:
        'Een kaal paneel met alleen een HDMI-ingang werkt ook — voeg een klein browserapparaat toe (een Raspberry Pi, een Android- / Fire TV-stick of een mini-pc), open de player-URL één keer en koppel het zoals elk ander scherm.',
      note: 'Geen native app om te installeren, geen indiening bij een app-store, geen licentie per apparaat — de player is gewoon een URL.',
    },
    faq: {
      heading: 'Veelgestelde vragen.',
      seeMorePrefix: 'Meer op de',
      seeMoreLink: 'prijzen-FAQ',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'Wat voor hardware heb ik nodig?',
          a: 'Alles wat een moderne webbrowser draait — de player is gewoon een webpagina. Samsung- (Tizen/SSSP) en LG- (webOS) signage-panelen, Android SoC-schermen, ChromeOS of Chromecast, smart-tv’s, een Raspberry Pi van € 35, mini-pc’s en tablets in kioskmodus werken allemaal. Heeft een paneel alleen een HDMI-ingang en geen browser, sluit dan een goedkoop browserapparaat aan (een Pi, een Fire TV-stick of een mini-pc). Er is geen kastje van Vewport om te kopen en geen licentie per apparaat.',
        },
        {
          q: 'Hoe koppel ik een scherm?',
          a: 'Open de player-URL op het scherm, typ de code van 6 tekens uit het dashboard, klaar. Geen app-store-installatie, geen licentie per device, geen lock op MAC-adres. Wissel binnen seconden naar nieuwe hardware.',
        },
        {
          q: 'Wat gebeurt er als het internet uitvalt?',
          a: 'De player draait door op het gecachte rooster en de gecachte assets — je menu wordt geen “geen signaal”-scherm. Zodra het netwerk terug is, synchroniseert de player op de achtergrond.',
        },
        {
          q: 'Waar staat mijn data?',
          a: 'Standaard in de EU gehost (het team zit in de EU). Self-hosting kan via de Odoo-distributie als je compliance-team de boxes op eigen infrastructuur wil.',
        },
        {
          q: 'Hoe krijg ik hulp?',
          a: 'E-mail op elk betaald plan; e-mail + livechat op Pro; SLA van 4 uur op Business; een vaste CSM op Custom. We zetten documentatie niet achter een verkoopgesprek.',
        },
      ],
    },
    cta: {
      heading: 'Zet vanmiddag je eerste scherm live.',
      subheading:
        'Gratis tot 1 scherm en 100 MB media gedurende 1 maand — genoeg om in je ruimte te bewijzen dat het werkt voordat iemand een offerte tekent.',
      button: 'Gratis starten',
    },
  },
  contact: {
    eyebrow: 'Contact',
    title: 'Neem contact op.',
    intro: 'Vertel ons wat je nodig hebt en het juiste team reageert. Liever e-mail? Gebruik een van de mailboxen hieronder.',
    labelName: 'Je naam',
    labelEmail: 'Zakelijk e-mailadres',
    labelCompany: 'Bedrijf',
    labelTopic: 'Waar gaat het over?',
    labelMessage: 'Bericht',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'jij@bedrijf.com',
    placeholderCompany: 'Je bedrijf',
    placeholderMessage: 'Hoeveel schermen, waar, en wat ze moeten tonen.',
    topicSales: 'Verkoop & demo’s',
    topicSupport: 'Ondersteuning',
    topicSecurity: 'Beveiliging',
    topicOther: 'Iets anders',
    optionalTag: '(optioneel)',
    submit: 'Bericht versturen',
    sending: 'Versturen…',
    successTitle: 'Bericht verstuurd.',
    successBody: 'Bedankt voor je bericht — we nemen snel per e-mail contact met je op.',
    errorRequiredName: 'Vul je naam in.',
    errorRequiredEmail: 'Vul je e-mailadres in.',
    errorInvalidEmail: 'Vul een geldig e-mailadres in.',
    errorRequiredMessage: 'Vul een bericht in.',
    errorMessage: 'Er ging iets mis bij het versturen van je bericht. Probeer het opnieuw of mail ons rechtstreeks.',
    emailFallbackHeading: 'Liever e-mail?',
    salesHeading: 'Verkoop & demo’s',
    salesBody: 'Vragen over prijzen, offertes voor maatwerkplannen, demo’s voor teams met 5+ schermen.',
    supportHeading: 'Ondersteuning',
    supportBody: 'Ondersteuning voor bestaande klanten. Reactietijd hangt af van je plan (e-mail bij elk betaald plan; SLA van 4 uur bij Business).',
    securityHeading: 'Beveiliging',
    securityBody: 'Kwetsbaarheden melden. Voeg reproductiestappen toe; we bevestigen binnen 48 uur.',
    pressHeading: 'Pers & partnerschappen',
  },
  docs: {
    index: {
      eyebrow: 'Documentatie',
      title: 'Bouw en beheer je schermen.',
      subtitle:
        'Stapsgewijze handleidingen voor alles, van je eerste upload tot roosters voor je hele vloot — geschreven voor operators, zonder dat je hoeft te programmeren.',
      breadcrumb: 'Docs',
      modelHeading: 'Hoe Vewport in elkaar past',
      modelSubheading: 'Content bouwt zich op in lagen, net als een boek.',
      modelAnalogyLabel: 'Analogie',
      groups: {
        getStarted: 'Aan de slag',
        build: 'Bouw je content',
        operate: 'Beheer je schermen',
        administer: 'Beheren',
      },
    },
    article: {
      allGuides: 'Alle handleidingen',
      onThisPage: 'Op deze pagina',
      back: 'Terug naar docs',
      prevNext: 'Navigatie tussen handleidingen',
      previous: 'Vorige',
      next: 'Volgende',
      openApp: 'Vewport openen',
      openAppPrompt: 'Klaar om het te proberen? Maak een gratis workspace en doe mee.',
      englishNote:
        'Deze handleiding is nog niet vertaald — je ziet de Engelse versie.',
    },
  },
};
