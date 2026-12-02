import type { Messages } from '../index';

/** French (fr-FR) message catalog. Mirrors en.ts exactly. */
export const fr: Messages = {
  consent: {
    title: 'Votre choix de confidentialité',
    body: "Nous aimerions utiliser des analyses respectueuses de la vie privée pour voir ce qui aide les gens à démarrer. Rien ne se charge avant votre choix, et vous pouvez le modifier à tout moment.",
    acceptAll: 'Accepter',
    decline: 'Refuser',
    preferences: 'Préférences',
    save: 'Enregistrer mes choix',
    privacyLink: 'Politique de confidentialité',
    cookiesLink: 'Politique de cookies',
    categories: {
      analyticsLabel: 'Analyse produit',
      analyticsDesc: "Statistiques d'usage respectueuses de la vie privée pour améliorer la prise en main. Pas de publicité, jamais revendu.",
      marketingLabel: 'Marketing',
      marketingDesc: 'Nous aide à mesurer quelles campagnes attirent des personnes qui en bénéficient vraiment.',
    },
  },
  chrome: {
    nav: {
      features: 'Fonctionnalités',
      pricing: 'Tarifs',
      customers: 'Clients',
      docs: 'Docs',
    },
    cta: {
      signIn: 'Se connecter',
      getStarted: 'Démarrer gratuitement',
    },
    localeSwitcherLabel: 'Langue',
    themeToggleLabel: 'Basculer le thème clair ou sombre',
    menuLabel: 'Menu de navigation',
    footer: {
      tagline: 'L’affichage dynamique qui tourne tout seul. Conçu dans l’UE.',
      groups: {
        product: 'Produit',
        useCases: 'Cas d’usage',
        company: 'Entreprise',
        legal: 'Mentions légales',
      },
      links: {
        features: 'Fonctionnalités',
        pricing: 'Tarifs',
        docs: 'Docs',
        changelog: 'Nouveautés',
        restaurants: 'Restaurants & cafés',
        retail: 'Commerce',
        office: 'Accueil bureau',
        about: 'À propos',
        customers: 'Clients',
        contact: 'Contact',
        privacy: 'Confidentialité',
        terms: 'Conditions',
        security: 'Sécurité',
        cookies: 'Cookies',
        cookieSettings: 'Paramètres des cookies',
      },
      copyright: (year: number) =>
        `© ${year} Vewport. Tous droits réservés.`,
      version: 'v0.1 · bêta publique',
    },
  },
  home: {
    hero: {
      badge: 'En bêta publique — gratuit jusqu’à 1 écran',
      title: 'Changez l’écran sans aller jusqu’à l’écran.',
      subtitle:
        'Ouvrez l’URL du lecteur sur n’importe quel affichage — une Smart TV, un vieux portable, un Raspberry Pi à 35 € derrière le comptoir — et saisissez un code à 6 caractères. C’est désormais un écran que vous pilotez depuis votre bureau. Concevez-le, planifiez-le : il continue de tourner tout seul pendant que vous vaquez à vos occupations.',
      ctaPrimary: 'Démarrer gratuitement',
      ctaSecondary: 'Voir comment ça marche',
      disclaimer: 'Sans carte bancaire. 100 Mo de médias. 1 écran. Gratuit pendant 1 mois.',
      heroTrust: [
        'Hébergé dans l’UE par défaut',
        'Pas de licence par écran',
        'Fonctionne sur le matériel que vous avez déjà',
      ] as const,
    },
    problem: {
      eyebrow: 'La situation actuelle',
      heading: 'Les logiciels d’affichage vous font trop travailler.',
      subheading:
        'Avant Vewport, mettre à jour un écran signifie généralement l’un de ces cas — et la plupart des outils n’en résolvent qu’un seul.',
      points: [
        {
          title: 'Quelqu’un se déplace avec une clé USB',
          copy: 'Le menu a changé, donc quelqu’un doit se rendre physiquement à l’écran pour le mettre à jour — à chaque fois, pour chaque site.',
        },
        {
          title: 'Un écran s’éteint et personne ne le sait',
          copy: 'Pas de tableau de bord, pas d’alerte — le premier signe qu’un problème existe est un client qui mentionne l’écran noir en vitrine.',
        },
        {
          title: 'Chaque nouvel écran, c’est un boîtier et un ticket',
          copy: 'Un lecteur média propriétaire à acheter, expédier et configurer, plus un ticket pour l’IT, avant même qu’un seul pixel ne change.',
        },
      ],
    },
    trust: {
      eyebrow: 'Conçu pour',
      categories: [
        'Restaurants',
        'Commerce',
        'Bureaux',
        'Écoles',
        'Santé',
        'Hôtellerie',
      ],
    },
    featureGrid: {
      heading: 'Trois missions qu’une plateforme d’affichage doit réussir.',
      subheading:
        'Créez un écran, décidez quand il s’affiche, et faites-lui confiance pour rester en marche. La plupart des outils ne réussissent qu’une des trois. Voici comment Vewport traite chacune.',
      items: [
        {
          title: 'Créez un écran sans designer',
          copy:
            'Ouvrez un modèle ou une toile vierge dans le navigateur, déposez votre logo et une photo, déplacez les éléments jusqu’à ce qu’ils s’alignent — les repères les aimantent pour vous. Enregistrez, réutilisez : la personne suivante de l’équipe part de votre version plutôt que d’une page blanche.',
        },
        {
          title: 'Décidez quand il s’affiche',
          copy:
            'Dites à un écran d’afficher le tableau du petit-déjeuner jusqu’à 11:00, le menu du midi jusqu’à 14:00, puis la boucle du soir. Réglé une fois. Pointez les mêmes règles vers un seul écran ou un groupe entier — les cafés basculent ensemble sans que personne ne touche une télécommande.',
        },
        {
          title: 'Tournez sur ce qui est déjà au mur',
          copy:
            'Le lecteur est une page web : une Smart TV, un vieux portable en HDMI, un Raspberry Pi ou une tablette en mode kiosque, tout fonctionne — appairé avec un code à 6 caractères, rien à installer. Si le Wi-Fi tombe, il continue de jouer la boucle en cache et se resynchronise à son retour.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'Comment ça marche',
      heading: 'D’une TV non appairée à un écran en direct, en trois étapes.',
      subheading:
        'Pas d’installateur, pas de boîtier reçu par la poste, pas de ticket pour l’IT. Appairez l’écran, concevez ce qu’il montre, réglez quand il le montre — puis laissez-le tranquille.',
      steps: [
        {
          title: 'Appairez l’écran',
          copy:
            'Sur la TV, le portable, le Pi ou la tablette, ouvrez l’URL du lecteur et saisissez le code à 6 caractères affiché dans votre tableau de bord. Il est en ligne en quelques secondes. Pas d’app store, pas de licence par appareil, pas d’adresse MAC à enregistrer.',
        },
        {
          title: 'Concevez ce qu’il montre',
          copy:
            'Partez d’un modèle ou d’une toile vierge, ajoutez des médias et aimantez les éléments à leur place. Enregistrez le tout comme un design que toute l’équipe peut réutiliser : le deuxième écran prend quelques minutes au lieu de tout recommencer.',
        },
        {
          title: 'Réglez quand il le montre, puis éloignez-vous',
          copy:
            'Ajoutez des règles selon l’heure de la journée et des règles récurrentes, diffusez vers un écran ou un groupe, et Vewport le fait tourner sans surveillance — jouant à travers une coupure réseau et se resynchronisant tout seul au retour de la connexion.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Tarifs',
      heading: 'Forfait fixe par espace de travail — jamais par écran.',
      lead: 'Trois forfaits fixes, ou composez le vôtre à partir de 5 €/écran. Jamais de frais par utilisateur.',
      compareLink: 'Comparer tous les forfaits et le configurateur Custom',
    },
    compatibility: {
      eyebrow: 'Mon écran fonctionnera-t-il ?',
      heading: 'S’il ouvre un navigateur web, il fait tourner Vewport.',
      subheading:
        'Le lecteur est une page web, donc la plupart des écrans modernes sont déjà éligibles. Nous ne vendons pas de matériel — utilisez-le sur les écrans que vous avez déjà, ou ajoutez un appareil à 35 € à ceux qui ne savent pas naviguer seuls.',
      worksLabel: 'Fait tourner Vewport directement',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Ouvrez l’URL du lecteur dans le navigateur intégré du panneau ou son lanceur d’URL.',
        },
        {
          title: 'LG webOS',
          copy: 'Ouvrez l’URL du lecteur dans le navigateur intégré ou l’app de lancement d’URL.',
        },
        {
          title: 'Android SoC & Android TV',
          copy: 'Chrome ou n’importe quel navigateur kiosque — clés Amazon Fire TV comprises.',
        },
        {
          title: 'ChromeOS, Chromebox & Chromecast',
          copy: 'Mettez une Chromebox en mode kiosque, ou castez l’URL du lecteur vers l’écran.',
        },
        {
          title: 'Tout écran HTML5',
          copy: 'Smart TV, mini-PC, un Raspberry Pi à 35 € ou une tablette en mode kiosque.',
        },
      ],
      fallbackLabel: 'Un écran sans navigateur ?',
      fallbackCopy:
        'Un panneau nu avec une simple entrée HDMI fonctionne quand même — ajoutez un petit appareil avec navigateur (un Raspberry Pi, une clé Android / Fire TV ou un mini-PC), ouvrez l’URL du lecteur une fois et appairez-le comme n’importe quel autre écran.',
      note: 'Aucune app native à installer, aucune soumission à un app store, aucune licence par appareil — le lecteur n’est qu’une URL.',
    },
    faq: {
      heading: 'Les questions clés, résolues.',
      seeMorePrefix: 'Plus dans la',
      seeMoreLink: 'FAQ tarifs',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'De quel matériel ai-je besoin ?',
          a: 'Tout ce qui fait tourner un navigateur web moderne — le lecteur n’est qu’une page web. Les panneaux de signalisation Samsung (Tizen/SSSP) et LG (webOS), les écrans Android SoC, ChromeOS ou Chromecast, les Smart TV, un Raspberry Pi à 35 €, les mini-PC et les tablettes en mode kiosque fonctionnent tous. Si un panneau n’a qu’une entrée HDMI et pas de navigateur, branchez un appareil avec navigateur bon marché (un Pi, une clé Fire TV ou un mini-PC). Aucun boîtier Vewport à acheter et aucune licence par appareil.',
        },
        {
          q: 'Comment appairer un écran ?',
          a: 'Ouvrez l’URL du lecteur sur l’écran, saisissez le code à 6 caractères affiché dans le tableau de bord, c’est fait. Aucune installation depuis un store, aucune licence par appareil, aucun verrou par adresse MAC. Ré-appairez un nouvel écran en quelques secondes.',
        },
        {
          q: 'Que se passe-t-il si Internet tombe ?',
          a: 'Le lecteur continue avec le planning et les fichiers en cache — votre menu ne bascule pas sur un écran « aucun signal ». Au retour du réseau, le lecteur se resynchronise en arrière-plan.',
        },
        {
          q: 'Où sont stockées mes données ?',
          a: 'Hébergées dans l’UE par défaut (l’équipe est dans l’UE). L’auto-hébergement est une option à part entière via la distribution Odoo si votre équipe conformité a besoin des serveurs sur votre infrastructure.',
        },
        {
          q: 'Comment obtenir de l’aide ?',
          a: 'E-mail sur tous les plans payants ; e-mail + chat en direct sur Pro ; SLA de 4 heures sur Business ; un CSM dédié sur Custom. Nous ne cachons pas la documentation derrière un appel commercial.',
        },
      ],
    },
    cta: {
      heading: 'Publiez votre premier écran cet après-midi.',
      subheading:
        'Gratuit jusqu’à 1 écran et 100 Mo de médias pendant 1 mois — assez pour prouver que ça marche chez vous avant que quiconque signe un bon de commande.',
      button: 'Démarrer gratuitement',
    },
  },
  contact: {
    eyebrow: 'Contact',
    title: 'Contactez-nous.',
    intro: 'Dites-nous ce dont vous avez besoin et la bonne équipe vous répond. Vous préférez l’e-mail ? Écrivez à l’une des adresses ci-dessous.',
    labelName: 'Votre nom',
    labelEmail: 'E-mail professionnel',
    labelCompany: 'Entreprise',
    labelTopic: 'De quoi s’agit-il ?',
    labelMessage: 'Message',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'vous@entreprise.com',
    placeholderCompany: 'Votre entreprise',
    placeholderMessage: 'Combien d’écrans, où, et ce qu’ils doivent afficher.',
    topicSales: 'Ventes & démos',
    topicSupport: 'Assistance',
    topicSecurity: 'Sécurité',
    topicOther: 'Autre chose',
    optionalTag: '(facultatif)',
    submit: 'Envoyer le message',
    sending: 'Envoi…',
    successTitle: 'Message envoyé.',
    successBody: 'Merci pour votre message — nous vous répondrons par e-mail très prochainement.',
    errorRequiredName: 'Veuillez saisir votre nom.',
    errorRequiredEmail: 'Veuillez saisir votre e-mail.',
    errorInvalidEmail: 'Veuillez saisir une adresse e-mail valide.',
    errorRequiredMessage: 'Veuillez saisir un message.',
    errorMessage: 'Une erreur s’est produite lors de l’envoi de votre message. Veuillez réessayer ou nous écrire directement.',
    emailFallbackHeading: 'Vous préférez l’e-mail ?',
    salesHeading: 'Ventes & démos',
    salesBody: 'Questions de tarifs, devis pour les plans sur mesure, démos pour les équipes de 5 écrans et plus.',
    supportHeading: 'Assistance',
    supportBody: 'Assistance pour les clients existants. Le délai de réponse dépend du plan (e-mail sur chaque plan payant ; SLA de 4 heures sur Business).',
    securityHeading: 'Sécurité',
    securityBody: 'Signalement de vulnérabilités. Merci d’inclure les étapes de reproduction ; nous accusons réception sous 48 heures.',
    pressHeading: 'Presse & partenariats',
  },
  docs: {
    index: {
      eyebrow: 'Documentation',
      title: 'Concevez et faites tourner vos écrans.',
      subtitle:
        'Des guides pas à pas pour tout, de votre premier import aux plannings de toute la flotte — écrits pour les opérateurs, sans aucun code.',
      breadcrumb: 'Docs',
      modelHeading: 'Comment Vewport s’articule',
      modelSubheading: 'Le contenu se construit par couches, comme un livre.',
      modelAnalogyLabel: 'Analogie',
      groups: {
        getStarted: 'Pour commencer',
        build: 'Construire votre contenu',
        operate: 'Faire tourner vos écrans',
        administer: 'Administrer',
      },
    },
    article: {
      allGuides: 'Tous les guides',
      onThisPage: 'Sur cette page',
      back: 'Retour aux docs',
      prevNext: 'Navigation des guides',
      previous: 'Précédent',
      next: 'Suivant',
      openApp: 'Ouvrir Vewport',
      openAppPrompt: 'Envie d’essayer ? Créez un espace gratuit et suivez le guide.',
      englishNote:
        'Ce guide n’a pas encore été traduit — affichage de la version anglaise.',
    },
  },
};
