import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { readUpload } from '../apps/api/sheets.js';

async function workbook(zip: { compression?: 'STORE' | 'DEFLATE'; streamFiles?: boolean } = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Students');
  ws.addRow(['Full Name']);
  ws.getRow(3).values = ['Asha'];
  return Buffer.from(await wb.xlsx.writeBuffer({ zip }));
}

describe('uploaded workbooks', () => {
  it.each([
    { compression: 'STORE' },
    { compression: 'DEFLATE', streamFiles: true },
  ] as const)('reads ordinary ZIP layouts (%j)', async zip => {
    await expect(readUpload(await workbook(zip), false)).resolves.toEqual([
      { row: 3, cells: { 'full name': 'Asha' } },
    ]);
  });

  it('rejects a truncated ZIP directory', async () => {
    const buf = await workbook();
    await expect(readUpload(buf.subarray(0, buf.length - 1), false)).rejects.toMatchObject({
      status: 400,
      message: 'That file could not be read. Use the template from this page.',
    });
  });
});

it('imports cell values and original row numbers without filling blanks from merges', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Students');
  ws.addRow(['Full Name', 'Room']);
  ws.addRow(['First Student', '101']);
  ws.addRow(['Second Student']);
  ws.addRow([]);
  ws.addRow(['Third Student', '103']);
  ws.mergeCells('B2:B4');

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  await expect(readUpload(buf, false)).resolves.toEqual([
    { row: 2, cells: { 'full name': 'First Student', room: '101' } },
    { row: 3, cells: { 'full name': 'Second Student', room: '' } },
    { row: 5, cells: { 'full name': 'Third Student', room: '103' } },
  ]);
});
