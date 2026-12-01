/** 参数表使用 UTF-8 CSV，保留引号内的分隔符和多行提示词。 */

export const batchLabelColumn = '#row';

export function readBatchCsv(text: string, maxRecords = Infinity): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  const csv = text.replace(/^\uFEFF/, '');

  function finishCell() {
    row.push(cell);
    cell = '';
    closed = false;
  }
  function finishRow() {
    finishCell();
    if (!rows.length || row.some((value) => value.trim())) rows.push(row);
    row = [];
  }
  for (let index = 0; index < csv.length; index++) {
    const character = csv[index];
    if (quoted) {
      if (character === '"') {
        if (csv[index + 1] === '"') {
          cell += '"';
          index++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += character;
    } else if (character === ',' || character === '\n' || character === '\r') {
      if (character === ',') finishCell();
      else {
        finishRow();
        if (rows.length >= maxRecords) return rows;
        if (character === '\r' && csv[index + 1] === '\n') index++;
      }
    } else if (closed) {
      return null;
    } else if (character === '"') {
      if (cell) return null;
      quoted = true;
    } else {
      cell += character;
    }
  }
  if (quoted) return null;
  if (closed || cell || row.length) finishRow();
  return rows;
}

export function batchCsvTemplate(fieldIds: string[]) {
  return (
    '\uFEFF' +
    [batchLabelColumn, ...fieldIds].map((id) => '"' + id.replaceAll('"', '""') + '"').join(',') +
    '\r\n'
  );
}
