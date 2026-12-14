import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { movementLabels } from '../format';
import { fillSlots, offertLabels, pctDelta, type EventReport } from '../report';

// Les polices standard du PDF ne connaissent pas les espaces insécables fines : on les remplace.
const clean = (s: string) => s.replace(/[  ]/g, ' ').replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').trim();
const eur = (n: number | null | undefined) => clean(new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(Number(n ?? 0)));
const signed = (n: number | null | undefined) => (n == null ? '-' : `${Number(n) > 0 ? '+' : ''}${eur(n)}`);
const pct = (d: number | null) => (d == null ? '' : `${d >= 0 ? '+' : ''}${Math.round(d)} % vs moyenne`);

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Bilan de soirée en PDF (A4), aux couleurs du club. */
export function eventReportPdf(r: EventReport, club: { name: string; color_primary: string; color_accent: string }) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const primary = hexToRgb(club.color_primary);
  const night: [number, number, number] = [12, 27, 51];
  const W = doc.internal.pageSize.getWidth();
  const k = r.kpis;
  const date = new Date(r.event.starts_at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

  // En-tête
  doc.setFillColor(...night);
  doc.rect(0, 0, W, 46, 'F');
  doc.setFillColor(...hexToRgb(club.color_accent));
  doc.rect(0, 46, W, 2, 'F');
  doc.setTextColor(244, 247, 251);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(clean(`${club.name}, bilan de soirée`), 14, 12);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(22);
  doc.text(clean(r.event.name), 14, 23);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(clean(date), 14, 30);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(26);
  doc.text(eur(k.revenue), W - 14, 26, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
  doc.text(clean(`chiffre d'affaires ${pct(pctDelta(k.revenue, r.previous_avg?.revenue))}`), W - 14, 33, { align: 'right' });

  const marginPct = Number(k.revenue) ? Math.round((Number(k.margin) / Number(k.revenue)) * 100) : 0;
  const prev = r.previous_avg;
  const head = (y: number, title: string) => {
    doc.setTextColor(...night); doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    doc.text(title, 14, y);
  };
  const common = { theme: 'striped' as const, headStyles: { fillColor: night, textColor: 255 }, alternateRowStyles: { fillColor: [244, 247, 251] as [number, number, number] },
    styles: { fontSize: 9, cellPadding: 1.8 }, margin: { left: 14, right: 14 },
    // les en-têtes des colonnes chiffrées s'alignent à droite comme leurs valeurs
    didParseCell: (c: { section: string; column: { index: number }; cell: { styles: { halign: string } } }) => { if (c.section === 'head' && c.column.index > 0) c.cell.styles.halign = 'right'; } };
  const after = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  head(58, 'Chiffres clés');
  autoTable(doc, { ...common, startY: 61,
    head: [['Indicateur', 'Ce soir', prev?.events ? `Moyenne ${prev.events} soirées préc.` : 'Moyenne', 'Écart']],
    body: [
      ["Chiffre d'affaires", eur(k.revenue), prev?.revenue != null ? eur(prev.revenue) : '-', pct(pctDelta(k.revenue, prev?.revenue)).replace(' vs moyenne', '')],
      ['Tickets', String(k.tickets), prev?.tickets != null ? String(prev.tickets) : '-', pct(pctDelta(k.tickets, prev?.tickets)).replace(' vs moyenne', '')],
      ['Panier moyen', eur(k.avg_basket), prev?.avg_basket != null ? eur(prev.avg_basket) : '-', pct(pctDelta(k.avg_basket, prev?.avg_basket)).replace(' vs moyenne', '')],
      [`Marge brute réelle (${marginPct} %)`, eur(k.margin), prev?.margin != null ? eur(prev.margin) : '-', pct(pctDelta(k.margin, prev?.margin)).replace(' vs moyenne', '')],
      ['Espèces / CB', `${eur(k.cash)} / ${eur(k.card)}`, '', ''],
      ['Offerts (coût)', eur(k.offered_cost), prev?.offered_cost != null ? eur(prev.offered_cost) : '-', ''],
      ['Pertes (coût)', eur(k.losses_cost), prev?.losses_cost != null ? eur(prev.losses_cost) : '-', ''],
    ],
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
  });

  // Créneaux de 15 min : petit histogramme dessiné
  const slots = fillSlots(r.slots);
  let y = after() + 12;
  head(y, 'Affluence par quart d\'heure');
  y += 4;
  if (slots.length) {
    const max = Math.max(1, ...slots.map((s) => s.revenue));
    const h = 32, w = W - 28, bw = Math.min(6, w / slots.length - 1);
    doc.setDrawColor(223, 230, 240); doc.line(14, y + h, 14 + w, y + h);
    slots.forEach((s, i) => {
      const bh = (s.revenue / max) * h;
      const x = 14 + i * (w / slots.length) + (w / slots.length - bw) / 2;
      doc.setFillColor(...primary);
      if (bh > 0) doc.rect(x, y + h - bh, bw, bh, 'F');
      if (i % Math.ceil(slots.length / 10) === 0) {
        doc.setFontSize(7); doc.setTextColor(125, 140, 165);
        doc.text(s.at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }), x + bw / 2, y + h + 4, { align: 'center' });
      }
    });
    const peak = slots.reduce((b, s) => (s.revenue > b.revenue ? s : b), slots[0]);
    doc.setFontSize(8); doc.setTextColor(...night);
    doc.text(clean(`Pic : ${eur(peak.revenue)} entre ${peak.at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} et ${new Date(peak.at.getTime() + 15 * 60000).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`), 14, y + h + 10);
    y += h + 22;
  }

  head(y, 'Top 5 des produits');
  autoTable(doc, { ...common, startY: y + 3,
    head: [['Produit', 'Quantité', 'CA', 'Marge']],
    body: r.top_products.map((p) => [clean(p.name), String(p.qty), eur(p.revenue), eur(p.margin)]),
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
  });

  y = after() + 12;
  head(y, 'Caisses');
  autoTable(doc, { ...common, startY: y + 3,
    head: [['Caisse', 'CA', 'Tickets', 'Annulés', 'Espèces attendues', 'Comptées', 'Écart esp.', 'Écart CB']],
    body: r.registers.map((g) => [clean(`${g.register_name} (${g.location_name})`), eur(g.revenue), String(g.tickets), String(g.cancelled),
      g.expected_cash != null ? eur(g.expected_cash) : '-', g.counted_cash != null ? eur(g.counted_cash) : '-', signed(g.cash_diff), signed(g.card_diff)]),
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } },
  });

  y = after() + 12;
  if (y > 250) { doc.addPage(); y = 20; }
  head(y, 'Pertes et offerts (au coût)');
  autoTable(doc, { ...common, startY: y + 3,
    head: [['Nature', 'Montant']],
    body: [
      ...r.losses.filter((l) => !['offert', 'conso_benevoles', 'conso_joueurs'].includes(l.type)).map((l) => [clean(movementLabels[l.type] ?? l.type), eur(l.value)]),
      ...r.offered.map((o) => [clean(`Offerts ${offertLabels[o.offert_category ?? ''] ?? ''} (${o.tickets} tickets, valeur de vente ${eur(o.value)})`), eur(o.cost)]),
    ],
    columnStyles: { 1: { halign: 'right' } },
  });

  if (r.counter_closures.length) {
    y = after() + 12;
    if (y > 250) { doc.addPage(); y = 20; }
    head(y, 'Clôture des comptoirs');
    autoTable(doc, { ...common, startY: y + 3,
      head: [['Comptoir / article', 'Théorique', 'Compté', 'Écart', 'Valeur']],
      body: r.counter_closures.flatMap((c) => [
        [{ content: clean(`${c.location_name} : écart total ${signed(c.value_diff)}`), colSpan: 5, styles: { fontStyle: 'bold' as const } }],
        ...c.lines.map((l) => [clean(l.name), String(Number(l.expected)), String(Number(l.counted)), String(Number(l.diff)), signed(l.value)]),
      ]),
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
    });
  }

  // Pied de page
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(8); doc.setTextColor(125, 140, 165);
    doc.text(clean(`COMPTOIR, généré le ${new Date().toLocaleString('fr-FR')}`), 14, 290);
    doc.text(`${i} / ${pages}`, W - 14, 290, { align: 'right' });
  }
  return doc;
}
