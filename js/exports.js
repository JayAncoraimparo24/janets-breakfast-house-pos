'use strict';
/* Report exports. A report is {title, subtitle, sections:[{heading, columns, rows}]}.
   A money cell is {money: centavos}; everything else is text or a plain number.
   There are no outside libraries: the CSV and the PDF are written here. */
const Exports = {
  money: centavos => ({money:centavos}),

  /* ---------- The four reports ---------- */

  sales(data, range, label) {
    const r = Reports.summary(data.sales, data.expenses, range, data.refunds);
    const m = Exports.money;
    const refunded = Exports.refundTotals(data.refunds);
    const paid = data.sales.filter(s => s.status === 'paid' && Reports.inRange(dayKey(s.paidAt), range)).sort((a, b) => a.paidAt.localeCompare(b.paidAt));
    return {title:`${label} sales report`, subtitle:`${range[0]} to ${range[1]}`, sections:[
      {heading:'Summary', columns:['Item', 'Amount'], rows:[
        ['Gross sales', m(r.total)], ['Refunds', m(r.refunded)], ['Net sales', m(r.netSales)], ['Transactions', r.count],
        ...Object.entries(r.methods).map(([method, value]) => [`${method} sales`, m(value)]),
        ['Expenses', m(r.expenses)], ['Estimated net income', m(r.net)]]},
      {heading:'Paid sales', columns:['Number', 'Paid at', 'Cashier', 'Method', 'Order', 'Items', 'Total', 'Refunded'],
        rows:paid.map(s => [Orders.numberOf(s), when(s.paidAt), s.cashier, s.method, s.orderType,
          s.items.map(i => `${i.qty}x ${i.name}`).join(', '), m(s.total), m(refunded.get(s.id) || 0)])}]};
  },

  expenses(data, range, label) {
    const list = data.expenses.filter(e => Reports.inRange(e.date, range)).sort((a, b) => a.date.localeCompare(b.date));
    const m = Exports.money;
    return {title:`${label} expenses report`, subtitle:`${range[0]} to ${range[1]}`, sections:[
      {heading:'Expenses', columns:['Date', 'Category', 'Note', 'Paid from', 'Recorded by', 'Amount'],
        rows:[...list.map(e => [e.date, e.category, e.note || '', e.source || 'Cash', e.user, m(e.amount)]),
          ['Total', '', '', '', '', m(list.reduce((t, e) => t + e.amount, 0))]]}]};
  },

  inventory(data, range, label) {
    const moves = data.logs.filter(l => Reports.inRange(dayKey(l.date), range)).sort((a, b) => a.date.localeCompare(b.date));
    const products = data.products.filter(p => !p.archived);
    return {title:`${label} inventory report`, subtitle:`Stock now, and movements from ${range[0]} to ${range[1]}`, sections:[
      {heading:'Stock now', columns:['Product', 'Category', 'In stock', 'Low alert at', 'Status'],
        rows:products.map(p => [p.name, p.category, p.stock ?? 'Not tracked', p.minStock ?? '', Products.status(p)])},
      {heading:'Stock movements', columns:['Date', 'Product', 'Type', 'Qty', 'Before', 'After', 'By', 'Note'],
        rows:moves.map(l => [when(l.date), l.name, Inventory.LABELS[l.type] || l.type, l.qty ?? '', l.before ?? '', l.after ?? '', l.user, l.note || ''])}]};
  },

  refunds(data, range, label) {
    const list = data.refunds.filter(r => Reports.inRange(dayKey(r.date), range)).sort((a, b) => a.date.localeCompare(b.date));
    const m = Exports.money;
    return {title:`${label} refunds report`, subtitle:`${range[0]} to ${range[1]}`, sections:[
      {heading:'Refunds', columns:['Date', 'Transaction', 'Method', 'Reason', 'Items', 'By', 'Amount'],
        rows:[...list.map(r => [when(r.date), r.number, r.method, r.reason, r.items.map(i => `${i.qty}x ${i.name}`).join(', '), r.user, m(r.amount)]),
          ['Total', '', '', '', '', '', m(list.reduce((t, r) => t + r.amount, 0))]]}]};
  },

  /* Refunded amount of each sale, by sale id */
  refundTotals(refunds) {
    const totals = new Map();
    refunds.forEach(r => totals.set(r.saleId, (totals.get(r.saleId) || 0) + r.amount));
    return totals;
  },

  /* ---------- CSV ---------- */

  /* Text that starts with = + - or @ would run as a formula in Excel, so it gets a leading quote */
  csvCell(cell) {
    if (cell && typeof cell === 'object') return (cell.money / 100).toFixed(2);
    const text = String(cell ?? '');
    const safe = typeof cell === 'string' && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
    return /[",\n\r]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
  },

  csv(report) {
    const lines = [Exports.csvCell(report.title), Exports.csvCell(report.subtitle)];
    report.sections.forEach(section => {
      lines.push('', Exports.csvCell(section.heading), section.columns.map(Exports.csvCell).join(','));
      section.rows.forEach(row => lines.push(row.map(Exports.csvCell).join(',')));
    });
    /* The first character lets Excel read the file as UTF-8 */
    return '﻿' + lines.join('\r\n') + '\r\n';
  },

  /* ---------- PDF (plain text tables on A4, Courier) ---------- */

  PAGE: {width:595, height:842, margin:40, size:8, lead:11},

  /* Characters the PDF base fonts cannot show are replaced */
  pdfText: text => String(text ?? '').replaceAll('₱', 'PHP ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?'),
  pdfCell: cell => cell && typeof cell === 'object' ? 'PHP ' + (cell.money / 100).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2}) : Exports.pdfText(cell),

  /* Turns the report into lines of fixed-width text, with the table columns fitted to the page */
  pdfLines(report) {
    const {width, margin, size} = Exports.PAGE;
    const maxChars = Math.floor((width - 2 * margin) / (size * 0.6));
    const clip = (text, length) => text.length > length ? text.slice(0, Math.max(1, length - 1)) + '.' : text;
    const lines = [{text:Exports.pdfText(report.title), bold:true}, {text:Exports.pdfText(report.subtitle)}];
    report.sections.forEach(section => {
      const rows = section.rows.map(row => row.map(Exports.pdfCell));
      const columns = section.columns.map(Exports.pdfText);
      const widths = columns.map((label, i) => Math.max(label.length, ...rows.map(row => row[i].length)));
      const gap = 2;
      /* Shrink the widest column until the table fits */
      while (widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1) > maxChars && Math.max(...widths) > 6)
        widths[widths.indexOf(Math.max(...widths))]--;
      const right = section.columns.map((_, i) => section.rows.some(row => row[i] && typeof row[i] === 'object'));
      const format = row => row.map((text, i) => right[i] ? clip(text, widths[i]).padStart(widths[i]) : clip(text, widths[i]).padEnd(widths[i])).join(' '.repeat(gap)).trimEnd();
      lines.push({text:''}, {text:Exports.pdfText(section.heading), bold:true}, {text:format(columns), bold:true});
      if (rows.length) rows.forEach(row => lines.push({text:format(row)})); else lines.push({text:'(nothing recorded)'});
    });
    return lines;
  },

  /* Builds a valid PDF file and returns its bytes */
  pdf(report) {
    const {width, height, margin, size, lead} = Exports.PAGE;
    const lines = Exports.pdfLines(report);
    const perPage = Math.floor((height - 2 * margin) / lead);
    const pages = [];
    for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
    const escape = text => text.replace(/[\\()]/g, c => '\\' + c);

    /* Objects 1 to 4 are fixed; each page then adds a page object and a content stream */
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', null,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>'];
    const kids = [];
    pages.forEach((page, index) => {
      const body = page.map((line, row) => `/${line.bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${margin} ${height - margin - row * lead} Tm (${escape(line.text)}) Tj`);
      body.push(`/F1 7 Tf 1 0 0 1 ${margin} 22 Tm (Page ${index + 1} of ${pages.length}) Tj`);
      const stream = `BT\n${body.join('\n')}\nET`;
      const pageId = objects.length + 1;
      kids.push(`${pageId} 0 R`);
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    });
    objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;

    let file = '%PDF-1.4\n';
    const offsets = objects.map((body, i) => {
      const at = file.length;
      file += `${i + 1} 0 obj\n${body}\nendobj\n`;
      return at;
    });
    const xref = file.length;
    file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
    file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    /* Every character is one byte, because the text was reduced to Latin-1 */
    return Uint8Array.from(file, c => c.charCodeAt(0));
  },

  /* ---------- Saving ---------- */

  async load() {
    const [sales, refunds, expenses, products, logs] = await Promise.all(['sales','refunds','expenses','products','logs'].map(name => DB.all(name)));
    return {sales, refunds, expenses, products, logs};
  },

  /* kind: sales | expenses | inventory | refunds. format: csv | pdf */
  async save(kind, format, period, key) {
    Auth.requireAdmin();
    if (!['sales','expenses','inventory','refunds'].includes(kind) || !['csv','pdf'].includes(format)) throw new Error('Choose a report and a file type.');
    const range = Reports.range(period, key);
    const report = Exports[kind](await Exports.load(), range, Reports.PERIODS[period]);
    const name = `janets-pos-${kind}-${range[0]}${range[1] === range[0] ? '' : '_to_' + range[1]}.${format}`;
    Receipts.download(name, format === 'csv' ? Exports.csv(report) : Exports.pdf(report), format === 'csv' ? 'text/csv;charset=utf-8' : 'application/pdf');
    await Activity.record('Report exported', `${kind} ${format.toUpperCase()} ${range[0]} to ${range[1]}`);
  }
};
