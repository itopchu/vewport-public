import type { Messages } from '../index';

/** Italian (it-IT) message catalog. Mirrors en.ts exactly. */
export const it: Messages = {
  consent: {
    title: 'La tua scelta sulla privacy',
    body: "Vorremmo usare analisi rispettose della privacy per capire cosa aiuta le persone a iniziare. Nulla viene caricato finché non scegli e puoi cambiare in qualsiasi momento.",
    acceptAll: 'Accetta',
    decline: 'Rifiuta',
    preferences: 'Preferenze',
    save: 'Salva le scelte',
    privacyLink: 'Informativa sulla privacy',
    cookiesLink: 'Informativa sui cookie',
    categories: {
      analyticsLabel: 'Analisi del prodotto',
      analyticsDesc: "Statistiche d'uso rispettose della privacy per migliorare l'onboarding. Niente pubblicità, mai venduti.",
      marketingLabel: 'Marketing',
      marketingDesc: 'Ci aiuta a misurare quali campagne portano persone che ne traggono davvero beneficio.',
    },
  },
  chrome: {
    nav: {
      features: 'Funzionalità',
      pricing: 'Prezzi',
      customers: 'Clienti',
      docs: 'Docs',
    },
    cta: {
      signIn: 'Accedi',
      getStarted: 'Inizia gratis',
    },
    localeSwitcherLabel: 'Lingua',
    themeToggleLabel: 'Attiva tema chiaro o scuro',
    menuLabel: 'Menu di navigazione',
    footer: {
      tagline: 'Digital signage che si gestisce da solo. Creato nell’UE.',
      groups: {
        product: 'Prodotto',
        useCases: 'Casi d’uso',
        company: 'Azienda',
        legal: 'Note legali',
      },
      links: {
        features: 'Funzionalità',
        pricing: 'Prezzi',
        docs: 'Docs',
        changelog: 'Novità',
        restaurants: 'Ristoranti e caffè',
        retail: 'Retail',
        office: 'Reception uffici',
        about: 'Chi siamo',
        customers: 'Clienti',
        contact: 'Contatti',
        privacy: 'Privacy',
        terms: 'Termini',
        security: 'Sicurezza',
        cookies: 'Cookie',
        cookieSettings: 'Impostazioni cookie',
      },
      copyright: (year: number) =>
        `© ${year} Vewport. Tutti i diritti riservati.`,
      version: 'v0.1 · beta pubblica',
    },
  },
  home: {
    hero: {
      badge: 'Ora in beta pubblica — gratis fino a 1 schermo',
      title: 'Cambia ciò che è sullo schermo senza andare fino allo schermo.',
      subtitle:
        'Apra l’URL del player su qualunque display — una smart TV, un vecchio laptop, un Raspberry Pi da 35 € dietro il bancone — e digiti un codice di 6 caratteri. Ora è uno schermo che controlla dalla sua scrivania. Lo progetti, lo pianifichi, e continua a riprodurre da solo mentre Lei va avanti con la giornata.',
      ctaPrimary: 'Inizia gratis',
      ctaSecondary: 'Scopri come funziona',
      disclaimer: 'Nessuna carta. 100 MB di media. 1 schermo. Gratis per 1 mese.',
      heroTrust: [
        'Hosting nell’UE per impostazione predefinita',
        'Nessuna licenza per schermo',
        'Gira sull’hardware che hai già',
      ] as const,
    },
    problem: {
      eyebrow: 'Lo status quo',
      heading: 'Il software per il digital signage Le fa fare troppa fatica.',
      subheading:
        'Prima di Vewport, aggiornare uno schermo di solito significa una di queste cose — e la maggior parte degli strumenti ne risolve solo una.',
      points: [
        {
          title: 'Qualcuno guida fin lì con una chiavetta USB',
          copy: 'Il menù è cambiato, quindi qualcuno deve recarsi fisicamente allo schermo per aggiornarlo — ogni volta, per ogni sede.',
        },
        {
          title: 'Uno schermo si spegne e nessuno se ne accorge',
          copy: 'Nessuna dashboard, nessun avviso — il primo segnale che qualcosa non va è un cliente che nota lo schermo nero in vetrina.',
        },
        {
          title: 'Ogni nuovo schermo significa un box e un ticket',
          copy: 'Un lettore multimediale proprietario da acquistare, spedire e configurare, più un ticket per l’IT, prima ancora che cambi un solo pixel.',
        },
      ],
    },
    trust: {
      eyebrow: 'Creato per',
      categories: [
        'Ristoranti',
        'Retail',
        'Uffici',
        'Scuole',
        'Sanità',
        'Ospitalità',
      ],
    },
    featureGrid: {
      heading: 'Tre compiti che una piattaforma di signage deve fare bene.',
      subheading:
        'Crei uno schermo, decida quando mostrarlo e si fidi che resti su. Quasi tutti gli strumenti sono bravi in uno dei tre. Ecco come Vewport affronta ciascuno.',
      items: [
        {
          title: 'Crea uno schermo senza un designer',
          copy:
            'Apra un modello o una tela vuota nel browser, inserisca il logo e una foto, trascini gli elementi finché non si allineano — le guide li agganciano per Lei. Lo salvi, lo riutilizzi, e la prossima persona del team parte dalla sua versione invece che da una pagina bianca.',
        },
        {
          title: 'Decidi quando mostrarlo',
          copy:
            'Dica a uno schermo di mostrare la bacheca della colazione fino alle 11:00, il menù del pranzo fino alle 14:00, poi il loop della sera. Lo imposti una volta. Punti le stesse regole su un solo schermo o su un intero gruppo — i caffè cambiano insieme senza che nessuno tocchi un telecomando.',
        },
        {
          title: 'Gira su ciò che è già al muro',
          copy:
            'Il player è una pagina web, quindi una smart TV, un vecchio laptop su HDMI, un Raspberry Pi o un tablet in modalità chiosco funzionano tutti — abbinati con un codice di 6 caratteri, niente da installare. Se il Wi-Fi cade, continua a riprodurre il loop in cache e si risincronizza quando torna.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'Come funziona',
      heading: 'Da una TV non abbinata a uno schermo live in tre passaggi.',
      subheading:
        'Nessun installer, nessun box per posta, nessun ticket per l’IT. Abbini lo schermo, costruisca ciò che mostra, imposti quando mostrarlo — poi lo lasci stare.',
      steps: [
        {
          title: 'Abbina lo schermo',
          copy:
            'Sulla TV, sul laptop, sul Pi o sul tablet, apra l’URL del player e digiti il codice di 6 caratteri della sua dashboard. È online in pochi secondi. Nessun app store, nessuna licenza per dispositivo, nessun indirizzo MAC da registrare.',
        },
        {
          title: 'Costruisci ciò che mostra',
          copy:
            'Parta da un modello o da una tela vuota, aggiunga i media e agganci gli elementi al loro posto. Lo salvi come design che tutto il team può riutilizzare, così il secondo schermo richiede minuti invece di ricominciare da capo.',
        },
        {
          title: 'Imposta quando mostrarlo, poi vai via',
          copy:
            'Aggiunga regole per fascia oraria e ricorrenti, invii a uno schermo o a un gruppo, e Vewport lo esegue senza supervisione — continua a riprodurre durante una caduta di rete e si risincronizza da solo quando la connessione torna.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Prezzi',
      heading: 'Prezzo fisso per workspace — mai per schermo.',
      lead: 'Tre piani fissi, oppure componga il Suo a partire da 5 €/schermo. Mai costi per utente.',
      compareLink: 'Confronta tutti i piani e il configuratore Custom',
    },
    compatibility: {
      eyebrow: 'Il mio schermo funzionerà?',
      heading: 'Se apre un browser web, esegue Vewport.',
      subheading:
        'Il player è una pagina web, quindi la maggior parte dei display moderni è già idonea. Non vendiamo hardware — eseguilo sugli schermi che hai già, oppure aggiungi un dispositivo da 35 € a quelli che non sanno navigare da soli.',
      worksLabel: 'Esegue Vewport direttamente',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Apra l’URL del player nel browser integrato del pannello o nel suo URL launcher.',
        },
        {
          title: 'LG webOS',
          copy: 'Apra l’URL del player nel browser integrato o nell’app di lancio URL.',
        },
        {
          title: 'Android SoC & Android TV',
          copy: 'Chrome o un qualsiasi browser in modalità chiosco — incluse le chiavette Amazon Fire TV.',
        },
        {
          title: 'ChromeOS, Chromebox & Chromecast',
          copy: 'Metta una Chromebox in modalità chiosco, oppure trasmetta l’URL del player sullo schermo.',
        },
        {
          title: 'Qualsiasi display HTML5',
          copy: 'Smart TV, mini-PC, un Raspberry Pi da 35 € o un tablet in modalità chiosco.',
        },
      ],
      fallbackLabel: 'Schermo senza browser?',
      fallbackCopy:
        'Un pannello spoglio con solo un ingresso HDMI funziona comunque — aggiunga un piccolo dispositivo con browser (un Raspberry Pi, una chiavetta Android / Fire TV o un mini-PC), apra l’URL del player una volta e lo abbini come qualsiasi altro schermo.',
      note: 'Nessuna app nativa da installare, nessun invio a uno store, nessuna licenza per dispositivo — il player è solo un URL.',
    },
    faq: {
      heading: 'Le domande principali, con risposta.',
      seeMorePrefix: 'Altro nelle',
      seeMoreLink: 'FAQ prezzi',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'Di quale hardware ho bisogno?',
          a: 'Qualsiasi cosa esegua un browser web moderno — il player è solo una pagina web. Pannelli per segnaletica Samsung (Tizen/SSSP) e LG (webOS), display Android SoC, ChromeOS o Chromecast, Smart TV, un Raspberry Pi da 35 €, mini-PC e tablet in modalità chiosco funzionano tutti. Se un pannello ha solo un ingresso HDMI e nessun browser, collega un dispositivo con browser economico (un Pi, una chiavetta Fire TV o un mini-PC). Non c’è alcun box Vewport da comprare né licenza per dispositivo.',
        },
        {
          q: 'Come funziona l’abbinamento di uno schermo?',
          a: 'Apri l’URL del player sullo schermo, digita il codice di 6 caratteri mostrato nella dashboard, fatto. Nessuna installazione da uno store, nessuna licenza per dispositivo, nessun blocco per indirizzo MAC. Riabbini un nuovo schermo in pochi secondi.',
        },
        {
          q: 'Cosa succede se cade Internet?',
          a: 'Il player continua con la programmazione e gli asset in cache — il tuo menù non diventa una schermata «nessun segnale». Quando la rete torna, il player si risincronizza in background.',
        },
        {
          q: 'Dove sono archiviati i miei dati?',
          a: 'Ospitati nell’UE per impostazione predefinita (il team è nell’UE). Il self-hosting è un’opzione di prima classe tramite la distribuzione Odoo se il tuo team compliance ha bisogno dei server sulla tua infrastruttura.',
        },
        {
          q: 'Come ottengo assistenza?',
          a: 'Email su ogni piano a pagamento; email + chat live su Pro; SLA di 4 ore su Business; un CSM dedicato su Custom. Non nascondiamo la documentazione dietro una chiamata commerciale.',
        },
      ],
    },
    cta: {
      heading: 'Pubblica il tuo primo schermo questo pomeriggio.',
      subheading:
        'Gratis fino a 1 schermo e 100 MB di media per 1 mese — abbastanza per dimostrare che funziona nel tuo spazio prima che qualcuno firmi un ordine.',
      button: 'Inizia gratis',
    },
  },
  contact: {
    eyebrow: 'Contatti',
    title: 'Mettiti in contatto.',
    intro: 'Dicci di cosa hai bisogno e il team giusto ti risponderà. Preferisci l’e-mail? Scrivi a una delle caselle qui sotto.',
    labelName: 'Il tuo nome',
    labelEmail: 'E-mail di lavoro',
    labelCompany: 'Azienda',
    labelTopic: 'Di cosa si tratta?',
    labelMessage: 'Messaggio',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'tu@azienda.com',
    placeholderCompany: 'La tua azienda',
    placeholderMessage: 'Quanti schermi, dove e cosa vuoi che mostrino.',
    topicSales: 'Vendite e demo',
    topicSupport: 'Assistenza',
    topicSecurity: 'Sicurezza',
    topicOther: 'Altro',
    optionalTag: '(facoltativo)',
    submit: 'Invia messaggio',
    sending: 'Invio…',
    successTitle: 'Messaggio inviato.',
    successBody: 'Grazie per averci scritto: ti risponderemo via e-mail a breve.',
    errorRequiredName: 'Inserisci il tuo nome.',
    errorRequiredEmail: 'Inserisci la tua e-mail.',
    errorInvalidEmail: 'Inserisci un indirizzo e-mail valido.',
    errorRequiredMessage: 'Inserisci un messaggio.',
    errorMessage: 'Qualcosa è andato storto durante l’invio del messaggio. Riprova o scrivici direttamente.',
    emailFallbackHeading: 'Preferisci l’e-mail?',
    salesHeading: 'Vendite e demo',
    salesBody: 'Domande sui prezzi, preventivi per piani su misura, demo per team con 5+ schermi.',
    supportHeading: 'Assistenza',
    supportBody: 'Assistenza per i clienti esistenti. Il tempo di risposta dipende dal piano (e-mail su ogni piano a pagamento; SLA di 4 ore su Business).',
    securityHeading: 'Sicurezza',
    securityBody: 'Segnalazione di vulnerabilità. Includi i passaggi per riprodurla; confermiamo la ricezione entro 48 ore.',
    pressHeading: 'Stampa e partnership',
  },
  docs: {
    index: {
      eyebrow: 'Documentazione',
      title: 'Crea e gestisci i tuoi schermi.',
      subtitle:
        'Guide passo passo per tutto, dal tuo primo caricamento alle programmazioni su tutta la flotta — scritte per gli operatori, senza bisogno di programmare.',
      breadcrumb: 'Docs',
      modelHeading: 'Come si incastra Vewport',
      modelSubheading: 'I contenuti si costruiscono a livelli, come un libro.',
      modelAnalogyLabel: 'Analogia',
      groups: {
        getStarted: 'Per iniziare',
        build: 'Crea i tuoi contenuti',
        operate: 'Gestisci i tuoi schermi',
        administer: 'Amministra',
      },
    },
    article: {
      allGuides: 'Tutte le guide',
      onThisPage: 'In questa pagina',
      back: 'Torna alla documentazione',
      prevNext: 'Navigazione guide',
      previous: 'Precedente',
      next: 'Successiva',
      openApp: 'Apri Vewport',
      openAppPrompt:
        'Pronto a provarlo? Crea uno spazio gratuito e segui i passaggi.',
      englishNote:
        'Questa guida non è ancora stata tradotta — viene mostrata la versione inglese.',
    },
  },
};
