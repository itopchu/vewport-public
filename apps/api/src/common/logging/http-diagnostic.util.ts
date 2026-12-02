import type { Request } from 'express';

/** A bounded route template, never request URL/query/actual path parameters. */
export function httpDiagnosticLabel(request: Request): string {
  const method = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(request.method)
    ? request.method
    : 'HTTP';
  const route: unknown = request.route;
  const path =
    typeof route === 'object' && route !== null && 'path' in route ? route.path : undefined;
  // Express supplies this template from the registered route. Reject odd or
  // unbounded custom-router values; never fall back to the actual URL.
  const template =
    typeof path === 'string' && /^\/[A-Za-z0-9_/:.*?()-]{0,200}$/.test(path) ? path : '[unmatched]';
  return method + ' ' + template;
}
