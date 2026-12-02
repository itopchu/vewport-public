/**
 * Renders one or many JSON-LD payloads as <script type="application/ld+json">
 * tags. Pass an object or an array.
 *
 * Use a stable `id` so React's reconciliation does not unmount/remount the
 * tag on client navigation — keeps the head clean during soft transitions.
 *
 * Render this in the page (server component); JSON-LD is best in <head>
 * but Google + Bing also accept it inside <body>, and the App Router
 * doesn't expose direct <head> writes from a page in a clean way.
 */

interface JsonLdProps {
  id?: string;
  data: Record<string, unknown> | Array<Record<string, unknown>>;
}

export function JsonLd({ id = 'jsonld', data }: JsonLdProps): JSX.Element {
  const payload = Array.isArray(data) ? data : [data];
  return (
    <>
      {payload.map((item, i) => (
        <script
          key={`${id}-${i}`}
          type="application/ld+json"
          // dangerouslySetInnerHTML is the only way to emit raw JSON
          // without React JSON-encoding it. Safe here — the source is
          // our own builders, not user input.
          dangerouslySetInnerHTML={{ __html: JSON.stringify(item) }}
        />
      ))}
    </>
  );
}
