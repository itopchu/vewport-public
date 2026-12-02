import type { Messages } from '../index';

/** Spanish (es-ES) message catalog. Mirrors en.ts exactly. */
export const es: Messages = {
  consent: {
    title: 'Tu elección de privacidad',
    body: 'Nos gustaría usar analíticas respetuosas con la privacidad para ver qué ayuda a empezar. No se carga nada hasta que elijas, y puedes cambiarlo cuando quieras.',
    acceptAll: 'Aceptar',
    decline: 'Rechazar',
    preferences: 'Preferencias',
    save: 'Guardar opciones',
    privacyLink: 'Política de privacidad',
    cookiesLink: 'Política de cookies',
    categories: {
      analyticsLabel: 'Analítica de producto',
      analyticsDesc: 'Estadísticas de uso respetuosas con la privacidad para mejorar la incorporación. Sin anuncios, nunca se venden.',
      marketingLabel: 'Marketing',
      marketingDesc: 'Nos ayuda a medir qué campañas atraen a personas que realmente se benefician.',
    },
  },
  chrome: {
    nav: {
      features: 'Funciones',
      pricing: 'Precios',
      customers: 'Clientes',
      docs: 'Docs',
    },
    cta: {
      signIn: 'Iniciar sesión',
      getStarted: 'Empezar gratis',
    },
    localeSwitcherLabel: 'Idioma',
    themeToggleLabel: 'Cambiar entre tema claro u oscuro',
    menuLabel: 'Menú de navegación',
    footer: {
      tagline: 'Señalización digital que se gestiona sola. Hecha en la UE.',
      groups: {
        product: 'Producto',
        useCases: 'Casos de uso',
        company: 'Empresa',
        legal: 'Legal',
      },
      links: {
        features: 'Funciones',
        pricing: 'Precios',
        docs: 'Docs',
        changelog: 'Novedades',
        restaurants: 'Restaurantes y cafeterías',
        retail: 'Comercio',
        office: 'Recepción de oficina',
        about: 'Acerca de',
        customers: 'Clientes',
        contact: 'Contacto',
        privacy: 'Privacidad',
        terms: 'Términos',
        security: 'Seguridad',
        cookies: 'Cookies',
        cookieSettings: 'Configuración de cookies',
      },
      copyright: (year: number) =>
        `© ${year} Vewport. Todos los derechos reservados.`,
      version: 'v0.1 · beta pública',
    },
  },
  home: {
    hero: {
      badge: 'Ahora en beta pública — gratis hasta 1 pantalla',
      title: 'Cambia la pantalla sin ir hasta la pantalla.',
      subtitle:
        'Abre la URL del reproductor en cualquier display — una Smart TV, un portátil viejo, una Raspberry Pi de 35 € detrás del mostrador — y escribe un código de 6 caracteres. Ya es una pantalla que controlas desde tu escritorio. Diséñala, prográmala, y sigue reproduciendo sola mientras tú sigues con tu día.',
      ctaPrimary: 'Empezar gratis',
      ctaSecondary: 'Ver cómo funciona',
      disclaimer: 'Sin tarjeta. 100 MB de medios. 1 pantalla. Gratis durante 1 mes.',
      heroTrust: [
        'Alojado en la UE por defecto',
        'Sin licencia por pantalla',
        'Funciona en el hardware que ya tienes',
      ] as const,
    },
    problem: {
      eyebrow: 'La situación actual',
      heading: 'El software de señalización te hace trabajar de más.',
      subheading:
        'Antes de Vewport, actualizar una pantalla suele significar una de estas cosas — y la mayoría de herramientas solo resuelven una.',
      points: [
        {
          title: 'Alguien va hasta allí con un USB',
          copy: 'El menú cambió, así que alguien tiene que ir físicamente hasta la pantalla para actualizarla — cada vez, en cada local.',
        },
        {
          title: 'Una pantalla se apaga y nadie se entera',
          copy: 'Sin panel, sin aviso — la primera señal de que algo falla es un cliente que menciona la pantalla en negro del escaparate.',
        },
        {
          title: 'Cada pantalla nueva implica una caja y un ticket',
          copy: 'Un reproductor de medios propietario que comprar, enviar y configurar, más un ticket para TI, antes de que cambie un solo píxel.',
        },
      ],
    },
    trust: {
      eyebrow: 'Creado para',
      categories: [
        'Restaurantes',
        'Comercio',
        'Oficinas',
        'Colegios',
        'Sanidad',
        'Hostelería',
      ],
    },
    featureGrid: {
      heading: 'Tres tareas que una plataforma de señalización debe bordar.',
      subheading:
        'Crea una pantalla, decide cuándo se muestra y confía en que siga en pie. La mayoría de herramientas dominan una de las tres. Así es como Vewport resuelve cada una.',
      items: [
        {
          title: 'Crea una pantalla sin diseñador',
          copy:
            'Abre una plantilla o un lienzo en blanco en el navegador, suelta tu logo y una foto, arrastra las cosas hasta que cuadren — las guías las alinean por ti. Guárdalo, reutilízalo, y la siguiente persona del equipo parte de tu versión en lugar de una página en blanco.',
        },
        {
          title: 'Decide cuándo se muestra',
          copy:
            'Dile a una pantalla que muestre el tablón del desayuno hasta las 11:00, el menú del mediodía hasta las 14:00 y luego el bucle de la tarde. Configúralo una vez. Apunta las mismas reglas a una pantalla o a un grupo entero — las cafeterías cambian a la vez sin que nadie toque un mando.',
        },
        {
          title: 'Funciona en lo que ya tienes en la pared',
          copy:
            'El reproductor es una página web, así que una Smart TV, un portátil viejo por HDMI, una Raspberry Pi o una tablet en modo quiosco sirven — vinculados con un código de 6 caracteres, sin nada que instalar. Si se cae el Wi-Fi sigue reproduciendo el bucle en caché y se resincroniza al volver.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'Cómo funciona',
      heading: 'De una TV sin vincular a una pantalla en vivo en tres pasos.',
      subheading:
        'Sin instalador, sin caja por correo, sin ticket para TI. Vincula la pantalla, crea lo que muestra, define cuándo lo muestra — y luego déjala en paz.',
      steps: [
        {
          title: 'Vincula la pantalla',
          copy:
            'En la TV, el portátil, la Pi o la tablet, abre la URL del reproductor y escribe el código de 6 caracteres de tu panel. Está en línea en unos segundos. Sin tienda de apps, sin licencia por dispositivo, sin dirección MAC que registrar.',
        },
        {
          title: 'Crea lo que muestra',
          copy:
            'Parte de una plantilla o de un lienzo en blanco, añade medios y ajusta los elementos a su sitio. Guárdalo como un diseño que todo el equipo puede reutilizar, para que la segunda pantalla lleve minutos en lugar de empezar de cero.',
        },
        {
          title: 'Define cuándo se muestra y aléjate',
          copy:
            'Añade reglas por hora del día y recurrentes, envía a una pantalla o a un grupo, y Vewport la ejecuta sin supervisión — reproduciendo a través de una caída de red y resincronizándose sola cuando vuelve la conexión.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Precios',
      heading: 'Tarifa fija por espacio de trabajo — nunca por pantalla.',
      lead: 'Tres planes fijos, o crea el tuyo desde 5 €/pantalla. Nunca hay coste por usuario.',
      compareLink: 'Compara todos los planes y el configurador Custom',
    },
    compatibility: {
      eyebrow: '¿Funcionará mi pantalla?',
      heading: 'Si abre un navegador web, ejecuta Vewport.',
      subheading:
        'El reproductor es una página web, así que la mayoría de las pantallas modernas ya cumplen. No vendemos hardware — úsalo en las pantallas que ya tienes, o añade un dispositivo de 35 € a las que no pueden navegar por sí solas.',
      worksLabel: 'Ejecuta Vewport directamente',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Abre la URL del reproductor en el navegador integrado del panel o en su lanzador de URL.',
        },
        {
          title: 'LG webOS',
          copy: 'Abre la URL del reproductor en el navegador integrado o en la app de lanzamiento de URL.',
        },
        {
          title: 'Android SoC y Android TV',
          copy: 'Chrome o cualquier navegador de quiosco — incluidos los Amazon Fire TV.',
        },
        {
          title: 'ChromeOS, Chromebox y Chromecast',
          copy: 'Pon una Chromebox en modo quiosco, o transmite la URL del reproductor a la pantalla.',
        },
        {
          title: 'Cualquier pantalla HTML5',
          copy: 'Smart TV, mini-PC, una Raspberry Pi de 35 € o una tablet en modo quiosco.',
        },
      ],
      fallbackLabel: '¿Pantalla sin navegador?',
      fallbackCopy:
        'Un panel sencillo con solo una entrada HDMI también sirve — añade un pequeño dispositivo con navegador (una Raspberry Pi, un Android / Fire TV o un mini-PC), abre la URL del reproductor una vez y vincúlalo como cualquier otra pantalla.',
      note: 'Sin app nativa que instalar, sin envío a una tienda de apps, sin licencia por dispositivo — el reproductor es solo una URL.',
    },
    faq: {
      heading: 'Las preguntas clave, respondidas.',
      seeMorePrefix: 'Más en las',
      seeMoreLink: 'FAQ de precios',
      seeMoreSuffix: '.',
      items: [
        {
          q: '¿Qué hardware necesito?',
          a: 'Cualquier cosa que ejecute un navegador web moderno — el reproductor es solo una página web. Paneles de señalización Samsung (Tizen/SSSP) y LG (webOS), pantallas Android SoC, ChromeOS o Chromecast, Smart TV, una Raspberry Pi de 35 €, mini-PC y tablets en modo quiosco funcionan todos. Si un panel solo tiene una entrada HDMI y no tiene navegador, conecta un dispositivo con navegador barato (una Pi, un Fire TV o un mini-PC). No hay ninguna caja de Vewport que comprar ni licencia por dispositivo.',
        },
        {
          q: '¿Cómo se vincula una pantalla?',
          a: 'Abre la URL del reproductor en la pantalla, escribe el código de 6 caracteres que mostramos en el panel, listo. Sin instalación desde una tienda, sin licencia por dispositivo, sin bloqueo por dirección MAC. Revincula a una pantalla nueva en segundos.',
        },
        {
          q: '¿Qué pasa si se cae internet?',
          a: 'El reproductor sigue con el horario y los recursos en caché — tu menú no se queda en una pantalla de «sin señal». Cuando vuelve la red, el reproductor se resincroniza en segundo plano.',
        },
        {
          q: '¿Dónde se guardan mis datos?',
          a: 'Alojados en la UE por defecto (el equipo está en la UE). El autoalojamiento es una opción de primera clase mediante la distribución de Odoo si tu equipo de cumplimiento necesita los servidores en tu propia infraestructura.',
        },
        {
          q: '¿Cómo consigo ayuda?',
          a: 'Correo en todos los planes de pago; correo + chat en vivo en Pro; SLA de 4 horas en Business; un CSM dedicado en Custom. No escondemos la documentación tras una llamada comercial.',
        },
      ],
    },
    cta: {
      heading: 'Publica tu primera pantalla esta tarde.',
      subheading:
        'Gratis hasta 1 pantalla y 100 MB de medios durante 1 mes — suficiente para demostrar que funciona en tu espacio antes de que nadie firme un pedido.',
      button: 'Empezar gratis',
    },
  },
  contact: {
    eyebrow: 'Contacto',
    title: 'Ponte en contacto.',
    intro: 'Cuéntanos qué necesitas y el equipo adecuado te responderá. ¿Prefieres el correo? Escribe a cualquiera de los buzones de abajo.',
    labelName: 'Tu nombre',
    labelEmail: 'Correo de trabajo',
    labelCompany: 'Empresa',
    labelTopic: '¿De qué se trata?',
    labelMessage: 'Mensaje',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'tu@empresa.com',
    placeholderCompany: 'Tu empresa',
    placeholderMessage: 'Cuántas pantallas, dónde y qué quieres que muestren.',
    topicSales: 'Ventas y demos',
    topicSupport: 'Soporte',
    topicSecurity: 'Seguridad',
    topicOther: 'Otra cosa',
    optionalTag: '(opcional)',
    submit: 'Enviar mensaje',
    sending: 'Enviando…',
    successTitle: 'Mensaje enviado.',
    successBody: 'Gracias por escribirnos: te responderemos por correo en breve.',
    errorRequiredName: 'Introduce tu nombre.',
    errorRequiredEmail: 'Introduce tu correo electrónico.',
    errorInvalidEmail: 'Introduce una dirección de correo válida.',
    errorRequiredMessage: 'Escribe un mensaje.',
    errorMessage: 'Algo salió mal al enviar tu mensaje. Inténtalo de nuevo o escríbenos directamente.',
    emailFallbackHeading: '¿Prefieres el correo?',
    salesHeading: 'Ventas y demos',
    salesBody: 'Consultas de precios, presupuestos para planes a medida, demos para equipos de 5 o más pantallas.',
    supportHeading: 'Soporte',
    supportBody: 'Soporte para clientes existentes. El tiempo de respuesta depende del plan (correo en todos los planes de pago; SLA de 4 horas en Business).',
    securityHeading: 'Seguridad',
    securityBody: 'Divulgación de vulnerabilidades. Incluye los pasos para reproducirla; confirmamos la recepción en un plazo de 48 horas.',
    pressHeading: 'Prensa y colaboraciones',
  },
  docs: {
    index: {
      eyebrow: 'Documentación',
      title: 'Crea y gestiona tus pantallas.',
      subtitle:
        'Guías paso a paso para todo, desde tu primera subida hasta los horarios de toda la flota — escritas para operadores, sin necesidad de programar.',
      breadcrumb: 'Docs',
      modelHeading: 'Cómo encaja todo en Vewport',
      modelSubheading: 'El contenido se construye por capas, como un libro.',
      modelAnalogyLabel: 'Analogía',
      groups: {
        getStarted: 'Primeros pasos',
        build: 'Crea tu contenido',
        operate: 'Gestiona tus pantallas',
        administer: 'Administra',
      },
    },
    article: {
      allGuides: 'Todas las guías',
      onThisPage: 'En esta página',
      back: 'Volver a Docs',
      prevNext: 'Navegación de guías',
      previous: 'Anterior',
      next: 'Siguiente',
      openApp: 'Abrir Vewport',
      openAppPrompt: '¿Listo para probarlo? Crea un espacio gratis y sigue los pasos.',
      englishNote:
        'Esta guía aún no se ha traducido — mostrando la versión en inglés.',
    },
  },
};
