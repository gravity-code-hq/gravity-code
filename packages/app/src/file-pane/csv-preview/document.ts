export interface CsvPreviewDocument {
  header: string[];
  rows: string[][];
  columnCount: number;
  /** Rows dropped past `maxRows`; the table says so instead of rendering them. */
  truncatedRowCount: number;
}

/**
 * RFC 4180 parser: quoted fields may hold the delimiter, newlines, and `""`
 * escapes. A malformed quote is read leniently so a broken file still renders.
 */
export function parseDelimitedRows(source: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let index = source.charCodeAt(0) === 0xfeff ? 1 : 0;

  while (index < source.length) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field.length === 0) {
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === delimiter) {
      row.push(field);
      field = "";
      index += 1;
      continue;
    }
    if (char === "\r" || char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      index += char === "\r" && source[index + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += char;
    index += 1;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => !(cells.length === 1 && cells[0] === ""));
}

export function csvDelimiterForPath(path: string): string {
  return path.trim().toLowerCase().endsWith(".tsv") ? "\t" : ",";
}

export function parseCsvPreviewDocument(input: {
  source: string;
  delimiter: string;
  maxRows: number;
}): CsvPreviewDocument {
  const [header = [], ...body] = parseDelimitedRows(input.source, input.delimiter);
  const rows = body.slice(0, input.maxRows);
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), header.length);
  return {
    header,
    rows,
    columnCount,
    truncatedRowCount: body.length - rows.length,
  };
}

/** Column widths in character units, clamped so one long URL can't eat the table. */
export function estimateColumnWidths(input: {
  document: CsvPreviewDocument;
  minChars: number;
  maxChars: number;
  sampleRows: number;
}): number[] {
  const { document, minChars, maxChars } = input;
  const sample = document.rows.slice(0, input.sampleRows);
  const widths: number[] = [];
  for (let column = 0; column < document.columnCount; column += 1) {
    let longest = (document.header[column] ?? "").length;
    for (const row of sample) {
      const length = (row[column] ?? "").length;
      if (length > longest) longest = length;
    }
    widths.push(Math.min(maxChars, Math.max(minChars, longest)));
  }
  return widths;
}
