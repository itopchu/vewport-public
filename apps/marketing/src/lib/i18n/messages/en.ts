/**
 * English message catalog. The shape of this file is the source of truth
 * for the `Messages` type — every other locale must match it exactly.
 *
 * Keys are organized by surface (chrome, home, common). Pricing /
 * features / customers pages keep their inline English copy for now;
 * a translator pass will move those into this catalog later.
 */
export const en = {
  consent: {
    title: 'Your privacy choice',
    body: "We'd like to use privacy-friendly analytics to see what helps people get started. Nothing loads until you choose, and you can change this anytime.",
    acceptAll: 'Accept',
    decline: 'Decline',
    preferences: 'Preferences',
    save: 'Save choices',
    privacyLink: 'Privacy policy',
    cookiesLink: 'Cookie policy',
    categories: {
      analyticsLabel: 'Product analytics',
      analyticsDesc: 'Privacy-friendly usage stats so we can improve onboarding. No ads, never sold.',
      marketingLabel: 'Marketing',
      marketingDesc: 'Helps us measure which campaigns bring people who genuinely benefit.',
    },
  },
  chrome: {
    nav: {
      features: 'Features',
      pricing: 'Pricing',
      customers: 'Customers',
      docs: 'Docs',
    },
    cta: {
      signIn: 'Sign in',
      // Unified with home.hero.ctaPrimary / home.cta.button (Phase 7, ADR
      // 194) — one action, one label, site-wide.
      getStarted: 'Start free',
    },
    localeSwitcherLabel: 'Language',
    themeToggleLabel: 'Toggle light or dark theme',
    menuLabel: 'Navigation menu',
    footer: {
      tagline: 'Digital signage that runs itself. Built in the EU.',
      groups: {
        product: 'Product',
        useCases: 'Use cases',
        company: 'Company',
        legal: 'Legal',
      },
      links: {
        features: 'Features',
        pricing: 'Pricing',
        docs: 'Docs',
        changelog: 'Changelog',
        restaurants: 'Restaurants & cafes',
        retail: 'Retail',
        office: 'Office reception',
        about: 'About',
        customers: 'Customers',
        contact: 'Contact',
        privacy: 'Privacy',
        terms: 'Terms',
        security: 'Security',
        cookies: 'Cookies',
        cookieSettings: 'Cookie settings',
      },
      copyright: (year: number) => `© ${year} Vewport. All rights reserved.`,
      version: 'v0.1 · public beta',
    },
  },
  home: {
    hero: {
      badge: 'Now in public beta — free up to 1 screen',
      title: 'Change the screen without driving to the screen.',
      subtitle:
        'Open the player URL on any display — a smart TV, an old laptop, a €35 Raspberry Pi behind the counter — and type a 6-character code. Now it is a screen you control from your desk. Design it, schedule it, and it keeps playing on its own while you get on with the day.',
      ctaPrimary: 'Start free',
      ctaSecondary: 'See how it works',
      disclaimer: 'No credit card. 100 MB storage. 1 screen. Free for 1 month.',
      heroTrust: [
        'EU-hosted by default',
        'No per-screen license',
        'Runs on hardware you already own',
      ] as const,
    },
    problem: {
      eyebrow: 'The status quo',
      heading: 'Signage software makes you work for it.',
      subheading:
        'Before Vewport, updating a screen usually means one of these — and most tools only fix one.',
      points: [
        {
          title: 'Someone drives out with a USB stick',
          copy:
            'The menu changed, so someone has to physically visit the screen to update it — every single time, for every single location.',
        },
        {
          title: 'A screen goes dark and nobody finds out',
          copy:
            'No dashboard, no alert — the first sign anything is wrong is a customer mentioning the blank TV in the window.',
        },
        {
          title: 'Every new screen means a box and a ticket',
          copy:
            'A proprietary media player to buy, ship, and configure, plus an IT ticket, before a single pixel changes.',
        },
      ],
    },
    trust: {
      eyebrow: 'Built for',
      categories: ['Restaurants', 'Retail', 'Offices', 'Schools', 'Healthcare', 'Hospitality'] as const,
    },
    featureGrid: {
      heading: 'Three jobs a signage stack should do well.',
      subheading:
        'Make a screen, decide when it shows, and trust it to stay up. Most tools are good at one of the three. Here is how Vewport handles each.',
      items: [
        {
          title: 'Make a screen without a designer',
          copy:
            'Open a template or a blank canvas in the browser, drop in your logo and a photo, drag things until they line up — guides snap them for you. Save it, reuse it, and the next person on the team starts from your version instead of a blank page.',
        },
        {
          title: 'Decide when it shows',
          copy:
            'Tell a screen to show the breakfast board until 11:00, the lunch menu until 14:00, then the evening loop. Set it once. Point the same rules at one screen or a whole group of them — the cafés flip over together without anyone touching a remote.',
        },
        {
          title: 'Run on what is already on the wall',
          copy:
            'The player is a web page, so a smart TV, an old laptop on HDMI, a Raspberry Pi, or a tablet in kiosk mode all work — paired with a 6-character code, nothing to install. If the Wi-Fi drops it keeps playing the cached loop and resyncs when it comes back.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'How it works',
      heading: 'From an unpaired TV to a live screen in three steps.',
      subheading:
        'No installer, no box in the post, no ticket for IT. Pair the screen, build what it shows, set when it shows — then leave it alone.',
      steps: [
        {
          title: 'Pair the screen',
          copy:
            'On the TV, laptop, Pi, or tablet, open the player URL and type the 6-character code from your dashboard. It is online in a few seconds. No app store, no per-device license, no MAC address to register.',
        },
        {
          title: 'Build what it shows',
          copy:
            'Start from a template or a blank canvas, add media, and snap elements into place. Save it as a design the whole team can reuse, so the second screen takes minutes instead of starting over.',
        },
        {
          title: 'Set when it shows, then walk away',
          copy:
            'Add time-of-day and recurring rules, push to one screen or a group, and Vewport runs it unattended — playing through a network drop and resyncing on its own when the connection returns.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Pricing',
      heading: 'Flat, per workspace — never per screen.',
      lead: 'Three fixed tiers, or build your own from €5 a screen. No seat fees, ever.',
      compareLink: 'Compare all plans & the Custom builder',
    },
    compatibility: {
      eyebrow: 'Will my screen work?',
      heading: 'If it opens a web browser, it runs Vewport.',
      subheading:
        "The player is a web page, so most modern displays already qualify. We don't sell hardware — run it on the screens you already have, or add a €35 device to the ones that can't browse on their own.",
      worksLabel: 'Runs Vewport directly',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: "Open the player URL in the panel's built-in browser or URL launcher.",
        },
        {
          title: 'LG webOS',
          copy: 'Open the player URL in the built-in browser or URL-launch app.',
        },
        {
          title: 'Android SoC & Android TV',
          copy: 'Chrome or any kiosk browser — Amazon Fire TV sticks included.',
        },
        {
          title: 'ChromeOS, Chromebox & Chromecast',
          copy: 'Kiosk a Chromebox, or cast the player URL to the screen.',
        },
        {
          title: 'Any HTML5 display',
          copy: 'Smart TVs, mini-PCs, a €35 Raspberry Pi, or a tablet in kiosk mode.',
        },
      ],
      fallbackLabel: 'Screen with no browser?',
      fallbackCopy:
        'A bare panel with only an HDMI input still works — add a small browser device (a Raspberry Pi, an Android / Fire TV stick, or a mini-PC), open the player URL once, and pair it like any other screen.',
      note: 'No native app to install, no app-store submission, no per-device license — the player is just a URL.',
    },
    faq: {
      heading: 'Top questions, answered.',
      seeMorePrefix: 'More on the',
      seeMoreLink: 'pricing FAQ',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'What hardware do I need?',
          a: 'Anything that runs a modern web browser — the player is just a web page. Samsung (Tizen/SSSP) and LG (webOS) signage panels, Android SoC displays, ChromeOS or Chromecast, smart TVs, a $35 Raspberry Pi, mini-PCs, and tablets in kiosk mode all work. If a panel only has an HDMI input and no browser, plug in a cheap browser device (a Pi, a Fire TV stick, or a mini-PC). There is no Vewport-branded box to buy and no per-device license.',
        },
        {
          q: 'How does pairing a screen work?',
          a: 'Open the player URL on the screen, type the 6-character code we show in the dashboard, done. No app store install, no per-device license, no MAC-address lock. Re-pair to a new screen in seconds if your hardware changes.',
        },
        {
          q: 'What happens when the internet drops?',
          a: 'The player keeps running the cached schedule and assets — your menu does not blank to a "no signal" screen. When the network returns, the player resyncs in the background.',
        },
        {
          q: 'Where is my data stored?',
          a: 'EU-hosted by default (the team is in the EU). Self-hosting is a first-class option via the Odoo distribution if your compliance team needs the boxes on your own infrastructure.',
        },
        {
          q: 'How do I get help?',
          a: 'Community help on Free; email on every paid plan; priority queue on Professional. Custom plans add an SLA and a named CSM on a bespoke contract on request — scoped during onboarding. We do not gatekeep documentation behind a sales call.',
        },
      ],
    },
    cta: {
      heading: 'Ship your first screen this afternoon.',
      subheading:
        'Free up to 1 screen and 100 MB of media for 1 month — enough to prove it works in your space before anyone signs a PO.',
      // Unified with home.hero.ctaPrimary / chrome.cta.getStarted (Phase 7,
      // ADR 194) — one action, one label, site-wide.
      button: 'Start free',
    },
  },
  contact: {
    eyebrow: 'Contact',
    title: 'Get in touch.',
    intro: 'Tell us what you need and the right team replies. Prefer email? Reach any mailbox below.',
    labelName: 'Your name',
    labelEmail: 'Work email',
    labelCompany: 'Company',
    labelTopic: 'What is this about?',
    labelMessage: 'Message',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'you@company.com',
    placeholderCompany: 'Your company',
    placeholderMessage: 'How many screens, where, and what you want them to show.',
    topicSales: 'Sales & demos',
    topicSupport: 'Support',
    topicSecurity: 'Security',
    topicOther: 'Something else',
    optionalTag: '(optional)',
    submit: 'Send message',
    sending: 'Sending…',
    successTitle: 'Message sent.',
    successBody: "Thanks for reaching out — we'll get back to you by email shortly.",
    errorRequiredName: 'Please enter your name.',
    errorRequiredEmail: 'Please enter your email.',
    errorInvalidEmail: 'Please enter a valid email address.',
    errorRequiredMessage: 'Please enter a message.',
    errorMessage: "Something went wrong sending your message. Please try again, or email us directly.",
    emailFallbackHeading: 'Prefer email?',
    salesHeading: 'Sales & demos',
    salesBody: 'Pricing questions, custom plan quotes, demos for teams of 5+ screens.',
    supportHeading: 'Support',
    supportBody: 'Existing-customer support. Response time depends on plan (Email on every paid plan; 4-hour SLA on Business).',
    securityHeading: 'Security',
    securityBody: 'Vulnerability disclosure. Please include reproduction steps; we acknowledge within 48 hours.',
    pressHeading: 'Press & partnerships',
  },
  docs: {
    index: {
      eyebrow: 'Documentation',
      title: 'Build and run your screens.',
      subtitle:
        'Step-by-step guides for everything from your first upload to fleet-wide schedules — written for operators, no coding required.',
      breadcrumb: 'Docs',
      modelHeading: 'How Vewport fits together',
      modelSubheading: 'Content builds up in layers, like a book.',
      modelAnalogyLabel: 'Analogy',
      groups: {
        getStarted: 'Get started',
        build: 'Build your content',
        operate: 'Run your screens',
        administer: 'Administer',
      },
    },
    article: {
      allGuides: 'All guides',
      onThisPage: 'On this page',
      back: 'Back to docs',
      prevNext: 'Guide navigation',
      previous: 'Previous',
      next: 'Next',
      openApp: 'Open Vewport',
      openAppPrompt: 'Ready to try it? Create a free workspace and follow along.',
      englishNote:
        'This guide has not been translated yet — showing the English version.',
    },
  },
} as const;
