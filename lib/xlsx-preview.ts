import JSZip from "jszip";

// A read-only HTML preview of an .xlsx workbook. The file is a zip of XML
// parts; this reads the cached values (never evaluates formulas), the sheet
// names, column widths, merged cells and number formats (dates, percents,
// decimals). Fonts, fills and borders are not drawn. Everything is text in the
// output HTML, escaped, with no script, so the route can serve it sandboxed.

export const XLSX_MAX_ROWS = 5000;
export const XLSX_MAX_COLUMNS = 200;
// One sheet's XML, inflated: a small file can hide a huge one.
const MAX_PART_BYTES = 64 * 1024 * 1024;
const DEFAULT_COLUMN_PX = 72;
const GUTTER_PX = 44;

export interface XlsxCell {
  text: string;
  /** Right-aligned: a number, date or time. */
  numeric: boolean;
}

export interface XlsxMerge {
  rowSpan: number;
  colSpan: number;
}

export interface XlsxSheet {
  name: string;
  /** Rows 1..rows.length; a missing cell is undefined. */
  rows: (XlsxCell | undefined)[][];
  columnCount: number;
  /** Column widths in px by 0-based column; missing means the default. */
  columnWidths: Map<number, number>;
  hiddenColumns: Set<number>;
  hiddenRows: Set<number>;
  /** Keyed "row:col", 0-based, at the merge's top-left cell. */
  merges: Map<string, XlsxMerge>;
  /** Cells covered by a merge other than its top-left one, "row:col". */
  covered: Set<string>;
  truncatedRows: boolean;
  truncatedColumns: boolean;
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
}

// ---------------------------------------------------------------- XML bits

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);|_x([0-9a-fA-F]{4})_/g, (match, entity: string | undefined, escaped: string | undefined) => {
    if (escaped !== undefined) {
      const code = parseInt(escaped, 16);
      return code === 0x0d || code === 0x0a ? "\n" : code < 0x20 ? "" : String.fromCharCode(code);
    }
    switch (entity) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos": return "'";
    }
    const code = entity![1] === "x" ? parseInt(entity!.slice(2), 16) : parseInt(entity!.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

function attr(source: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)')`).exec(source);
  const value = match?.[1] ?? match?.[2];
  return value === undefined ? undefined : decodeEntities(value);
}

/** Text of every <t> in a fragment, phonetic runs (<rPh>) left out. */
function textRuns(fragment: string): string {
  const withoutPhonetic = fragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  for (const match of withoutPhonetic.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) {
    out += decodeEntities(match[1] ?? "");
  }
  return out;
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const char of letters.toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

export function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

/** "B3" → { row: 2, col: 1 } (0-based). */
function parseRef(ref: string): { row: number; col: number } | null {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(ref.trim());
  if (!match) return null;
  return { row: Number(match[2]) - 1, col: columnIndex(match[1]) };
}

// ------------------------------------------------------------- Number formats

const BUILTIN_FORMATS: Record<number, string> = {
  1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%",
  14: "yyyy-mm-dd", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy",
  18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "yyyy-mm-dd h:mm",
  37: "#,##0_);(#,##0)", 38: "#,##0_);[Red](#,##0)", 39: "#,##0.00_);(#,##0.00)", 40: "#,##0.00_);[Red](#,##0.00)",
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0",
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** Literal text and brackets out of a format section, for classification. */
function formatSkeleton(format: string): string {
  return format
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, (m) => (/^\[(?:h+|m+|s+)\]$/i.test(m) ? m : ""))
    .replace(/_./g, "")
    .replace(/\*./g, "");
}

function isDateFormat(format: string): boolean {
  const skeleton = formatSkeleton(format.split(";")[0] ?? "");
  if (/general/i.test(skeleton)) return false;
  if (/[0#?]/.test(skeleton)) return false;
  return /[ymdhs]/i.test(skeleton);
}

export function excelSerialToParts(serial: number, date1904: boolean): { y: number; mo: number; d: number; h: number; mi: number; s: number; weekday: number } | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) return null;
  // Day 60 is Excel's imaginary 1900-02-29; the 1900 system starts at 1899-12-30.
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const totalSeconds = Math.round(serial * 86400);
  const date = new Date(epoch + totalSeconds * 1000);
  return {
    y: date.getUTCFullYear(), mo: date.getUTCMonth() + 1, d: date.getUTCDate(),
    h: date.getUTCHours(), mi: date.getUTCMinutes(), s: date.getUTCSeconds(),
    weekday: date.getUTCDay(),
  };
}

function formatDate(serial: number, format: string, date1904: boolean): string | null {
  const parts = excelSerialToParts(serial, date1904);
  if (!parts) return null;
  const section = (format.split(";")[0] ?? "").replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, "");
  const hasAmPm = /AM\/PM|A\/P/i.test(section);
  const tokens: { kind: "tok" | "lit"; text: string }[] = [];
  const pattern = /"([^"]*)"|\\(.)|_.|\*.|\[(h+|m+|s+)\]|AM\/PM|A\/P|y{1,4}|m{1,5}|d{1,4}|h{1,2}|s{1,2}|\./gi;
  let last = 0;
  for (const match of section.matchAll(pattern)) {
    if (match.index > last) tokens.push({ kind: "lit", text: section.slice(last, match.index) });
    last = match.index + match[0].length;
    if (match[1] !== undefined) tokens.push({ kind: "lit", text: match[1] });
    else if (match[2] !== undefined) tokens.push({ kind: "lit", text: match[2] });
    else if (match[0][0] === "_" || match[0][0] === "*") continue;
    else tokens.push({ kind: "tok", text: match[0] });
  }
  if (last < section.length) tokens.push({ kind: "lit", text: section.slice(last) });

  const toks = tokens.filter((t) => t.kind === "tok");
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind === "lit") { out += token.text; continue; }
    const lower = token.text.toLowerCase();
    if (lower === "am/pm" || lower === "a/p") { out += parts.h >= 12 ? (lower === "a/p" ? "P" : "PM") : (lower === "a/p" ? "A" : "AM"); continue; }
    if (lower === ".") { out += "."; continue; }
    const elapsed = /^\[(h+|m+|s+)\]$/.exec(lower);
    if (elapsed) {
      const kind = elapsed[1][0];
      const total = Math.round(serial * 86400);
      const value = kind === "h" ? Math.floor(total / 3600) : kind === "m" ? Math.floor(total / 60) : total;
      out += pad(value, elapsed[1].length);
      continue;
    }
    switch (lower[0]) {
      case "y": out += lower.length <= 2 ? pad(parts.y % 100) : pad(parts.y, 4); break;
      case "d":
        out += lower.length === 1 ? String(parts.d) : lower.length === 2 ? pad(parts.d)
          : lower.length === 3 ? DAYS[parts.weekday].slice(0, 3) : DAYS[parts.weekday];
        break;
      case "h": {
        const hour = hasAmPm ? (parts.h % 12 === 0 ? 12 : parts.h % 12) : parts.h;
        out += lower.length === 1 ? String(hour) : pad(hour);
        break;
      }
      case "s": out += lower.length === 1 ? String(parts.s) : pad(parts.s); break;
      case "m": {
        // m is minutes right after an hour or right before a second.
        const position = toks.indexOf(token);
        const before = toks[position - 1]?.text.toLowerCase();
        const after = toks[position + 1]?.text.toLowerCase();
        const minute = (before !== undefined && /^h/.test(before)) || (after !== undefined && /^s/.test(after));
        if (minute) out += lower.length === 1 ? String(parts.mi) : pad(parts.mi);
        else if (lower.length === 1) out += String(parts.mo);
        else if (lower.length === 2) out += pad(parts.mo);
        else if (lower.length === 3) out += MONTHS[parts.mo - 1].slice(0, 3);
        else if (lower.length === 4) out += MONTHS[parts.mo - 1];
        else out += MONTHS[parts.mo - 1][0];
        break;
      }
    }
  }
  return out;
}

function generalNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  return String(parseFloat(value.toPrecision(15)));
}

function withThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function literalText(fragment: string): string {
  return fragment
    .replace(/"([^"]*)"/g, "$1")
    .replace(/\\(.)/g, "$1")
    .replace(/\[\$([^\]\-]*)(?:-[^\]]*)?\]/g, "$1")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/_./g, " ")
    .replace(/\*./g, "");
}

function formatNumber(value: number, format: string | undefined, date1904: boolean): string {
  if (format === undefined || /^general$/i.test(format) || format === "@") return generalNumber(value);
  if (isDateFormat(format)) return formatDate(value, format, date1904) ?? generalNumber(value);

  const sections = format.split(";");
  let section = sections[0];
  let negativeHandled = false;
  if (value < 0 && sections.length > 1) {
    section = sections[1];
    negativeHandled = true;
  } else if (value === 0 && sections.length > 2) {
    section = sections[2];
  }
  const skeleton = formatSkeleton(section);
  const core = /[#0?][#0?,]*(?:\.[#0?]+)?|\.[#0?]+/.exec(skeleton);
  if (!core || /e[+-]/i.test(skeleton)) return generalNumber(value);

  // Prefix and suffix are the literals around the digit placeholders; find
  // them in the unstripped section so quoted text such as "元" survives.
  const rawCore = /[#0?][#0?,]*(?:\.[#0?]+)?|\.[#0?]+/.exec(section.replace(/"[^"]*"|\[[^\]]*\]/g, (m) => "\u0000".repeat(m.length)));
  const at = rawCore?.index ?? 0;
  const length = rawCore?.[0].length ?? 0;
  const prefix = literalText(section.slice(0, at));
  const suffix = literalText(section.slice(at + length));

  const placeholders = core[0];
  const decimalAt = placeholders.indexOf(".");
  const decimals = decimalAt < 0 ? 0 : placeholders.length - decimalAt - 1;
  const percent = /%/.test(skeleton);
  let scaled = percent ? value * 100 : value;
  // Trailing commas after the integer placeholders scale by 1000 each.
  const trailing = /[#0?](,+)(?![#0?])/.exec(decimalAt < 0 ? placeholders : placeholders.slice(0, decimalAt));
  if (trailing) scaled /= 1000 ** trailing[1].length;
  const negative = scaled < 0 && !negativeHandled;
  const fixed = Math.abs(scaled).toFixed(Math.min(decimals, 20));
  const [integerPart, fractionPart] = fixed.split(".");
  const thousands = /[#0?],[#0?]/.test(placeholders);
  let integer = thousands ? withThousands(integerPart) : integerPart;
  const minDigits = (placeholders.slice(0, decimalAt < 0 ? undefined : decimalAt).match(/0/g) ?? []).length;
  if (integer === "0" && minDigits === 0 && decimals > 0) integer = "";
  let fraction = fractionPart ?? "";
  // Optional decimals (# after the point) drop trailing zeros.
  const optional = decimalAt < 0 ? 0 : (placeholders.slice(decimalAt + 1).match(/[#?]/g) ?? []).length;
  for (let i = 0; i < optional && fraction.endsWith("0"); i++) fraction = fraction.slice(0, -1);
  return `${negative ? "-" : ""}${prefix}${integer}${fraction ? `.${fraction}` : ""}${suffix}`;
}

// -------------------------------------------------------------------- Parsing

async function readPart(zip: JSZip, name: string): Promise<string | null> {
  const entry = zip.file(name);
  if (!entry) return null;
  // jszip keeps the inflated size from the central directory.
  const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
  if (typeof size === "number" && size > MAX_PART_BYTES) return null;
  return entry.async("string");
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  for (const match of xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) strings.push(textRuns(match[1] ?? ""));
  return strings;
}

function parseStyles(xml: string | null): { cellFormats: (string | undefined)[] } {
  const custom = new Map<number, string>();
  const cellFormats: (string | undefined)[] = [];
  if (xml) {
    for (const match of xml.matchAll(/<numFmt\b([^>]*?)\/?>/g)) {
      const id = Number(attr(match[1], "numFmtId"));
      const code = attr(match[1], "formatCode");
      if (Number.isFinite(id) && code !== undefined) custom.set(id, code);
    }
    const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
    for (const match of cellXfs.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)) {
      const id = Number(attr(match[1], "numFmtId") ?? 0);
      cellFormats.push(custom.get(id) ?? BUILTIN_FORMATS[id]);
    }
  }
  return { cellFormats };
}

function resolveTarget(target: string): string {
  // Relationship targets are relative to xl/, or absolute from the zip root.
  const clean = target.replace(/^\/+/, "");
  if (target.startsWith("/")) return clean;
  const parts = ("xl/" + clean).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "..") out.pop();
    else if (part !== ".") out.push(part);
  }
  return out.join("/");
}

function parseSheet(xml: string, name: string, shared: string[], formats: (string | undefined)[], date1904: boolean): XlsxSheet {
  const rows: (XlsxCell | undefined)[][] = [];
  const hiddenRows = new Set<number>();
  const hiddenColumns = new Set<number>();
  const columnWidths = new Map<number, number>();
  let columnCount = 0;
  let truncatedRows = false;
  let truncatedColumns = false;

  const colsXml = /<cols\b[^>]*>([\s\S]*?)<\/cols>/.exec(xml)?.[1] ?? "";
  for (const match of colsXml.matchAll(/<col\b([^>]*?)\/?>/g)) {
    const min = Number(attr(match[1], "min"));
    const max = Math.min(Number(attr(match[1], "max")), XLSX_MAX_COLUMNS);
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
    const width = Number(attr(match[1], "width"));
    const hidden = attr(match[1], "hidden") === "1";
    for (let col = min - 1; col < max; col++) {
      if (hidden) hiddenColumns.add(col);
      else if (Number.isFinite(width) && width > 0) columnWidths.set(col, Math.round(width * 7 + 5));
    }
  }

  const dataXml = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1] ?? "";
  let rowCursor = -1;
  for (const rowMatch of dataXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const explicit = Number(attr(rowMatch[1], "r"));
    const rowIndex = Number.isFinite(explicit) && explicit > 0 ? explicit - 1 : rowCursor + 1;
    rowCursor = rowIndex;
    const body = rowMatch[2] ?? "";
    // Past the cap only a row with a value counts as cut off; styled blank rows do not.
    if (rowIndex >= XLSX_MAX_ROWS) {
      if (/<v\b|<is\b/.test(body)) truncatedRows = true;
      continue;
    }
    if (attr(rowMatch[1], "hidden") === "1") hiddenRows.add(rowIndex);
    const cells: (XlsxCell | undefined)[] = [];
    let colCursor = -1;
    for (const cellMatch of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cellMatch[1], "r");
      const position = ref ? parseRef(ref) : null;
      const col = position ? position.col : colCursor + 1;
      colCursor = col;
      const inner = cellMatch[2] ?? "";
      if (col >= XLSX_MAX_COLUMNS) {
        if (/<v\b|<is\b/.test(inner)) truncatedColumns = true;
        continue;
      }
      const type = attr(cellMatch[1], "t") ?? "n";
      const style = Number(attr(cellMatch[1], "s") ?? 0);
      const rawValue = /<v\b[^>]*?>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let cell: XlsxCell | undefined;
      if (type === "inlineStr") {
        cell = { text: textRuns(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? ""), numeric: false };
      } else if (rawValue === undefined) {
        cell = undefined;
      } else if (type === "s") {
        cell = { text: shared[Number(rawValue)] ?? "", numeric: false };
      } else if (type === "str" || type === "e") {
        cell = { text: decodeEntities(rawValue), numeric: false };
      } else if (type === "b") {
        cell = { text: rawValue.trim() === "1" ? "TRUE" : "FALSE", numeric: false };
      } else if (type === "d") {
        cell = { text: decodeEntities(rawValue).replace("T", " ").replace(/\.0+$/, ""), numeric: true };
      } else {
        const number = Number(rawValue);
        cell = Number.isFinite(number)
          ? { text: formatNumber(number, formats[style], date1904), numeric: true }
          : { text: decodeEntities(rawValue), numeric: false };
      }
      if (cell && cell.text !== "") {
        cells[col] = cell;
        columnCount = Math.max(columnCount, col + 1);
      }
    }
    rows[rowIndex] = cells;
  }

  const merges = new Map<string, XlsxMerge>();
  const covered = new Set<string>();
  for (const match of xml.matchAll(/<mergeCell\b([^>]*?)\/?>/g)) {
    const [from, to] = (attr(match[1], "ref") ?? "").split(":");
    const start = from ? parseRef(from) : null;
    const end = to ? parseRef(to) : null;
    if (!start || !end) continue;
    const rowSpan = end.row - start.row + 1;
    const colSpan = end.col - start.col + 1;
    if (rowSpan < 1 || colSpan < 1 || (rowSpan === 1 && colSpan === 1)) continue;
    if (start.row >= XLSX_MAX_ROWS || start.col >= XLSX_MAX_COLUMNS) continue;
    merges.set(`${start.row}:${start.col}`, { rowSpan, colSpan });
    for (let r = start.row; r <= end.row && r < XLSX_MAX_ROWS; r++) {
      for (let c = start.col; c <= end.col && c < XLSX_MAX_COLUMNS; c++) {
        if (r !== start.row || c !== start.col) covered.add(`${r}:${c}`);
      }
    }
    columnCount = Math.max(columnCount, Math.min(start.col + colSpan, XLSX_MAX_COLUMNS));
  }

  // Trailing rows that hold no value (styled blanks) are not part of the view.
  while (rows.length > 0 && !(rows[rows.length - 1]?.some(Boolean))) rows.pop();
  // Holes in the row list stay holes; the renderer treats them as empty rows.
  return { name, rows, columnCount, columnWidths, hiddenColumns, hiddenRows, merges, covered, truncatedRows, truncatedColumns };
}

export async function parseXlsx(data: Buffer | Uint8Array): Promise<XlsxWorkbook> {
  const zip = await JSZip.loadAsync(data);
  const workbookXml = await readPart(zip, "xl/workbook.xml");
  if (!workbookXml) throw new Error("Not an xlsx workbook (xl/workbook.xml missing)");
  const relsXml = (await readPart(zip, "xl/_rels/workbook.xml.rels")) ?? "";
  const targets = new Map<string, string>();
  for (const match of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const id = attr(match[1], "Id");
    const target = attr(match[1], "Target");
    if (id && target) targets.set(id, resolveTarget(target));
  }

  const shared = parseSharedStrings(await readPart(zip, "xl/sharedStrings.xml"));
  const { cellFormats } = parseStyles(await readPart(zip, "xl/styles.xml"));
  const date1904 = /<workbookPr\b[^>]*\bdate1904=["'](?:1|true)["']/.test(workbookXml);

  const sheets: XlsxSheet[] = [];
  const sheetsXml = /<sheets\b[^>]*>([\s\S]*?)<\/sheets>/.exec(workbookXml)?.[1] ?? "";
  let position = 0;
  for (const match of sheetsXml.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    position++;
    const state = attr(match[1], "state");
    if (state === "hidden" || state === "veryHidden") continue;
    const name = attr(match[1], "name") ?? `Sheet${position}`;
    const target = targets.get(attr(match[1], "r:id") ?? "") ?? `xl/worksheets/sheet${position}.xml`;
    const xml = await readPart(zip, target);
    sheets.push(xml === null
      ? { name, rows: [], columnCount: 0, columnWidths: new Map(), hiddenColumns: new Set(), hiddenRows: new Set(), merges: new Map(), covered: new Set(), truncatedRows: false, truncatedColumns: false }
      : parseSheet(xml, name, shared, cellFormats, date1904));
  }
  return { sheets };
}

// ------------------------------------------------------------------ Rendering

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderSheetTable(sheet: XlsxSheet): string {
  const columns: number[] = [];
  for (let col = 0; col < sheet.columnCount; col++) if (!sheet.hiddenColumns.has(col)) columns.push(col);
  const rowCount = sheet.rows.length;
  if (rowCount === 0 || columns.length === 0) return `<p class="empty">Empty sheet</p>`;

  // table-layout: fixed only honours the column widths once the table has a width.
  const widths = columns.map((col) => sheet.columnWidths.get(col) ?? DEFAULT_COLUMN_PX);
  const total = GUTTER_PX + widths.reduce((sum, width) => sum + width, 0);
  let html = `<table style="width:${total}px"><colgroup><col class="gutter">`;
  for (const width of widths) html += `<col style="width:${width}px">`;
  html += `</colgroup><thead><tr><th class="corner"></th>`;
  for (const col of columns) html += `<th class="col">${columnLetters(col)}</th>`;
  html += `</tr></thead><tbody>`;
  for (let row = 0; row < rowCount; row++) {
    if (sheet.hiddenRows.has(row)) continue;
    html += `<tr><th class="row">${row + 1}</th>`;
    const cells = sheet.rows[row] ?? [];
    for (const col of columns) {
      const key = `${row}:${col}`;
      if (sheet.covered.has(key)) continue;
      const merge = sheet.merges.get(key);
      const cell = cells[col];
      const span = merge ? ` rowspan="${merge.rowSpan}" colspan="${merge.colSpan}"` : "";
      html += cell
        ? `<td${span}${cell.numeric ? ` class="num"` : ""}>${escapeHtml(cell.text)}</td>`
        : `<td${span}></td>`;
    }
    html += `</tr>`;
  }
  html += `</tbody></table>`;
  const notes: string[] = [];
  if (sheet.truncatedRows) notes.push(`Only the first ${XLSX_MAX_ROWS} rows are shown.`);
  if (sheet.truncatedColumns) notes.push(`Only the first ${XLSX_MAX_COLUMNS} columns are shown.`);
  if (notes.length) html += `<p class="note">${escapeHtml(notes.join(" "))}</p>`;
  return html;
}

export function renderXlsxPreviewHtml(workbook: XlsxWorkbook, fileName: string): string {
  const { sheets } = workbook;
  const tabRules = sheets
    .map((_, i) => `#s${i}:checked ~ .tabs label[for="s${i}"]{background:#fff;color:#111827;border-bottom-color:#fff;font-weight:600}#s${i}:checked ~ .panels #p${i}{display:block}`)
    .join("\n");
  const radios = sheets.map((_, i) => `<input type="radio" name="sheet" id="s${i}" class="pick"${i === 0 ? " checked" : ""}>`).join("");
  const tabs = sheets.map((sheet, i) => `<label for="s${i}" title="${escapeHtml(sheet.name)}">${escapeHtml(sheet.name)}</label>`).join("");
  const panels = sheets.map((sheet, i) => `<section id="p${i}" class="panel">${renderSheetTable(sheet)}</section>`).join("");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(fileName)}</title>
<style>
  :root { color-scheme: light; }
  html, body { margin: 0; height: 100%; background: #fff; color: #171717; }
  body { display: flex; flex-direction: column; font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  .pick { position: absolute; opacity: 0; pointer-events: none; }
  .tabs { order: 2; display: flex; gap: 2px; overflow-x: auto; flex-shrink: 0; padding: 4px 8px 0; background: #eef1f5; border-top: 1px solid #d1d5db; }
  .tabs label { max-width: 220px; padding: 4px 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; color: #4b5563; border-bottom: 2px solid transparent; border-radius: 4px 4px 0 0; }
  .tabs label:hover { background: #e2e8f0; }
  .panels { order: 1; flex: 1; min-height: 0; position: relative; }
  .panel { display: none; position: absolute; inset: 0; overflow: auto; }
  table { border-collapse: separate; border-spacing: 0; table-layout: fixed; }
  col.gutter { width: 44px; }
  th, td { box-sizing: border-box; height: 22px; padding: 1px 6px; border-right: 1px solid #e5e7eb; border-bottom: 1px solid #e5e7eb; overflow: hidden; text-overflow: ellipsis; white-space: pre; vertical-align: middle; }
  td { max-width: 0; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  th { background: #f3f4f6; color: #6b7280; font-weight: 400; text-align: center; position: sticky; z-index: 1; }
  thead th { top: 0; border-top: 1px solid #e5e7eb; }
  th.row { left: 0; }
  th.corner { left: 0; z-index: 2; }
  .empty, .note { margin: 12px; color: #6b7280; }
${tabRules}
</style>
</head>
<body>
${radios}
<div class="tabs">${tabs}</div>
<div class="panels">${panels || `<p class="empty">No visible sheets</p>`}</div>
</body>
</html>`;
}
