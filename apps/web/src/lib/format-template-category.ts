import type { TemplateCategory } from '@vewport/shared-types';

/**
 * The catalog keys under `templates.category.*` mirror the
 * `TemplateCategory` enum values 1:1 (both are UPPERCASE strings).
 * Routing all category-to-key translation through this one helper keeps
 * the indirection in a single place if the catalog/enum ever diverge.
 */
export type TemplateCategoryKey =
  | 'RETAIL'
  | 'OFFICE'
  | 'HEALTHCARE'
  | 'HOSPITALITY'
  | 'EDUCATION'
  | 'EVENTS'
  | 'ANNOUNCEMENTS'
  | 'EMERGENCY';

export function templateCategoryKey(
  category: TemplateCategory,
): TemplateCategoryKey {
  return category as TemplateCategoryKey;
}
