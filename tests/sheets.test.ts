import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
import { readUpload } from '../apps/api/sheets.js';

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
