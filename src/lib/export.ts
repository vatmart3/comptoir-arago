import { strToU8, zipSync } from 'fflate';

/**
 * Exports tableur : CSV (séparateur « ; », virgule décimale, BOM : s'ouvre
 * directement dans Excel en français) et vrai fichier Excel .xlsx, écrit à la
 * main (quelques fichiers XML zippés) pour ne pas embarquer une grosse
 * bibliothèque dans l'application.
 */
export type CellType = 'text' | 'number' | 'money' | 'date';
export interface Column<T> { header: string; type?: CellType; width?: number; value: (row: T) => string | number | Date | null | undefined }
export interface Sheet<T = unknown> { name: string; columns: Column<T>[]; rows: T[] }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySheet = Sheet<any>;

const pad = (n: number) => String(n).padStart(2, '0');
const frDate = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toDate = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));

function csvCell(v: unknown, type: CellType = 'text'): string {
  if (v == null || v === '') return '';
  let s: string;
  if (type === 'date') s = frDate(toDate(v));
  else if (type === 'number' || type === 'money') {
    const n = Number(v);
    s = Number.isFinite(n) ? String(type === 'money' ? Math.round(n * 100) / 100 : Math.round(n * 10000) / 10000).replace('.', ',') : '';
  } else s = String(v);
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv<T>(sheet: Sheet<T>): string {
  const lines = [sheet.columns.map((c) => csvCell(c.header)).join(';')];
  for (const r of sheet.rows) lines.push(sheet.columns.map((c) => csvCell(c.value(r), c.type)).join(';'));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- XLSX
const esc = (s: string) => s
  // caractères de contrôle interdits en XML
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (i: number) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
// Excel compte les jours depuis le 30/12/1899, en heure locale
const excelDate = (d: Date) => (d.getTime() - d.getTimezoneOffset() * 60000) / 86400000 + 25569;
const STYLE: Record<CellType | 'header', number> = { text: 0, header: 1, money: 2, date: 3, number: 4 };

function sheetXml<T>(sheet: Sheet<T>): string {
  const cols = sheet.columns.map((c, i) => {
    const w = c.width ?? Math.min(48, Math.max(c.header.length + 2, c.type === 'date' ? 17 : c.type === 'money' ? 12 : 10));
    return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
  }).join('');
  const rows: string[] = [];
  rows.push(`<row r="1">${sheet.columns.map((c, i) => `<c r="${colName(i)}1" t="inlineStr" s="${STYLE.header}"><is><t xml:space="preserve">${esc(c.header)}</t></is></c>`).join('')}</row>`);
  sheet.rows.forEach((r, ri) => {
    const n = ri + 2;
    const cells = sheet.columns.map((c, i) => {
      const v = c.value(r);
      const ref = `${colName(i)}${n}`;
      if (v == null || v === '') return '';
      const type = c.type ?? 'text';
      if (type === 'date') {
        const d = toDate(v);
        return Number.isNaN(d.getTime()) ? '' : `<c r="${ref}" s="${STYLE.date}"><v>${excelDate(d)}</v></c>`;
      }
      if (type === 'money' || type === 'number') {
        const x = Number(v);
        return Number.isFinite(x) ? `<c r="${ref}" s="${STYLE[type]}"><v>${x}</v></c>` : '';
      }
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
    }).join('');
    rows.push(`<row r="${n}">${cells}</row>`);
  });
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `<cols>${cols}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
}

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy\\ hh:mm"/></numFmts>'
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="5">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

const sheetName = (s: string, used: Set<string>) => {
  let n = s.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Feuille';
  let k = 2;
  while (used.has(n.toLowerCase())) n = `${n.slice(0, 28)} ${k++}`;
  used.add(n.toLowerCase());
  return n;
};

export function toXlsx(sheets: AnySheet[]): Uint8Array {
  const used = new Set<string>();
  const list = sheets.map((s) => ({ ...s, name: sheetName(s.name, used) }));
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
      + '</Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>'),
    'xl/workbook.xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets>${list.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
      + '</Relationships>'),
    'xl/styles.xml': strToU8(STYLES),
  };
  list.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s)); });
  return zipSync(files, { level: 6 });
}

// ---------------------------------------------------------------- téléchargement
export function download(filename: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function exportSheets(format: 'csv' | 'xlsx', basename: string, list: AnySheet[]) {
  if (format === 'xlsx') {
    download(`${basename}.xlsx`, toXlsx(list) as BlobPart, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  } else {
    // un CSV ne contient qu'un tableau : un fichier par feuille
    list.forEach((s) => download(list.length > 1 ? `${basename}-${s.name.toLowerCase().replace(/\s+/g, '-')}.csv` : `${basename}.csv`, toCsv(s), 'text/csv;charset=utf-8'));
  }
}

/** Lit toutes les lignes d'une requête PostgREST, par pages de 1000. */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  const size = 1000;
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < size) return out;
  }
}

export const fileStamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
