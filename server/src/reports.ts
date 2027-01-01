import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { Row } from './db/index.ts';
import { allTimeLedger, sessionLedger, sessionList, transactions, type Reconciliation } from './ledger.ts';

const KIND: Record<string, string> = {
  initial_buy_in: 'Initial buy-in', rebuy: 'Rebuy', add_on: 'Add-on', cash_out: 'Cash-out',
  correction_buy_in: 'Correction to buy-ins', correction_cash_out: 'Correction to cash-outs',
};
const when = (d: unknown) => (d ? new Date(d as string).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }) : '');
/** Excel has no time zones, so shift the value to show Indian time. */
const excelTime = (d: unknown) => (d ? new Date(new Date(d as string).getTime() + 5.5 * 3_600_000) : null);

export interface ReportData {
  title: string;
  subtitle: string;
  unit: 'chips' | 'inr';
  players: Row[];
  reconciliation: Reconciliation;
  transactions: Row[];
  sessions: Row[] | null;
  corrections: Row[];
}

export async function collect(roomId: string, roomName: string, unit: 'chips' | 'inr', sessionId?: string): Promise<ReportData> {
  const tx = (await transactions(roomId, { sessionId, limit: 100_000 })).reverse();
  const base = { unit, transactions: tx, corrections: tx.filter((t) => t.correction_id) };
  if (sessionId) {
    const l = await sessionLedger(roomId, sessionId);
    return { ...base, title: `${roomName}, session ${l.session.number}`, subtitle: `${when(l.session.started_at)} to ${l.session.ended_at ? when(l.session.ended_at) : 'now (still running)'}`, players: l.players, reconciliation: l.reconciliation, sessions: null };
  }
  const l = await allTimeLedger(roomId);
  return { ...base, title: `${roomName}, all sessions`, subtitle: `As of ${when(new Date())}`, players: l.players, reconciliation: l.reconciliation, sessions: await sessionList(roomId) };
}

export async function toExcel(d: ReportData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Friends Poker Club';
  const money = d.unit === 'inr' ? '"₹"#,##0;[Red]-"₹"#,##0;"₹"0' : '#,##0;[Red]-#,##0;0';
  const sheet = (name: string, cols: { header: string; width: number; fmt?: string }[], top: string[]) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: top.length + 2 }] });
    ws.columns = cols.map((c) => ({ width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
    top.forEach((t, i) => {
      ws.getCell(i + 1, 1).value = t;
      ws.getCell(i + 1, 1).font = { bold: i === 0, size: i === 0 ? 14 : 10 };
      ws.getCell(i + 1, 1).numFmt = '@';
    });
    const head = ws.getRow(top.length + 2);
    cols.forEach((c, i) => {
      const cell = head.getCell(i + 1);
      cell.value = c.header;
      cell.numFmt = '@';
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0E5A40' } };
      cell.alignment = { vertical: 'middle', horizontal: c.fmt ? 'right' : 'left', wrapText: true };
    });
    return ws;
  };

  const M = { fmt: money };
  const ws = sheet('Player ledger', [
    { header: 'Player', width: 24 }, { header: 'Initial buy-ins', width: 14, ...M }, { header: 'Rebuys', width: 12, ...M }, { header: 'Add-ons', width: 12, ...M }, { header: 'Corrections', width: 13, ...M },
    { header: 'Total buy-ins', width: 14, ...M }, { header: 'Chips in play', width: 14, ...M }, { header: 'Cash-out', width: 14, ...M }, { header: 'Net P/L', width: 14, ...M },
  ], [d.title, d.subtitle]);
  const first = ws.rowCount + 1;
  for (const p of d.players) {
    const r = ws.rowCount + 1;
    ws.addRow([p.name, p.initial_buy_in, p.rebuys, p.add_ons, p.corrections, { formula: `SUM(B${r}:E${r})`, result: p.buy_ins }, p.in_play, p.cash_outs, { formula: `H${r}+G${r}-F${r}`, result: p.net }]);
  }
  const last = ws.rowCount;
  const total = (k: string) => d.players.reduce((s, p) => s + p[k], 0);
  if (d.players.length) {
    const row = ws.addRow(['Total', ...(['initial_buy_in', 'rebuys', 'add_ons', 'corrections', 'buy_ins', 'in_play', 'cash_outs', 'net'] as const).map((k, i) => {
      const col = String.fromCharCode(66 + i);
      return { formula: `SUM(${col}${first}:${col}${last})`, result: total(k) };
    })]);
    row.font = { bold: true };
    row.eachCell((c) => (c.border = { top: { style: 'thin' } }));
    const t = row.number;
    ws.addRow([]);
    ws.addRow(['Reconciliation']).font = { bold: true };
    ws.addRow(['Chips issued', { formula: `F${t}`, result: d.reconciliation.issued }]);
    ws.addRow(['Cashed out', { formula: `H${t}`, result: d.reconciliation.cashedOut }]);
    ws.addRow(['Still in play', { formula: `G${t}`, result: d.reconciliation.inPlay }]);
    ws.addRow(['Difference (must be 0)', { formula: `F${t}-H${t}-G${t}`, result: d.reconciliation.difference }]).font = { bold: true };
  }

  if (d.sessions) {
    const s = sheet('Sessions', [
      { header: 'Session', width: 10 }, { header: 'Started', width: 20, fmt: 'dd mmm yyyy hh:mm' }, { header: 'Ended', width: 20, fmt: 'dd mmm yyyy hh:mm' }, { header: 'Players', width: 10 }, { header: 'Hands', width: 10 },
      { header: 'Chips issued', width: 14, ...M }, { header: 'Cashed out', width: 14, ...M }, { header: 'In play', width: 14, ...M }, { header: 'Difference', width: 12, ...M },
    ], ['Sessions', 'Times are in Indian Standard Time']);
    for (const x of [...d.sessions].reverse()) {
      const r = s.rowCount + 1;
      s.addRow([x.number, excelTime(x.started_at), excelTime(x.ended_at), x.players, x.hands, x.buy_ins, x.cash_outs, x.in_play, { formula: `F${r}-G${r}-H${r}`, result: x.buy_ins - x.cash_outs - x.in_play }]);
    }
  }
  const txCols = [
    { header: 'No.', width: 8 }, { header: 'Time', width: 20, fmt: 'dd mmm yyyy hh:mm' }, { header: 'Session', width: 10 }, { header: 'Player', width: 22 }, { header: 'Type', width: 24 },
    { header: 'Amount', width: 14, ...M }, { header: 'Recorded by', width: 22 }, { header: 'Reason', width: 40 },
  ];
  const txRow = (t: Row) => [t.id, excelTime(t.created_at), t.session_number, t.name, KIND[t.kind], t.amount, t.recorded_by, t.note ?? ''];
  const ts = sheet('Transactions', txCols, ['Transactions', 'Times are in Indian Standard Time']);
  for (const t of d.transactions) ts.addRow(txRow(t));
  const cs = sheet('Corrections', txCols, ['Admin corrections', 'Every correction is added as a new entry. Original entries are never changed']);
  for (const t of d.corrections) cs.addRow(txRow(t));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const FONT = fileURLToPath(new URL('../assets/DejaVuSans.ttf', import.meta.url));
const BOLD = fileURLToPath(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url));

export function toPdf(d: ReportData): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 40, bufferPages: true, info: { Title: d.title } });
  const done = new Promise<Buffer>((ok, no) => {
    const parts: Buffer[] = [];
    doc.on('data', (b: Buffer) => parts.push(b));
    doc.on('end', () => ok(Buffer.concat(parts)));
    doc.on('error', no);
  });
  doc.registerFont('r', FONT).registerFont('b', BOLD);
  const money = (n: number) => `${n < 0 ? '-' : ''}${d.unit === 'inr' ? '₹' : ''}${Math.abs(n).toLocaleString('en-IN')}`;
  const left = doc.page.margins.left;
  const width = doc.page.width - left * 2;
  const bottom = () => doc.page.height - doc.page.margins.bottom - 14;

  const table = (title: string, cols: { h: string; w: number; right?: boolean }[], rows: string[][], boldLast = false) => {
    const scale = width / cols.reduce((s, c) => s + c.w, 0);
    const line = (cells: string[], font: string, color: string) => {
      doc.font(font).fontSize(8.5).fillColor(color);
      const h = Math.max(...cells.map((t, i) => doc.heightOfString(t || ' ', { width: cols[i]!.w * scale - 10 }))) + 8;
      if (doc.y + h > bottom()) {
        doc.addPage();
        head();
        doc.font(font).fontSize(8.5).fillColor(color);
      }
      const y = doc.y;
      let x = left;
      cells.forEach((t, i) => {
        doc.text(t, x + 5, y + 4, { width: cols[i]!.w * scale - 10, align: cols[i]!.right ? 'right' : 'left' });
        x += cols[i]!.w * scale;
      });
      doc.y = y + h;
      doc.moveTo(left, doc.y).lineTo(left + width, doc.y).lineWidth(0.5).strokeColor('#D5DDD8').stroke();
    };
    const head = () => {
      const y = doc.y;
      doc.rect(left, y, width, 20).fill('#0E5A40');
      doc.font('b').fontSize(8.5).fillColor('#FFFFFF');
      let x = left;
      for (const c of cols) {
        doc.text(c.h, x + 5, y + 5, { width: c.w * scale - 10, align: c.right ? 'right' : 'left', lineBreak: false });
        x += c.w * scale;
      }
      doc.y = y + 20;
    };
    if (doc.y + 70 > bottom()) doc.addPage();
    doc.font('b').fontSize(12).fillColor('#1B2B24').text(title, left, doc.y);
    doc.moveDown(0.4);
    head();
    if (!rows.length) line(['Nothing recorded', ...cols.slice(1).map(() => '')], 'r', '#5C6B64');
    rows.forEach((r, i) => line(r, boldLast && i === rows.length - 1 ? 'b' : 'r', '#1B2B24'));
    doc.moveDown(1.4);
  };

  doc.font('b').fontSize(18).fillColor('#1B2B24').text(d.title);
  doc.font('r').fontSize(9.5).fillColor('#5C6B64').text(`${d.subtitle}. Times are in Indian Standard Time. Virtual chips for private recreational play.`);
  doc.moveDown(1);
  const sum = (k: string) => d.players.reduce((s, p) => s + p[k], 0);
  const keys = ['initial_buy_in', 'rebuys', 'add_ons', 'corrections', 'buy_ins', 'in_play', 'cash_outs', 'net'] as const;
  table('Player ledger', [
    { h: 'Player', w: 22 }, { h: 'Initial', w: 12, right: true }, { h: 'Rebuys', w: 12, right: true }, { h: 'Add-ons', w: 12, right: true }, { h: 'Corrections', w: 13, right: true },
    { h: 'Total buy-ins', w: 14, right: true }, { h: 'In play', w: 12, right: true }, { h: 'Cash-out', w: 12, right: true }, { h: 'Net P/L', w: 13, right: true },
  ], d.players.length ? [...d.players.map((p) => [p.name, ...keys.map((k) => money(p[k]))]), ['Total', ...keys.map((k) => money(sum(k)))]] : [], true);
  const r = d.reconciliation;
  table('Reconciliation', [{ h: 'Chips issued', w: 1, right: true }, { h: 'Cashed out', w: 1, right: true }, { h: 'Still in play', w: 1, right: true }, { h: 'Difference', w: 1, right: true }, { h: 'Result', w: 1, right: true }],
    [[money(r.issued), money(r.cashedOut), money(r.inPlay), money(r.difference), r.balanced ? 'Balanced' : 'Does not balance']]);
  if (d.sessions) {
    table('Sessions', [{ h: 'Session', w: 8 }, { h: 'Started', w: 18 }, { h: 'Ended', w: 18 }, { h: 'Players', w: 8, right: true }, { h: 'Hands', w: 8, right: true }, { h: 'Issued', w: 12, right: true }, { h: 'Cashed out', w: 12, right: true }],
      [...d.sessions].reverse().map((s) => [String(s.number), when(s.started_at), s.ended_at ? when(s.ended_at) : 'Running', String(s.players), String(s.hands), money(s.buy_ins), money(s.cash_outs)]));
  }
  table('Transactions', [{ h: 'Time', w: 18 }, { h: 'Session', w: 8 }, { h: 'Player', w: 18 }, { h: 'Type', w: 20 }, { h: 'Amount', w: 12, right: true }, { h: 'Recorded by', w: 16 }, { h: 'Reason', w: 26 }],
    d.transactions.map((t) => [when(t.created_at), String(t.session_number), t.name, KIND[t.kind]!, money(t.amount), t.recorded_by, t.note ?? '']));

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // the footer sits inside the margin
    doc.font('r').fontSize(8).fillColor('#5C6B64').text(`Page ${i + 1} of ${pages.count}`, left, doc.page.height - 28, { width, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}
