/**
 * Resolve an OAuth strategy's callback URL from its optional env override.
 *
 * The prod compose file passes every `*_CALLBACK_URL` as `${VAR:-}`, so an
 * unset variable reaches the container as an EMPTY STRING — and `'' ?? x`
 * keeps the empty string (`??` only replaces null/undefined). Passing an
 * empty callbackURL to a passport strategy silently drops `redirect_uri`
 * from the authorization request, which the provider rejects
 * ("Missing required parameter: redirect_uri" — bit the Google strategy on
 * 2026-08-03). Treat empty as unset, exactly like MailService treats
 * MAIL_HOST.
 */
export function resolveCallbackUrl(
  configured: string | undefined,
  apiUrl: string,
  path: string,
): string {
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  return apiUrl.replace(/\/$/, '') + path;
}
