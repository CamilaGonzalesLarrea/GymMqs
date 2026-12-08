import ExcelJS from 'exceljs';

const HEADER_ROW = 6;
const BOLIVIA_TIME_ZONE = 'America/La_Paz';
const DATE_FORMAT = 'dd/mm/yyyy hh:mm';

function literalText(value) {
  return value === null || value === undefined ? '' : String(value);
}

function datePartsToExcelDate(parts) {
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const { year, month, day, hour = '0', minute = '0', second = '0' } = values;
  if (!year || !month || !day) return null;
  const date = new Date(Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  ));
  if (
    date.getUTCFullYear() !== Number(year)
    || date.getUTCMonth() !== Number(month) - 1
    || date.getUTCDate() !== Number(day)
    || date.getUTCHours() !== Number(hour)
    || date.getUTCMinutes() !== Number(minute)
    || date.getUTCSeconds() !== Number(second)
  ) return null;
  return date;
}

export function toExcelDate(value, source = 'local') {
  if (!value) return null;
  const text = String(value).trim();
  if (source === 'utc') {
    const utcDate = new Date(`${text.replace(' ', 'T')}Z`);
    if (Number.isNaN(utcDate.getTime())) return null;
    return datePartsToExcelDate(new Intl.DateTimeFormat('en-CA', {
      timeZone: BOLIVIA_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(utcDate));
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!match) return null;
  return datePartsToExcelDate([
    { type: 'year', value: match[1] },
    { type: 'month', value: match[2] },
    { type: 'day', value: match[3] },
    { type: 'hour', value: match[4] || '0' },
    { type: 'minute', value: match[5] || '0' },
    { type: 'second', value: match[6] || '0' },
  ]);
}

function generatedDateInBolivia(value) {
  return datePartsToExcelDate(new Intl.DateTimeFormat('en-CA', {
    timeZone: BOLIVIA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value));
}

function getColumnType(column, row) {
  return typeof column.type === 'function' ? column.type(row) : column.type;
}

function getCellValue(column, row) {
  const type = getColumnType(column, row);
  let value = column.excelValue ? column.excelValue(row) : column.value(row);
  if (type === 'date-local') value = toExcelDate(value);
  if (type === 'date-utc') value = toExcelDate(value, 'utc');
  if (typeof value === 'string') value = literalText(value);
  return { type, value };
}

function formatForType(type) {
  if (type === 'money') return '"Bs" #,##0.00';
  if (type === 'percentage') return '0.0%';
  if (type === 'date-local' || type === 'date-utc') return DATE_FORMAT;
  if (type === 'number') return '#,##0.##';
  return undefined;
}

function statusStyle(value) {
  const status = String(value || '').toLocaleLowerCase('es');
  if (['ganada', 'convertido', 'realizada'].includes(status)) {
    return { fill: 'FFE7F3E8', font: 'FF28643A' };
  }
  if (['perdida', 'descartado', 'cancelada'].includes(status)) {
    return { fill: 'FFFBE8E8', font: 'FF8C3030' };
  }
  if (['pendiente', 'vencida', 'en seguimiento'].includes(status)) {
    return { fill: 'FFFFF3D6', font: 'FF805A13' };
  }
  return null;
}

function metadataRow(worksheet, rowNumber, label, value, columnCount) {
  worksheet.getCell(rowNumber, 1).value = label;
  worksheet.getCell(rowNumber, 1).font = { bold: true, color: { argb: 'FF555555' } };
  if (columnCount > 2) worksheet.mergeCells(rowNumber, 2, rowNumber, columnCount);
  worksheet.getCell(rowNumber, 2).value = value;
  worksheet.getCell(rowNumber, 2).alignment = { vertical: 'middle', wrapText: true };
}

export async function buildCrmReportWorkbook({
  title,
  columns,
  rows,
  period,
  filters,
  generatedAt = new Date(),
}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'GIMNASIO MQS';
  workbook.subject = title;
  workbook.created = generatedAt;
  const worksheet = workbook.addWorksheet('Reporte', {
    views: [{ state: 'frozen', ySplit: HEADER_ROW, topLeftCell: `A${HEADER_ROW + 1}` }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1 },
  });
  const columnCount = Math.max(columns.length, 1);
  if (columnCount > 1) {
    worksheet.mergeCells(1, 1, 1, columnCount);
    worksheet.mergeCells(2, 1, 2, columnCount);
  }
  worksheet.getCell(1, 1).value = 'GIMNASIO MQS';
  worksheet.getCell(1, 1).font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  worksheet.getCell(1, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF9E001B' } };
  worksheet.getRow(1).height = 30;
  worksheet.getCell(2, 1).value = literalText(title);
  worksheet.getCell(2, 1).font = { bold: true, size: 13, color: { argb: 'FF9E001B' } };
  worksheet.getRow(2).height = 25;

  metadataRow(worksheet, 3, 'Fecha de generación', generatedDateInBolivia(generatedAt), columnCount);
  worksheet.getCell(3, 2).numFmt = DATE_FORMAT;
  metadataRow(worksheet, 4, 'Periodo', literalText(period), columnCount);
  metadataRow(worksheet, 5, 'Filtros', literalText(filters), columnCount);
  worksheet.getRow(4).height = 23;
  worksheet.getRow(5).height = 30;

  columns.forEach((column, index) => {
    const cell = worksheet.getCell(HEADER_ROW, index + 1);
    cell.value = literalText(column.label);
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF252525' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF9E001B' } } };
    worksheet.getColumn(index + 1).width = Math.min(42, Math.max(14, column.label.length + 3));
  });
  worksheet.getColumn(1).width = Math.max(worksheet.getColumn(1).width, 24);
  if (columnCount === 2) worksheet.getColumn(2).width = Math.max(worksheet.getColumn(2).width, 48);
  worksheet.getRow(HEADER_ROW).height = 30;

  rows.forEach((row, rowIndex) => {
    const excelRow = worksheet.getRow(HEADER_ROW + rowIndex + 1);
    columns.forEach((column, columnIndex) => {
      const { type, value } = getCellValue(column, row);
      const cell = excelRow.getCell(columnIndex + 1);
      cell.value = value;
      cell.numFmt = formatForType(type);
      cell.alignment = {
        vertical: 'middle',
        horizontal: ['money', 'percentage', 'number'].includes(type) ? 'right' : 'left',
        wrapText: true,
      };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFD9D9D9' } } };
      if (rowIndex % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F5F5' } };
      }
      if (type === 'status') {
        const colors = statusStyle(value);
        if (colors) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.fill } };
          cell.font = { color: { argb: colors.font } };
        }
      }
      const displayValue = String(column.value(row) ?? '');
      const width = Math.min(50, Math.max(14, displayValue.length + 2));
      worksheet.getColumn(columnIndex + 1).width = Math.max(worksheet.getColumn(columnIndex + 1).width, width);
    });
    excelRow.height = 24;
  });

  worksheet.autoFilter = {
    from: `A${HEADER_ROW}`,
    to: `${worksheet.getColumn(columns.length).letter}${HEADER_ROW + rows.length}`,
  };
  return workbook.xlsx.writeBuffer();
}
