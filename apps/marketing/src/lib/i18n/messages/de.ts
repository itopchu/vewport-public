import type { Messages } from '../index';

/** German (de-DE) message catalog. Mirrors en.ts exactly. */
export const de: Messages = {
  consent: {
    title: 'Ihre Datenschutzentscheidung',
    body: 'Wir möchten datenschutzfreundliche Analysen nutzen, um zu sehen, was den Einstieg erleichtert. Es wird nichts geladen, bis Sie wählen, und Sie können dies jederzeit ändern.',
    acceptAll: 'Akzeptieren',
    decline: 'Ablehnen',
    preferences: 'Einstellungen',
    save: 'Auswahl speichern',
    privacyLink: 'Datenschutzerklärung',
    cookiesLink: 'Cookie-Richtlinie',
    categories: {
      analyticsLabel: 'Produktanalyse',
      analyticsDesc: 'Datenschutzfreundliche Nutzungsstatistiken, damit wir das Onboarding verbessern können. Keine Werbung, niemals verkauft.',
      marketingLabel: 'Marketing',
      marketingDesc: 'Hilft uns zu messen, welche Kampagnen Menschen bringen, die wirklich profitieren.',
    },
  },
  chrome: {
    nav: {
      features: 'Funktionen',
      pricing: 'Preise',
      customers: 'Kunden',
      docs: 'Doku',
    },
    cta: {
      signIn: 'Anmelden',
      getStarted: 'Kostenlos starten',
    },
    localeSwitcherLabel: 'Sprache',
    themeToggleLabel: 'Helles oder dunkles Design umschalten',
    menuLabel: 'Navigationsmenü',
    footer: {
      tagline: 'Digital Signage, das sich selbst betreibt. In der EU gebaut.',
      groups: {
        product: 'Produkt',
        useCases: 'Anwendungsfälle',
        company: 'Unternehmen',
        legal: 'Rechtliches',
      },
      links: {
        features: 'Funktionen',
        pricing: 'Preise',
        docs: 'Doku',
        changelog: 'Änderungen',
        restaurants: 'Restaurants & Cafés',
        retail: 'Einzelhandel',
        office: 'Büro-Empfang',
        about: 'Über uns',
        customers: 'Kunden',
        contact: 'Kontakt',
        privacy: 'Datenschutz',
        terms: 'AGB',
        security: 'Sicherheit',
        cookies: 'Cookies',
        cookieSettings: 'Cookie-Einstellungen',
      },
      copyright: (year: number) =>
        `© ${year} Vewport. Alle Rechte vorbehalten.`,
      version: 'v0.1 · öffentliche Beta',
    },
  },
  home: {
    hero: {
      badge: 'Jetzt in der öffentlichen Beta — kostenlos bis 1 Bildschirm',
      title: 'Den Bildschirm ändern, ohne zum Bildschirm zu fahren.',
      subtitle:
        'Öffnen Sie die Player-URL auf einem beliebigen Display — einem Smart-TV, einem alten Laptop, einem 35-€-Raspberry-Pi hinter der Theke — und geben Sie einen 6-stelligen Code ein. Schon ist es ein Bildschirm, den Sie vom Schreibtisch aus steuern. Gestalten, planen — und er läuft von selbst weiter, während Sie sich um den Rest des Tages kümmern.',
      ctaPrimary: 'Kostenlos starten',
      ctaSecondary: 'So funktioniert es',
      disclaimer: 'Keine Kreditkarte. 100 MB Medien. 1 Bildschirm. 1 Monat kostenlos.',
      heroTrust: [
        'Standardmäßig in der EU gehostet',
        'Keine Lizenz pro Bildschirm',
        'Läuft auf Hardware, die Sie schon haben',
      ] as const,
    },
    problem: {
      eyebrow: 'Der Status quo',
      heading: 'Signage-Software macht es Ihnen unnötig schwer.',
      subheading:
        'Vor Vewport bedeutet die Aktualisierung eines Bildschirms meist eines davon — und die meisten Tools lösen nur eines davon.',
      points: [
        {
          title: 'Jemand fährt mit einem USB-Stick hin',
          copy: 'Die Karte hat sich geändert, also muss jemand persönlich zum Bildschirm, um sie zu aktualisieren — jedes Mal, für jeden Standort.',
        },
        {
          title: 'Ein Bildschirm fällt aus, und niemand merkt es',
          copy: 'Kein Dashboard, keine Benachrichtigung — das erste Anzeichen für ein Problem ist ein Kunde, der den leeren Bildschirm im Schaufenster erwähnt.',
        },
        {
          title: 'Jeder neue Bildschirm bedeutet eine Box und ein Ticket',
          copy: 'Ein proprietärer Media-Player, den man kaufen, verschicken und konfigurieren muss, plus ein IT-Ticket, bevor sich auch nur ein Pixel ändert.',
        },
      ],
    },
    trust: {
      eyebrow: 'Gebaut für',
      categories: [
        'Restaurants',
        'Einzelhandel',
        'Büros',
        'Schulen',
        'Gesundheitswesen',
        'Gastgewerbe',
      ],
    },
    featureGrid: {
      heading: 'Drei Aufgaben, die ein Signage-Stack gut können sollte.',
      subheading:
        'Einen Bildschirm bauen, entscheiden, wann er etwas zeigt, und sich darauf verlassen, dass er läuft. Die meisten Tools beherrschen eine der drei Aufgaben. So löst Vewport jede einzelne.',
      items: [
        {
          title: 'Einen Bildschirm bauen — ohne Designer',
          copy:
            'Öffnen Sie eine Vorlage oder eine leere Leinwand im Browser, ziehen Sie Logo und Foto hinein und schieben Sie alles in Position — die Hilfslinien rasten es für Sie ein. Speichern, wiederverwenden, und die nächste Person im Team startet von Ihrer Version statt von einer leeren Seite.',
        },
        {
          title: 'Entscheiden, wann er etwas zeigt',
          copy:
            'Sagen Sie einem Bildschirm, dass er die Frühstückskarte bis 11:00 zeigt, die Mittagskarte bis 14:00 und danach die Abend-Schleife. Einmal einstellen. Richten Sie dieselben Regeln auf einen Bildschirm oder eine ganze Gruppe — die Cafés wechseln gemeinsam, ohne dass jemand eine Fernbedienung anfasst.',
        },
        {
          title: 'Auf dem laufen, was schon an der Wand hängt',
          copy:
            'Der Player ist eine Webseite, also funktionieren ein Smart-TV, ein alter Laptop über HDMI, ein Raspberry Pi oder ein Tablet im Kiosk-Modus gleichermaßen — gekoppelt mit einem 6-stelligen Code, nichts zu installieren. Fällt das Wi-Fi aus, läuft die zwischengespeicherte Schleife weiter und synchronisiert sich neu, sobald es zurück ist.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'So funktioniert es',
      heading: 'Vom ungekoppelten TV zum Live-Bildschirm in drei Schritten.',
      subheading:
        'Kein Installer, keine Box mit der Post, kein Ticket für die IT. Bildschirm koppeln, gestalten, was er zeigt, festlegen, wann er es zeigt — und dann in Ruhe lassen.',
      steps: [
        {
          title: 'Den Bildschirm koppeln',
          copy:
            'Öffnen Sie auf dem TV, Laptop, Pi oder Tablet die Player-URL und geben Sie den 6-stelligen Code aus Ihrem Dashboard ein. In wenigen Sekunden online. Kein App-Store, keine Lizenz pro Gerät, keine MAC-Adresse zu registrieren.',
        },
        {
          title: 'Gestalten, was er zeigt',
          copy:
            'Starten Sie mit einer Vorlage oder einer leeren Leinwand, fügen Sie Medien hinzu und rasten Sie Elemente in Position. Speichern Sie es als Design, das das ganze Team wiederverwenden kann — so dauert der zweite Bildschirm Minuten, statt wieder von vorn zu beginnen.',
        },
        {
          title: 'Festlegen, wann er es zeigt — dann gehen',
          copy:
            'Ergänzen Sie Tageszeit- und wiederkehrende Regeln, übertragen Sie an einen Bildschirm oder eine Gruppe, und Vewport läuft unbeaufsichtigt — es spielt durch einen Netzausfall hindurch und synchronisiert sich von selbst, sobald die Verbindung zurück ist.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Preise',
      heading: 'Pauschal pro Workspace — nie pro Bildschirm.',
      lead: 'Drei feste Tarife, oder stellen Sie Ihren eigenen ab 5 €/Bildschirm zusammen. Keine Gebühren pro Sitzplatz, nie.',
      compareLink: 'Alle Tarife vergleichen & den Custom-Konfigurator öffnen',
    },
    compatibility: {
      eyebrow: 'Funktioniert mein Bildschirm?',
      heading: 'Wenn er einen Webbrowser öffnet, läuft Vewport darauf.',
      subheading:
        'Der Player ist eine Webseite, also erfüllen die meisten modernen Displays die Voraussetzung bereits. Wir verkaufen keine Hardware — betreiben Sie ihn auf den Bildschirmen, die Sie schon haben, oder ergänzen Sie ein 35-€-Gerät bei denen, die nicht von selbst surfen können.',
      worksLabel: 'Läuft direkt mit Vewport',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Öffnen Sie die Player-URL im integrierten Browser oder URL-Launcher des Panels.',
        },
        {
          title: 'LG webOS',
          copy: 'Öffnen Sie die Player-URL im integrierten Browser oder in der URL-Launch-App.',
        },
        {
          title: 'Android SoC & Android TV',
          copy: 'Chrome oder ein beliebiger Kiosk-Browser — Amazon Fire TV Sticks inklusive.',
        },
        {
          title: 'ChromeOS, Chromebox & Chromecast',
          copy: 'Eine Chromebox im Kiosk-Modus betreiben oder die Player-URL auf den Bildschirm casten.',
        },
        {
          title: 'Beliebiges HTML5-Display',
          copy: 'Smart-TVs, Mini-PCs, ein 35-€-Raspberry-Pi oder ein Tablet im Kiosk-Modus.',
        },
      ],
      fallbackLabel: 'Bildschirm ohne Browser?',
      fallbackCopy:
        'Ein nacktes Panel mit nur einem HDMI-Eingang funktioniert trotzdem — ergänzen Sie ein kleines Browser-Gerät (einen Raspberry Pi, einen Android- / Fire-TV-Stick oder einen Mini-PC), öffnen Sie die Player-URL einmal und koppeln Sie es wie jeden anderen Bildschirm.',
      note: 'Keine native App zu installieren, keine App-Store-Einreichung, keine Lizenz pro Gerät — der Player ist einfach eine URL.',
    },
    faq: {
      heading: 'Die wichtigsten Fragen, beantwortet.',
      seeMorePrefix: 'Mehr in den',
      seeMoreLink: 'Preis-FAQ',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'Welche Hardware brauche ich?',
          a: 'Alles, was einen modernen Webbrowser ausführt — der Player ist einfach eine Webseite. Samsung- (Tizen/SSSP) und LG- (webOS) Signage-Panels, Android-SoC-Displays, ChromeOS oder Chromecast, Smart-TVs, ein 35-€-Raspberry-Pi, Mini-PCs und Tablets im Kiosk-Modus funktionieren alle. Hat ein Panel nur einen HDMI-Eingang und keinen Browser, stecken Sie ein günstiges Browser-Gerät an (einen Pi, einen Fire-TV-Stick oder einen Mini-PC). Es gibt keine Vewport-Box zu kaufen und keine Lizenz pro Gerät.',
        },
        {
          q: 'Wie funktioniert das Koppeln eines Bildschirms?',
          a: 'Player-URL auf dem Bildschirm öffnen, den 6-stelligen Code aus dem Dashboard eingeben, fertig. Keine App-Store-Installation, keine Lizenz pro Gerät, keine MAC-Adressen-Bindung. Neukopplung in Sekunden, wenn sich die Hardware ändert.',
        },
        {
          q: 'Was passiert, wenn das Internet ausfällt?',
          a: 'Der Player läuft mit dem zwischengespeicherten Zeitplan und den Assets weiter — Ihre Karte wird nicht zum „Kein Signal"-Bildschirm. Kehrt das Netz zurück, synchronisiert der Player im Hintergrund.',
        },
        {
          q: 'Wo werden meine Daten gespeichert?',
          a: 'Standardmäßig in der EU gehostet (das Team sitzt in der EU). Self-Hosting ist über die Odoo-Distribution eine vollwertige Option, falls Ihr Compliance-Team die Server im eigenen Haus braucht.',
        },
        {
          q: 'Wie bekomme ich Hilfe?',
          a: 'E-Mail in jedem bezahlten Tarif; E-Mail + Live-Chat bei Pro; 4-Stunden-SLA bei Business; dedizierte:r CSM bei Custom. Wir sperren Dokumentation nicht hinter einem Vertriebsgespräch.',
        },
      ],
    },
    cta: {
      heading: 'Bringen Sie Ihren ersten Bildschirm noch heute live.',
      subheading:
        'Kostenlos bis 1 Bildschirm und 100 MB Medien für 1 Monat — genug, um in Ihrem Raum zu beweisen, dass es funktioniert, bevor jemand eine Bestellung unterschreibt.',
      button: 'Kostenlos starten',
    },
  },
  contact: {
    eyebrow: 'Kontakt',
    title: 'Kontakt aufnehmen.',
    intro: 'Sag uns, was du brauchst, und das passende Team meldet sich. Lieber per E-Mail? Schreib an eines der Postfächer unten.',
    labelName: 'Dein Name',
    labelEmail: 'Geschäftliche E-Mail',
    labelCompany: 'Unternehmen',
    labelTopic: 'Worum geht es?',
    labelMessage: 'Nachricht',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'du@unternehmen.de',
    placeholderCompany: 'Dein Unternehmen',
    placeholderMessage: 'Wie viele Bildschirme, wo und was sie anzeigen sollen.',
    topicSales: 'Vertrieb & Demos',
    topicSupport: 'Support',
    topicSecurity: 'Sicherheit',
    topicOther: 'Etwas anderes',
    optionalTag: '(optional)',
    submit: 'Nachricht senden',
    sending: 'Senden…',
    successTitle: 'Nachricht gesendet.',
    successBody: 'Danke für deine Nachricht — wir melden uns in Kürze per E-Mail bei dir.',
    errorRequiredName: 'Bitte gib deinen Namen ein.',
    errorRequiredEmail: 'Bitte gib deine E-Mail-Adresse ein.',
    errorInvalidEmail: 'Bitte gib eine gültige E-Mail-Adresse ein.',
    errorRequiredMessage: 'Bitte gib eine Nachricht ein.',
    errorMessage: 'Beim Senden deiner Nachricht ist etwas schiefgelaufen. Bitte versuche es erneut oder schreib uns direkt.',
    emailFallbackHeading: 'Lieber per E-Mail?',
    salesHeading: 'Vertrieb & Demos',
    salesBody: 'Fragen zu Preisen, Angebote für individuelle Tarife, Demos für Teams mit 5+ Bildschirmen.',
    supportHeading: 'Support',
    supportBody: 'Support für Bestandskunden. Die Reaktionszeit hängt vom Tarif ab (E-Mail bei jedem kostenpflichtigen Tarif; 4-Stunden-SLA bei Business).',
    securityHeading: 'Sicherheit',
    securityBody: 'Meldung von Schwachstellen. Bitte füge Schritte zur Reproduktion bei; wir bestätigen innerhalb von 48 Stunden.',
    pressHeading: 'Presse & Partnerschaften',
  },
  docs: {
    index: {
      eyebrow: 'Dokumentation',
      title: 'Bildschirme aufbauen und betreiben.',
      subtitle:
        'Schritt-für-Schritt-Anleitungen für alles — vom ersten Upload bis zu flottenweiten Zeitplänen, geschrieben für Bediener, ganz ohne Programmierkenntnisse.',
      breadcrumb: 'Doku',
      modelHeading: 'Wie Vewport zusammenspielt',
      modelSubheading: 'Inhalte bauen sich Schicht für Schicht auf, wie ein Buch.',
      modelAnalogyLabel: 'Analogie',
      groups: {
        getStarted: 'Erste Schritte',
        build: 'Inhalte erstellen',
        operate: 'Bildschirme betreiben',
        administer: 'Verwalten',
      },
    },
    article: {
      allGuides: 'Alle Anleitungen',
      onThisPage: 'Auf dieser Seite',
      back: 'Zurück zur Doku',
      prevNext: 'Anleitungsnavigation',
      previous: 'Zurück',
      next: 'Weiter',
      openApp: 'Vewport öffnen',
      openAppPrompt:
        'Bereit zum Ausprobieren? Erstellen Sie einen kostenlosen Workspace und folgen Sie mit.',
      englishNote:
        'Diese Anleitung wurde noch nicht übersetzt — angezeigt wird die englische Version.',
    },
  },
};
