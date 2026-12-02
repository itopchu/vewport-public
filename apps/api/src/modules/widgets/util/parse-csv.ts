/**
 * RFC 4180-ish CSV parser for the data-source proxy. Unlike the renderer's
 * naive split-on-commas (fine for hand-typed inline tables), this handles
 * quoted cells with embedded commas, escaped quotes (`""`), and CRLF/LF line
 * endings — because a Google Sheets "Publish to web" CSV or a real exported
 * CSV routinely contains all three.
 *
 * Returns a rectangular-ish grid of trimmed-of-trailing-newline rows. A fully
 * empty trailing row (from a terminating newline) is dropped. Leading UTF-8
 * BOM is stripped.
 */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let inQuotes = false;

  const endField = (): void => {
    row.push(field);
    field = '';
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n') {
      endRow();
    } else if (ch === '\r') {
      // swallow — the following \n (if any) ends the row; a lone \r also ends it
      if (text[i + 1] !== '\n') endRow();
    } else {
      field += ch;
    }
  }
  // Flush the final field/row unless the input ended exactly on a row break
  // (in which case `field` is empty and `row` is empty).
  if (field.length > 0 || row.length > 0) {
    endRow();
  }

  // Drop a trailing fully-empty row produced by a terminating newline.
  return rows.filter(
    (r) => !(r.length === 1 && r[0] === '') && r.length > 0,
  );
}
