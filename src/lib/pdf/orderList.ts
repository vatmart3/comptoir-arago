import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';

const clean = (s: string) => s.replace(/[  ]/g, ' ').replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').trim();
const eur = (n: number) => clean(new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(n));
const num = (n: number) => clean(new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 3 }).format(n));

export interface OrderPdfGroup {
  supplier: string; contact?: string | null; phone?: string | null; email?: string | null;
  lines: { item: string; pack: string; qty: number; unitPrice: number }[];
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Bon de commande A4 : un tableau par fournisseur, aux couleurs du club. */
export function orderListPdf(groups: OrderPdfGroup[], club: { name: string; color_accent: string }, opts: { forWhat: string; by?: string | null }) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const night: [number, number, number] = [12, 27, 51];
  const W = doc.internal.pageSize.getWidth();
  const total = groups.reduce((s, g) => s + g.lines.reduce((t, l) => t + l.qty * l.unitPrice, 0), 0);

  doc.setFillColor(...night); doc.rect(0, 0, W, 36, 'F');
  doc.setFillColor(...hexToRgb(club.color_accent)); doc.rect(0, 36, W, 2, 'F');
  doc.setTextColor(244, 247, 251);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(clean(`${club.name}, buvette`), 14, 12);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20);
  doc.text(groups.length === 1 ? clean(`Commande ${groups[0].supplier}`) : 'Liste de commande', 14, 22);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(clean(`${opts.forWhat}. Établie le ${new Date().toLocaleDateString('fr-FR')}${opts.by ? ` par ${opts.by}` : ''}.`), 14, 29);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
  doc.text(eur(total), W - 14, 22, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text('montant estimé', W - 14, 29, { align: 'right' });

  let y = 48;
  for (const g of groups) {
    if (y > 250) { doc.addPage(); y = 20; }
    doc.setTextColor(...night); doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    doc.text(clean(g.supplier), 14, y);
    const contact = [g.contact, g.phone, g.email].filter(Boolean).join(', ');
    if (contact) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90, 105, 130); doc.text(clean(contact), W - 14, y, { align: 'right' }); }
    const sub = g.lines.reduce((t, l) => t + l.qty * l.unitPrice, 0);
    autoTable(doc, {
      startY: y + 3, theme: 'striped', margin: { left: 14, right: 14 },
      headStyles: { fillColor: night, textColor: 255 }, alternateRowStyles: { fillColor: [244, 247, 251] },
      styles: { fontSize: 10, cellPadding: 2 },
      head: [['Article', 'Conditionnement', 'Quantité', 'Prix unitaire', 'Total']],
      body: g.lines.map((l) => [clean(l.item), clean(l.pack), num(l.qty), eur(l.unitPrice), eur(l.qty * l.unitPrice)]),
      foot: [['', '', '', 'Total', eur(sub)]],
      footStyles: { fillColor: [255, 255, 255], textColor: night, fontStyle: 'bold' },
      columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
      didParseCell: (c) => { if ((c.section === 'head' || c.section === 'foot') && c.column.index >= 2) c.cell.styles.halign = 'right'; },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 12;
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120, 130, 150);
    doc.text(clean(`${club.name}, liste de commande, page ${i}/${pages}`), W / 2, 290, { align: 'center' });
  }
  return doc;
}
