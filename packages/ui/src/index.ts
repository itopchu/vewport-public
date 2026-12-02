/**
 * @vewport/ui — reserved shared component package.
 *
 * Currently empty: the web app's shared primitives live in
 * `apps/web/src/components/shared/*` (button, card, input, dialog, …),
 * not here. This package and its build wiring (path-map in
 * `tsconfig.base.json`, `transpilePackages` in `apps/web/next.config.js`,
 * the `workspace:*` dep in `apps/web/package.json`) are kept in place as
 * the seam for promoting app-level primitives into a cross-app library
 * if/when the player or marketing apps need to share them.
 *
 * Do NOT import from `@vewport/ui` in app code today — import from
 * `@/components/shared/*` instead. The exported `{}` keeps this a valid
 * (empty) ES module so the workspace dependency resolves.
 */
export {};
