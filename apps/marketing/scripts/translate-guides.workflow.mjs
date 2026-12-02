export const meta = {
  name: 'translate-docs-guides',
  description: 'Translate USER-GUIDE markdown into marketing /docs locales, preserving markdown structure',
  phases: [{ title: 'Translate', detail: 'one agent per (locale × guide): translate + write the .md' }],
};

// args = {
//   locales: string[],            // e.g. ['nl','de']
//   slugs: string[],              // e.g. ['readme','getting-started']
//   glossaries: Record<string,string>,  // per-locale product-term glossary
//   langNames: Record<string,string>,   // locale -> human language name
// }

// `args` may arrive as a parsed object or as a JSON string depending on the
// harness — normalise both.
const A = typeof args === 'string' ? JSON.parse(args) : args || {};
const LANG = A.langNames;
const GLOSSARY = A.glossaries;
const SLUGS = A.slugs;
const LOCALES = A.locales;

const fileFor = (slug) => (slug === 'readme' ? 'README.md' : `${slug}.md`);

const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: 'true if the file was written successfully' },
    headings: { type: 'number', description: 'count of #/##/### headings in the output' },
    tables: { type: 'number', description: 'count of GFM tables in the output' },
    listItems: { type: 'number', description: 'count of list-item lines in the output' },
    links: { type: 'number', description: 'count of [text](href) links in the output' },
    note: { type: 'string', description: 'any caveat, else empty' },
  },
  required: ['ok', 'headings', 'tables', 'listItems', 'links'],
};

function jobPrompt(locale, slug) {
  const file = fileFor(slug);
  const src = `apps/marketing/src/content/user-guide/en/${file}`;
  const dst = `apps/marketing/src/content/user-guide/${locale}/${file}`;
  return [
    `You are a professional ${LANG[locale]} (${locale}) technical translator for the Vewport digital-signage product.`,
    ``,
    `TASK: Read the English Markdown guide at \`${src}\`, translate it into natural ${LANG[locale]}, and WRITE the result to \`${dst}\` (create the directory if needed; overwrite if it exists).`,
    ``,
    `STRUCTURE — preserve the Markdown byte-for-byte EXCEPT the translated text:`,
    `- Keep every heading level exactly (the number of leading # characters).`,
    `- Keep GFM tables intact: same number of tables, same columns, KEEP the \`|---|\` separator row and the pipe layout. Translate only the cell text.`,
    `- Keep list markers (\`- \`, \`1. \`) and their exact indentation. Same number of list items.`,
    `- Keep blockquote \`> \` prefixes, fenced code blocks, and inline markers (**bold**, *italic*, \`code\`).`,
    `- Keep blank-line structure.`,
    ``,
    `TRANSLATE ONLY: heading text, paragraph prose, list-item prose, table CELL text, blockquote prose, and the anchor TEXT of links (the part inside [ ]).`,
    ``,
    `NEVER TRANSLATE / NEVER CHANGE:`,
    `- Link TARGETS — everything inside ( ): \`./slug.md\`, \`#anchors\`, \`https://…\` URLs, in-app paths. Slugs/filenames are identifiers.`,
    `- The contents of \`inline code\` spans and fenced code blocks.`,
    `- The product name "Vewport".`,
    `- CROSS-DOC LINK FRAGMENTS: a link like \`[x](./playlists.md#advance-conditions)\` must become \`[<translated x>](./playlists.md)\` — i.e. DROP the \`#fragment\` (translated headings change the anchor). Keep the \`./slug.md\` target unchanged. Links WITHOUT a fragment stay as-is.`,
    ``,
    `PRODUCT TERMINOLOGY — use these established ${LANG[locale]} translations from the live product UI, consistently (adapt singular/plural naturally):`,
    GLOSSARY[locale],
    `(For "Schedule/Schedules" prefer the help-topic term above. Role names Viewer/Editor/Admin/Owner: keep English unless the glossary gives a translation.)`,
    ``,
    `OUTPUT: After writing the file, return the structural counts of YOUR translated output (headings, tables, list items, links) so they can be checked against the English source. Set ok=true only if you wrote the file.`,
  ].join('\n');
}

phase('Translate');

const jobs = [];
for (const locale of LOCALES) {
  for (const slug of SLUGS) {
    jobs.push({ locale, slug });
  }
}

const results = await parallel(
  jobs.map((job) => () =>
    agent(jobPrompt(job.locale, job.slug), {
      label: `${job.locale}/${fileFor(job.slug)}`,
      phase: 'Translate',
      schema: RESULT_SCHEMA,
    }).then((r) => ({ ...job, ...(r || {}), ok: Boolean(r && r.ok) })),
  ),
);

const done = results.filter((r) => r && r.ok);
const failed = results.filter((r) => !r || !r.ok);
log(`Translated ${done.length}/${jobs.length} files; ${failed.length} failed.`);

return {
  total: jobs.length,
  done: done.length,
  failed: failed.map((f) => `${f.locale}/${fileFor(f.slug)}`),
  counts: results.map((r) => ({
    file: `${r.locale}/${fileFor(r.slug)}`,
    headings: r.headings,
    tables: r.tables,
    listItems: r.listItems,
    links: r.links,
  })),
};
