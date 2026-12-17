/*
 * Spreadsheet in and out (register export, import templates, student/staff import).
 * Uses exceljs; the old `xlsx` package on npm has unfixed parsing advisories.
 */
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { HttpError } from './util.js';

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

type SheetSpec = { name: string; header?: string[]; rows: unknown[][]; widths?: number[] };

/**
 * Build an .xlsx file. Every cell is written as a plain value (text, number or date), never as a
 * formula, so a student name like "=HYPERLINK(...)" stays text when the office opens the file.
 */
export async function writeXlsx(sheets: SheetSpec[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    if (s.header) {
      ws.addRow(s.header);
      ws.getRow(1).font = { bold: true };
    }
    for (const r of s.rows) ws.addRow(r.map(safeCell));
    const widths = s.widths ?? (s.header ?? []).map(h => Math.max(10, h.length + 2));
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Plain values only: objects (formula, hyperlink) are flattened to text. */
function safeCell(v: unknown) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean' || v instanceof Date) return v;
  return String(v);
}

export type SheetRow = { row: number; cells: Record<string, string> };

/**
 * Read the first sheet of an uploaded .xlsx or .csv into rows keyed by lower-case header.
 * `row` is the row number the admin sees in Excel (blank rows are skipped but keep numbering).
 */
export async function readUpload(buf: Buffer, csv: boolean, maxRows = 5000): Promise<SheetRow[]> {
  const grid = csv ? parseCsv(buf.toString('utf8')) : await readXlsxGrid(buf, maxRows);
  const headerAt = grid.findIndex(g => g.cells.some(c => c.trim()));
  if (headerAt < 0) return [];
  const header = grid[headerAt].cells.map(h => h.trim().toLowerCase());
  const out: SheetRow[] = [];
  for (const g of grid.slice(headerAt + 1)) {
    if (!g.cells.some(c => c.trim())) continue;
    if (out.length >= maxRows) throw new HttpError(400, `Up to ${maxRows} rows per upload. Split the sheet into smaller files.`);
    const cells: Record<string, string> = {};
    header.forEach((h, i) => { if (h && !(h in cells)) cells[h] = (g.cells[i] ?? '').trim(); });
    out.push({ row: g.row, cells });
  }
  return out;
}

type Grid = { row: number; cells: string[] }[];

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const inflate = promisify(inflateRaw);

/** 5000 rows of the template unpack to about 2 MB; anything far bigger is not a student list. */
const MAX_UNPACKED = 12 * 1024 * 1024;

function unreadable() {
  return new HttpError(400, 'That file could not be read. Use the template from this page.');
}

/** Walk exactly the directory described by a plain, single-disk ZIP footer. */
function zipEntries(buf: Buffer) {
  const min = Math.max(0, buf.length - 65_557);
  let end = buf.length - 22;
  for (; end >= min; end--) {
    if (buf.readUInt32LE(end) === 0x06054b50 && end + 22 + buf.readUInt16LE(end + 20) === buf.length) break;
  }
  if (end < min) throw unreadable();
  const count = buf.readUInt16LE(end + 10);
  const start = buf.readUInt32LE(end + 16);
  if (count === 0xffff || buf.readUInt32LE(end + 4) !== 0 || buf.readUInt16LE(end + 8) !== count ||
      start + buf.readUInt32LE(end + 12) !== end) throw unreadable();

  const entries: { name: string; size: number; method: number; data: Buffer }[] = [];
  let at = start;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || buf.readUInt32LE(at) !== 0x02014b50) throw unreadable();
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const compressed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const next = at + 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (next > end || !nameLength || buf.readUInt16LE(at + 34) !== 0 ||
        size === 0xffffffff || (flags & 0x41) || (method !== 0 && method !== 8) ||
        local + 30 > start || buf.readUInt32LE(local) !== 0x04034b50 ||
        buf.readUInt16LE(local + 6) !== flags || buf.readUInt16LE(local + 8) !== method ||
        buf.readUInt16LE(local + 26) !== nameLength) throw unreadable();
    const name = buf.subarray(at + 46, at + 46 + nameLength);
    const data = local + 30 + nameLength + buf.readUInt16LE(local + 28);
    // Use the central sizes so ZIPs with a data descriptor also work.
    if (data + compressed > start || !name.equals(buf.subarray(local + 30, local + 30 + nameLength))) throw unreadable();
    entries.push({ name: name.toString('utf8'), size, method, data: buf.subarray(data, data + compressed) });
    at = next;
  }
  if (at !== end) throw unreadable();
  return entries;
}

async function boundedWorkbook(buf: Buffer, maxRows: number): Promise<Buffer> {
  const tooBig = () => new HttpError(400, `This file is too big to import. Up to ${maxRows} rows per upload; split it into smaller files.`);
  const zip = new JSZip();
  let remaining = MAX_UNPACKED;
  for (const { name, size, method, data } of zipEntries(buf)) {
    let output = data;
    if (method === 8) {
      try {
        // Node stops accumulating output at this cap. It requires a positive limit;
        // for an empty entry or exhausted budget, check the returned length below.
        output = await inflate(data, { maxOutputLength: Math.max(1, Math.min(size, remaining)) });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' && remaining <= size) throw tooBig();
        throw unreadable();
      }
    }
    if (output.length > remaining) throw tooBig();
    if (output.length !== size) throw unreadable();
    remaining -= output.length;
    zip.file(name, output, { createFolders: false });
  }
  // ExcelJS only sees a ZIP we generated from the checked bytes, with no deflate streams.
  const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
  if (archive.lastIndexOf(END_OF_DIRECTORY) !== archive.length - 22) throw unreadable();
  return archive;
}

async function readXlsxGrid(buf: Buffer, maxRows: number): Promise<Grid> {
  // An .xlsx file is a zip: check the signature so other files get a clear message.
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new HttpError(400, 'That file is not an .xlsx file. In Excel use File → Save As → Excel Workbook (.xlsx), or upload a .csv.');
  const bounded = await boundedWorkbook(buf, maxRows);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(bounded as unknown as ArrayBuffer, { ignoreNodes: ['mergeCells'] });
  } catch {
    throw unreadable();
  }
  const ws = wb.worksheets[0];
  if (!ws) return [];
  if (ws.rowCount > maxRows + 50) throw new HttpError(400, `Up to ${maxRows} rows per upload. Split the sheet into smaller files.`);
  const grid: Grid = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => { if (col <= 200) cells[col - 1] = cellText(cell.value); });
    grid.push({ row: rowNumber, cells: Array.from(cells, c => c ?? '') });
  });
  return grid;
}

/** A cell as text: dates as YYYY-MM-DD, formulas as their last result, rich text joined. */
function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    const d = new Date(v.getTime() + 12 * 3600_000);   // date cells are midnight in some zone: take the nearest day
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  if (typeof v === 'object') {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: unknown; error?: unknown };
    if ('richText' in o && Array.isArray(o.richText)) return o.richText.map(t => t.text).join('');
    if ('result' in o) return o.result === undefined || o.result === null ? '' : cellText(o.result as ExcelJS.CellValue);
    if ('text' in o) return String(o.text ?? '');
    return '';
  }
  return String(v);
}

/** Small RFC 4180 CSV reader: quoted fields, "" escapes, commas and newlines inside quotes, CRLF. */
export function parseCsv(text: string): Grid {
  const src = text.replace(/^﻿/, '');
  const grid: Grid = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowStart = 1;
  const endRow = () => { row.push(field); grid.push({ row: rowStart, cells: row }); row = []; field = ''; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else {
        if (ch === '\n') line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\r') { /* CRLF: handled by \n */ }
    else if (ch === '\n') { endRow(); line++; rowStart = line; }
    else field += ch;
  }
  if (field !== '' || row.length) endRow();
  return grid;
}
