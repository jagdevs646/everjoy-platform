import { describe, expect, it } from 'vitest';
import { claimCodeClipboardText } from '../apps/admin/claim-code-export';

describe('claim code clipboard export', () => {
  it('keeps headers, normal names, and credentials unchanged', () => {
    const rows = [
      ['ID card no.', 'Name', 'Claim code', 'Expiry'],
      ['00123', 'Ana "Nani" García', 'ABCD-2345', '2026-12-31T12:00:00.000Z'],
    ];
    expect(claimCodeClipboardText(rows)).toBe(
      'ID card no.\tName\tClaim code\tExpiry\n00123\tAna "Nani" García\tABCD-2345\t2026-12-31T12:00:00.000Z',
    );
  });

  it.each([
    ['=1', "'=1"],
    ['+1', "'+1"],
    ['-1', "'-1"],
    ['@SUM', "'@SUM"],
    ['＝1', "'＝1"],
    ['"Quoted"', `'"Quoted"`],
    [' \t\n=1', "'  =1"],
  ])('writes %j as text', (name, expected) => {
    expect(claimCodeClipboardText([[name]])).toBe(expected);
  });

  it('keeps embedded separators in one cell and preserves adjacent credentials', () => {
    expect(claimCodeClipboardText([
      ['00123', 'Ana\tB\r\nC\rD\nE\u2028F', 'ABCD-2345', '2026-12-31'],
      ['00124', 'Jo', 'BCDE-3456', '2026-12-31'],
    ])).toBe('00123\tAna B C D E F\tABCD-2345\t2026-12-31\n00124\tJo\tBCDE-3456\t2026-12-31');
  });
});
