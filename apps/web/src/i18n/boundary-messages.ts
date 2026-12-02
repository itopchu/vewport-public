/**
 * Self-contained, bundled translations for the root App-Router boundary
 * files (`src/app/error.tsx` and `src/app/not-found.tsx`).
 *
 * Why a hand-bundled map instead of `useTranslations` / `getMessages`:
 * these boundaries can render OUTSIDE a guaranteed `NextIntlClientProvider`.
 * `error.tsx` in particular catches errors that may originate in the
 * provider tree itself, so it must localise without depending on next-intl
 * runtime context. The app pins the active locale in a cookie
 * (`COOKIE_NAME`, see `./routing`) rather than a URL segment, so both
 * boundaries can recover the locale cheaply — the server reads it from
 * `next/headers`, the client from `document.cookie`.
 *
 * Only the handful of boundary strings live here (not whole catalogs), so
 * the client bundle stays tiny. Keep these in lockstep with the
 * `boundaries` namespace in `messages/<locale>.json` (the in-app, next-intl
 * path uses those; this map is the provider-free fallback for the
 * boundaries only).
 */
import { DEFAULT_LOCALE, isLocale, COOKIE_NAME, type Locale } from './routing';

export interface BoundaryMessages {
  readonly error: {
    readonly eyebrow: string;
    readonly title: string;
    readonly description: string;
    /** Suffix shown with the error digest; `{digest}` is replaced. */
    readonly reference: string;
    readonly tryAgain: string;
  };
  readonly notFound: {
    readonly eyebrow: string;
    readonly title: string;
    readonly description: string;
    readonly goToDashboard: string;
  };
}

const MESSAGES: Record<Locale, BoundaryMessages> = {
  en: {
    error: {
      eyebrow: 'Error',
      title: 'Something went wrong',
      description: 'An unexpected error occurred. Please try again.',
      reference: 'ref: {digest}',
      tryAgain: 'Try again',
    },
    notFound: {
      eyebrow: '404',
      title: 'Page not found',
      description: "The page you're looking for doesn't exist or has been moved.",
      goToDashboard: 'Go to dashboard',
    },
  },
  de: {
    error: {
      eyebrow: 'Fehler',
      title: 'Etwas ist schiefgelaufen',
      description: 'Ein unerwarteter Fehler ist aufgetreten. Bitte versuchen Sie es erneut.',
      reference: 'Ref: {digest}',
      tryAgain: 'Erneut versuchen',
    },
    notFound: {
      eyebrow: '404',
      title: 'Seite nicht gefunden',
      description: 'Die gesuchte Seite existiert nicht oder wurde verschoben.',
      goToDashboard: 'Zum Dashboard',
    },
  },
  fr: {
    error: {
      eyebrow: 'Erreur',
      title: 'Une erreur est survenue',
      description: "Une erreur inattendue s'est produite. Veuillez réessayer.",
      reference: 'réf. : {digest}',
      tryAgain: 'Réessayer',
    },
    notFound: {
      eyebrow: '404',
      title: 'Page introuvable',
      description: "La page que vous recherchez n'existe pas ou a été déplacée.",
      goToDashboard: 'Aller au tableau de bord',
    },
  },
  es: {
    error: {
      eyebrow: 'Error',
      title: 'Algo salió mal',
      description: 'Se produjo un error inesperado. Inténtalo de nuevo.',
      reference: 'ref.: {digest}',
      tryAgain: 'Reintentar',
    },
    notFound: {
      eyebrow: '404',
      title: 'Página no encontrada',
      description: 'La página que buscas no existe o se ha movido.',
      goToDashboard: 'Ir al panel',
    },
  },
  it: {
    error: {
      eyebrow: 'Errore',
      title: 'Qualcosa è andato storto',
      description: 'Si è verificato un errore imprevisto. Riprova.',
      reference: 'rif.: {digest}',
      tryAgain: 'Riprova',
    },
    notFound: {
      eyebrow: '404',
      title: 'Pagina non trovata',
      description: 'La pagina che cerchi non esiste o è stata spostata.',
      goToDashboard: 'Vai alla dashboard',
    },
  },
  nl: {
    error: {
      eyebrow: 'Fout',
      title: 'Er is iets misgegaan',
      description: 'Er is een onverwachte fout opgetreden. Probeer het opnieuw.',
      reference: 'ref: {digest}',
      tryAgain: 'Opnieuw proberen',
    },
    notFound: {
      eyebrow: '404',
      title: 'Pagina niet gevonden',
      description: 'De pagina die je zoekt bestaat niet of is verplaatst.',
      goToDashboard: 'Naar dashboard',
    },
  },
  pt: {
    error: {
      eyebrow: 'Erro',
      title: 'Algo correu mal',
      description: 'Ocorreu um erro inesperado. Tente novamente.',
      reference: 'ref.: {digest}',
      tryAgain: 'Tentar novamente',
    },
    notFound: {
      eyebrow: '404',
      title: 'Página não encontrada',
      description: 'A página que procura não existe ou foi movida.',
      goToDashboard: 'Ir para o painel',
    },
  },
  pl: {
    error: {
      eyebrow: 'Błąd',
      title: 'Coś poszło nie tak',
      description: 'Wystąpił nieoczekiwany błąd. Spróbuj ponownie.',
      reference: 'nr ref.: {digest}',
      tryAgain: 'Spróbuj ponownie',
    },
    notFound: {
      eyebrow: '404',
      title: 'Nie znaleziono strony',
      description: 'Szukana strona nie istnieje lub została przeniesiona.',
      goToDashboard: 'Przejdź do panelu',
    },
  },
  ru: {
    error: {
      eyebrow: 'Ошибка',
      title: 'Что-то пошло не так',
      description: 'Произошла непредвиденная ошибка. Попробуйте ещё раз.',
      reference: 'код: {digest}',
      tryAgain: 'Повторить',
    },
    notFound: {
      eyebrow: '404',
      title: 'Страница не найдена',
      description: 'Страница, которую вы ищете, не существует или была перемещена.',
      goToDashboard: 'Перейти в панель',
    },
  },
  tr: {
    error: {
      eyebrow: 'Hata',
      title: 'Bir şeyler ters gitti',
      description: 'Beklenmeyen bir hata oluştu. Lütfen tekrar deneyin.',
      reference: 'ref: {digest}',
      tryAgain: 'Tekrar dene',
    },
    notFound: {
      eyebrow: '404',
      title: 'Sayfa bulunamadı',
      description: 'Aradığınız sayfa mevcut değil veya taşınmış.',
      goToDashboard: 'Panele git',
    },
  },
};

/**
 * Resolve the boundary message bundle for a locale, falling back to the
 * default locale (English) for an unknown/missing value. Never throws.
 */
export function getBoundaryMessages(locale: string | undefined | null): BoundaryMessages {
  if (isLocale(locale)) {
    return MESSAGES[locale];
  }
  return MESSAGES[DEFAULT_LOCALE];
}

/**
 * Best-effort read of the active locale from `document.cookie` on the
 * client. Returns the default locale if the cookie is missing, malformed,
 * unparseable, or `document` is unavailable (SSR). Never throws — the
 * caller is an error boundary that must not itself crash.
 */
export function readLocaleFromDocumentCookie(): Locale {
  try {
    if (typeof document === 'undefined') {
      return DEFAULT_LOCALE;
    }
    const match = document.cookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${COOKIE_NAME}=`));
    if (!match) {
      return DEFAULT_LOCALE;
    }
    const raw = decodeURIComponent(match.slice(COOKIE_NAME.length + 1));
    return isLocale(raw) ? raw : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/**
 * Substitute a single `{name}` placeholder in a boundary string. Kept
 * deliberately tiny (no ICU engine) — boundary strings only ever
 * interpolate the error digest.
 */
export function formatBoundary(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole: string, key: string): string => {
    const value = values[key];
    return value === undefined ? whole : value;
  });
}
