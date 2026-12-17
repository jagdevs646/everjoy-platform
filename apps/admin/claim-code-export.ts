export function claimCodeClipboardText(rows: readonly (readonly string[])[]): string {
  return rows.map(row => row.map(value => {
    // Plain clipboard text has no portable way to escape embedded row or column breaks.
    const cell = value.replace(/[\t\r\n\v\f\u0085\u2028\u2029]+/g, ' ');
    // A leading quote can be read as a field delimiter. Detect full-width prefixes
    // and leading whitespace without normalizing the actual name or credential.
    return /^[\s\p{Cc}\p{Cf}]*[=+@"-]/u.test(cell.normalize('NFKC')) ? "'" + cell : cell;
  }).join('\t')).join('\n');
}
