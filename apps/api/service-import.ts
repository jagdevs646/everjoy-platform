import ExcelJS from 'exceljs';
import { z } from 'zod';
import { serviceSchema } from './rules.js';
import { readUpload } from './sheets.js';
import { HttpError } from './util.js';
import type { Workspace } from './workspace-context.js';

const columns = [
  'Workspace code', 'Name', 'Unit', 'Normal price', 'Hosteler price',
  'Offered at counter', 'Uses free kg', 'Order in list', 'Garment prices',
];
const maxRows = 500;
type ImportRow = { row: number; workspace: string; service: z.output<typeof serviceSchema> };
type RowError = { row: number; message: string };

export async function serviceTemplate(places: Workspace[]) {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Services', { views: [{ state:'frozen', ySplit:1 }] });
  sheet.addRow(columns).font = { bold:true };
  [24,30,13,16,16,23,16,16,40].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
  const instructions = wb.addWorksheet('Instructions');
  for (const line of [
    'Add one service per row. To offer a service at several workspaces, enter a row for each workspace.',
    'Choose a Workspace code, Unit (KG or PIECE), and Yes or No for the two switches.',
    'Enter the normal price in rupees. Hosteler price defaults to the normal price.',
    'Offered at counter defaults to Yes. Uses free kg defaults to No and only applies to campus KG services.',
    'Order in list defaults to 10. Lower numbers appear first.',
    'Optional garment prices apply to PIECE services. Enter Coat=350;Shirt=100 in one cell.',
    'The import adds services. Existing names in the same workspace are reported as errors.',
    'The Services sheet can also be saved as CSV. Use the same headers and workspace codes.',
  ]) instructions.addRow([line]);
  instructions.getColumn(1).width = 112;
  const list = wb.addWorksheet('Workspaces');
  list.addRow(['Code','Workspace']);
  for (const place of places) list.addRow([place.code,place.name]);
  list.getColumn(1).width = 25;
  list.getColumn(2).width = 42;
  if (places.length) wb.definedNames.add(`Workspaces!$A$2:$A$${places.length+1}`, 'ServiceWorkspaceCodes');
  const dropdowns = [
    ...(places.length ? [['A','ServiceWorkspaceCodes',false] as const] : []),
    ['C','"KG,PIECE"',false], ['F','"Yes,No"',true], ['G','"Yes,No"',true],
  ] as const;
  for (const [column, formula, allowBlank] of dropdowns) {
    for (let row=2; row<=maxRows+1; row++) {
      sheet.getCell(column+row).dataValidation = {
        type:'list', formulae:[formula], allowBlank, showErrorMessage:true, errorStyle:'stop',
        errorTitle:'Choose a list value', error:'Select one of the available options.',
      };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function yesNo(value: string, fallback: boolean, column: string) {
  if (!value) return fallback;
  if (/^yes$/i.test(value)) return true;
  if (/^no$/i.test(value)) return false;
  throw new Error(column + ' must be Yes or No.');
}

function garmentPrices(value: string) {
  if (!value) return [];
  return value.split(';').map(part => {
    const match = /^([^=]+)=\s*(\d+(?:\.\d{1,2})?)\s*$/.exec(part);
    if (!match) throw new Error('Enter garment prices as Coat=350;Shirt=100.');
    return { name:match[1], rate:match[2] };
  });
}

export async function readServiceImport(file: Buffer, csv: boolean) {
  const source = await readUpload(file, csv, maxRows);
  if (!source.length) throw new HttpError(400, 'Add at least one service row to the template.');
  const rows: ImportRow[] = [];
  const errors: RowError[] = [];
  for (const { row, cells } of source) {
    const cell = (column: string) => cells[column] ?? '';
    try {
      const workspace = cell('workspace code').toUpperCase();
      const rate = cell('normal price');
      if (!workspace) throw new Error('Choose a workspace code.');
      if (!rate) throw new Error('Enter the normal price.');
      const data = serviceSchema.safeParse({
        name: cell('name'), unit: cell('unit').toUpperCase(), rate,
        hosteler_rate: cell('hosteler price') || rate,
        active: yesNo(cell('offered at counter'), true, 'Offered at counter'),
        uses_allowance: yesNo(cell('uses free kg'), false, 'Uses free kg'),
        sort: cell('order in list') || '10',
        garment_rates: garmentPrices(cell('garment prices')),
      });
      if (!data.success) {
        const issue = data.error.issues[0];
        const labels: Record<string,string> = {
          name:'Name', unit:'Unit', rate:'Normal price', hosteler_rate:'Hosteler price',
          sort:'Order in list', garment_rates:'Garment prices',
        };
        const label = labels[String(issue.path[0])];
        throw new Error(label ? label + ' · ' + issue.message : issue.message);
      }
      if (data.data.uses_allowance && data.data.unit !== 'KG') throw new Error('Free kg only applies to services charged per kg.');
      rows.push({ row, workspace, service:data.data });
    } catch (error) {
      errors.push({ row, message:(error as Error).message });
    }
  }
  return { rows, errors };
}
