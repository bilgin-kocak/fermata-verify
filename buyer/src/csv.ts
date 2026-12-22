/** Minimal RFC 4180 CSV writing: quote a field when it holds a comma, quote or line break. */

export type Cell = string | number | boolean | bigint | null | undefined;

export function csvField(value: Cell): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<Readonly<Record<string, Cell>>>): string {
  const lines = [header.map(csvField).join(",")];
  for (const row of rows) lines.push(header.map((column) => csvField(row[column])).join(","));
  return lines.join("\r\n") + "\r\n";
}
