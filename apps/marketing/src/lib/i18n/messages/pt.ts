import type { Messages } from '../index';

/** Portuguese (pt-PT) message catalog. Mirrors en.ts exactly. */
export const pt: Messages = {
  consent: {
    title: 'A sua escolha de privacidade',
    body: 'Gostaríamos de usar análises que respeitam a privacidade para perceber o que ajuda as pessoas a começar. Nada é carregado até você escolher e pode alterar a qualquer momento.',
    acceptAll: 'Aceitar',
    decline: 'Recusar',
    preferences: 'Preferências',
    save: 'Guardar escolhas',
    privacyLink: 'Política de privacidade',
    cookiesLink: 'Política de cookies',
    categories: {
      analyticsLabel: 'Análise do produto',
      analyticsDesc: 'Estatísticas de uso que respeitam a privacidade para melhorar a integração. Sem anúncios, nunca vendidas.',
      marketingLabel: 'Marketing',
      marketingDesc: 'Ajuda-nos a medir que campanhas trazem pessoas que realmente beneficiam.',
    },
  },
  chrome: {
    nav: {
      features: 'Funcionalidades',
      pricing: 'Preços',
      customers: 'Clientes',
      docs: 'Docs',
    },
    cta: {
      signIn: 'Entrar',
      getStarted: 'Começar grátis',
    },
    localeSwitcherLabel: 'Idioma',
    themeToggleLabel: 'Alternar tema claro ou escuro',
    menuLabel: 'Menu de navegação',
    footer: {
      tagline: 'Sinalização digital que se gere sozinha. Feita na UE.',
      groups: {
        product: 'Produto',
        useCases: 'Casos de uso',
        company: 'Empresa',
        legal: 'Legal',
      },
      links: {
        features: 'Funcionalidades',
        pricing: 'Preços',
        docs: 'Docs',
        changelog: 'Novidades',
        restaurants: 'Restaurantes e cafés',
        retail: 'Retalho',
        office: 'Receção de escritório',
        about: 'Sobre',
        customers: 'Clientes',
        contact: 'Contacto',
        privacy: 'Privacidade',
        terms: 'Termos',
        security: 'Segurança',
        cookies: 'Cookies',
        cookieSettings: 'Definições de cookies',
      },
      copyright: (year: number) =>
        `© ${year} Vewport. Todos os direitos reservados.`,
      version: 'v0.1 · beta pública',
    },
  },
  home: {
    hero: {
      badge: 'Agora em beta pública — grátis até 1 ecrã',
      title: 'Mude o ecrã sem ir até ao ecrã.',
      subtitle:
        'Abra o URL do leitor em qualquer monitor — uma smart TV, um portátil antigo, um Raspberry Pi de 35 € atrás do balcão — e escreva um código de 6 caracteres. A partir daí é um ecrã que controla da sua secretária. Desenhe-o, agende-o e ele continua a reproduzir sozinho enquanto trata do resto do dia.',
      ctaPrimary: 'Começar grátis',
      ctaSecondary: 'Ver como funciona',
      disclaimer: 'Sem cartão. 100 MB de média. 1 ecrã. Grátis durante 1 mês.',
      heroTrust: [
        'Alojado na UE por predefinição',
        'Sem licença por ecrã',
        'Funciona no hardware que já tem',
      ] as const,
    },
    problem: {
      eyebrow: 'O status quo',
      heading: 'O software de sinalização obriga-o a trabalhar demasiado.',
      subheading:
        'Antes do Vewport, atualizar um ecrã costuma significar uma destas coisas — e a maioria das ferramentas só resolve uma.',
      points: [
        {
          title: 'Alguém desloca-se com uma pen USB',
          copy: 'O menu mudou, por isso alguém tem de ir fisicamente até ao ecrã para o atualizar — sempre, em cada local.',
        },
        {
          title: 'Um ecrã apaga-se e ninguém dá por isso',
          copy: 'Sem painel, sem alerta — o primeiro sinal de que algo está errado é um cliente a mencionar o ecrã apagado na montra.',
        },
        {
          title: 'Cada novo ecrã significa uma caixa e um ticket',
          copy: 'Um leitor de media proprietário para comprar, enviar e configurar, mais um ticket para a TI, antes de sequer um pixel mudar.',
        },
      ],
    },
    trust: {
      eyebrow: 'Construído para',
      categories: [
        'Restaurantes',
        'Retalho',
        'Escritórios',
        'Escolas',
        'Saúde',
        'Hotelaria',
      ],
    },
    featureGrid: {
      heading: 'Três tarefas que uma stack de sinalização deve fazer bem.',
      subheading:
        'Faça um ecrã, decida quando aparece e confie que se mantém de pé. A maioria das ferramentas faz bem uma das três. Eis como o Vewport trata de cada uma.',
      items: [
        {
          title: 'Faça um ecrã sem um designer',
          copy:
            'Abra um modelo ou uma tela em branco no navegador, largue o seu logótipo e uma foto, arraste até tudo ficar alinhado — as guias encaixam por si. Guarde, reutilize, e a próxima pessoa da equipa parte da sua versão em vez de uma página em branco.',
        },
        {
          title: 'Decida quando aparece',
          copy:
            'Diga a um ecrã para mostrar o quadro do pequeno-almoço até às 11:00, o menu de almoço até às 14:00 e depois o loop da noite. Defina uma vez. Aponte as mesmas regras a um ecrã ou a um grupo inteiro — os cafés trocam todos ao mesmo tempo sem ninguém tocar num comando.',
        },
        {
          title: 'Corra no que já está na parede',
          copy:
            'O leitor é uma página web, por isso uma smart TV, um portátil antigo por HDMI, um Raspberry Pi ou um tablet em modo quiosque funcionam todos — emparelhados com um código de 6 caracteres, nada para instalar. Se o Wi-Fi cair, continua a reproduzir o loop em cache e ressincroniza quando voltar.',
        },
      ],
    },
    howItWorks: {
      eyebrow: 'Como funciona',
      heading: 'De uma TV por emparelhar a um ecrã ao vivo em três passos.',
      subheading:
        'Sem instalador, sem caixa pelo correio, sem ticket para a TI. Emparelhe o ecrã, construa o que mostra, defina quando mostra — e depois deixe-o em paz.',
      steps: [
        {
          title: 'Emparelhe o ecrã',
          copy:
            'Na TV, portátil, Pi ou tablet, abra o URL do leitor e escreva o código de 6 caracteres do seu painel. Fica online em poucos segundos. Sem loja de apps, sem licença por dispositivo, sem endereço MAC para registar.',
        },
        {
          title: 'Construa o que mostra',
          copy:
            'Comece de um modelo ou de uma tela em branco, adicione media e encaixe os elementos no sítio. Guarde como um design que toda a equipa pode reutilizar, para que o segundo ecrã leve minutos em vez de recomeçar do zero.',
        },
        {
          title: 'Defina quando mostra e siga em frente',
          copy:
            'Adicione regras por hora do dia e recorrentes, envie para um ecrã ou um grupo, e o Vewport executa sem supervisão — reproduzindo mesmo com uma falha de rede e ressincronizando sozinho quando a ligação volta.',
        },
      ],
    },
    pricingTeaser: {
      eyebrow: 'Preços',
      heading: 'Preço fixo por workspace — nunca por ecrã.',
      lead: 'Três planos fixos, ou monte o seu a partir de 5 €/ecrã. Nunca há custo por utilizador.',
      compareLink: 'Compare todos os planos e o configurador Custom',
    },
    compatibility: {
      eyebrow: 'O meu ecrã vai funcionar?',
      heading: 'Se abrir um navegador web, executa o Vewport.',
      subheading:
        'O reprodutor é uma página web, por isso a maioria dos ecrãs modernos já cumpre os requisitos. Não vendemos hardware — execute-o nos ecrãs que já tem, ou acrescente um dispositivo de 35 € aos que não conseguem navegar sozinhos.',
      worksLabel: 'Executa o Vewport diretamente',
      works: [
        {
          title: 'Samsung Tizen / SSSP',
          copy: 'Abra o URL do reprodutor no navegador integrado do painel ou no seu lançador de URL.',
        },
        {
          title: 'LG webOS',
          copy: 'Abra o URL do reprodutor no navegador integrado ou na app de lançamento de URL.',
        },
        {
          title: 'Android SoC e Android TV',
          copy: 'Chrome ou qualquer navegador de quiosque — incluindo as pens Amazon Fire TV.',
        },
        {
          title: 'ChromeOS, Chromebox e Chromecast',
          copy: 'Ponha uma Chromebox em modo quiosque, ou transmita o URL do reprodutor para o ecrã.',
        },
        {
          title: 'Qualquer ecrã HTML5',
          copy: 'Smart TVs, mini-PCs, um Raspberry Pi de 35 € ou um tablet em modo quiosque.',
        },
      ],
      fallbackLabel: 'Ecrã sem navegador?',
      fallbackCopy:
        'Um painel simples com apenas uma entrada HDMI também funciona — acrescente um pequeno dispositivo com navegador (um Raspberry Pi, uma pen Android / Fire TV ou um mini-PC), abra o URL do reprodutor uma vez e emparelhe-o como qualquer outro ecrã.',
      note: 'Sem app nativa para instalar, sem submissão a uma loja de apps, sem licença por dispositivo — o reprodutor é apenas um URL.',
    },
    faq: {
      heading: 'As perguntas principais, respondidas.',
      seeMorePrefix: 'Mais nas',
      seeMoreLink: 'FAQ de preços',
      seeMoreSuffix: '.',
      items: [
        {
          q: 'De que hardware preciso?',
          a: 'Qualquer coisa que corra um navegador web moderno — o reprodutor é apenas uma página web. Painéis de sinalização Samsung (Tizen/SSSP) e LG (webOS), ecrãs Android SoC, ChromeOS ou Chromecast, Smart TVs, um Raspberry Pi de 35 €, mini-PCs e tablets em modo quiosque funcionam todos. Se um painel só tiver uma entrada HDMI e não tiver navegador, ligue um dispositivo com navegador barato (um Pi, uma pen Fire TV ou um mini-PC). Não há nenhuma caixa Vewport para comprar nem licença por dispositivo.',
        },
        {
          q: 'Como funciona o emparelhamento de um ecrã?',
          a: 'Abra o URL do reprodutor no ecrã, escreva o código de 6 caracteres que mostramos no painel, pronto. Sem instalação a partir de uma loja, sem licença por dispositivo, sem bloqueio por endereço MAC. Reemparelhe um novo ecrã em segundos.',
        },
        {
          q: 'O que acontece quando a internet cai?',
          a: 'O reprodutor continua com o agendamento e os ativos em cache — o seu menu não fica num ecrã de «sem sinal». Quando a rede volta, o reprodutor ressincroniza em segundo plano.',
        },
        {
          q: 'Onde são guardados os meus dados?',
          a: 'Alojados na UE por predefinição (a equipa está na UE). O alojamento próprio é uma opção de primeira classe através da distribuição Odoo se a sua equipa de conformidade precisar dos servidores na sua própria infraestrutura.',
        },
        {
          q: 'Como obtenho ajuda?',
          a: 'E-mail em todos os planos pagos; e-mail + chat ao vivo no Pro; SLA de 4 horas no Business; um CSM dedicado no Custom. Não escondemos a documentação atrás de uma chamada comercial.',
        },
      ],
    },
    cta: {
      heading: 'Publique o seu primeiro ecrã esta tarde.',
      subheading:
        'Grátis até 1 ecrã e 100 MB de média durante 1 mês — suficiente para provar que funciona no seu espaço antes de alguém assinar uma encomenda.',
      button: 'Começar grátis',
    },
  },
  contact: {
    eyebrow: 'Contacto',
    title: 'Fale connosco.',
    intro: 'Diga-nos o que precisa e a equipa certa responde. Prefere e-mail? Escreva para qualquer uma das caixas abaixo.',
    labelName: 'O seu nome',
    labelEmail: 'E-mail profissional',
    labelCompany: 'Empresa',
    labelTopic: 'Sobre o que é?',
    labelMessage: 'Mensagem',
    placeholderName: 'Ada Lovelace',
    placeholderEmail: 'voce@empresa.com',
    placeholderCompany: 'A sua empresa',
    placeholderMessage: 'Quantos ecrãs, onde e o que quer que mostrem.',
    topicSales: 'Vendas e demos',
    topicSupport: 'Apoio',
    topicSecurity: 'Segurança',
    topicOther: 'Outro assunto',
    optionalTag: '(opcional)',
    submit: 'Enviar mensagem',
    sending: 'A enviar…',
    successTitle: 'Mensagem enviada.',
    successBody: 'Obrigado pelo seu contacto — responderemos por e-mail em breve.',
    errorRequiredName: 'Introduza o seu nome.',
    errorRequiredEmail: 'Introduza o seu e-mail.',
    errorInvalidEmail: 'Introduza um endereço de e-mail válido.',
    errorRequiredMessage: 'Escreva uma mensagem.',
    errorMessage: 'Ocorreu um erro ao enviar a sua mensagem. Tente novamente ou escreva-nos diretamente.',
    emailFallbackHeading: 'Prefere e-mail?',
    salesHeading: 'Vendas e demos',
    salesBody: 'Questões de preços, orçamentos para planos à medida, demos para equipas com 5+ ecrãs.',
    supportHeading: 'Apoio',
    supportBody: 'Apoio a clientes existentes. O tempo de resposta depende do plano (e-mail em todos os planos pagos; SLA de 4 horas no Business).',
    securityHeading: 'Segurança',
    securityBody: 'Divulgação de vulnerabilidades. Inclua os passos para reproduzir; confirmamos a receção no prazo de 48 horas.',
    pressHeading: 'Imprensa e parcerias',
  },
  docs: {
    index: {
      eyebrow: 'Documentação',
      title: 'Construa e gira os seus ecrãs.',
      subtitle:
        'Guias passo a passo para tudo, desde o primeiro carregamento até aos agendamentos em toda a frota — escritos para operadores, sem necessidade de programação.',
      breadcrumb: 'Docs',
      modelHeading: 'Como o Vewport se encaixa',
      modelSubheading: 'O conteúdo constrói-se em camadas, como um livro.',
      modelAnalogyLabel: 'Analogia',
      groups: {
        getStarted: 'Começar',
        build: 'Construir o seu conteúdo',
        operate: 'Gerir os seus ecrãs',
        administer: 'Administrar',
      },
    },
    article: {
      allGuides: 'Todos os guias',
      onThisPage: 'Nesta página',
      back: 'Voltar à documentação',
      prevNext: 'Navegação de guias',
      previous: 'Anterior',
      next: 'Seguinte',
      openApp: 'Abrir o Vewport',
      openAppPrompt: 'Pronto para experimentar? Crie um espaço grátis e acompanhe.',
      englishNote:
        'Este guia ainda não foi traduzido — a mostrar a versão em inglês.',
    },
  },
};
