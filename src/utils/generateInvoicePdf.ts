import type { jsPDF as JsPDFType } from 'jspdf';
import {
  COMPANY_LEGAL_NAME,
  COMPANY_SIRET,
  COMPANY_RCS,
  COMPANY_ADDRESS,
  COMPANY_VAT_NUMBER,
} from '../config/legal';
import { OZE_LOGO_BASE64, OZE_LOGO_ASPECT_RATIO } from '../assets/ozeLogoBase64';
import { importOrReload } from './reloadOnStaleChunk';
import { FRANCHISE_MENTION, fetchVatSettings, splitTtc } from './vat';

export interface InvoiceLineItem {
  description: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

export interface InvoiceSourceItem {
  product_snapshot?: { name?: string } | null;
  unit_price: number;
  quantity: number;
  line_total: number;
  status?: string | null;
  cancelled_at?: string | null;
  insured?: boolean | null;
  insurance_cost?: number | null;
  entrupy_requested?: boolean | null;
  entrupy_cost?: number | null;
}

/**
 * Lignes de facture d'une commande — source unique pour tous les écrans
 * (admin, portail revendeur, export groupé). L'assurance transport et le
 * certificat Entrupy sont inclus dans orders.total_amount (voir 0021 / 0083) :
 * sans lignes dédiées, ils étaient absorbés dans le reliquat "Livraison" et
 * rien n'indiquait sur la facture que l'article avait été assuré.
 */
export const buildInvoiceItems = (
  items: InvoiceSourceItem[],
  /** Pénalité de retard de paiement d'un lot d'enchère (0210), figée sur la commande. */
  lateFee?: { amount?: number | null; days?: number | null } | null,
  /** Date d'émission de la facture : un article annulé APRÈS reste sur la
   * facture figée (il fait l'objet d'un avoir, 0232). */
  invoiceIssuedAt?: string | null
): InvoiceLineItem[] => [
  ...items
    .filter((i) => i.status !== 'cancelled' || (!!invoiceIssuedAt && !!i.cancelled_at && i.cancelled_at > invoiceIssuedAt))
    .flatMap((i) => {
      const name = i.product_snapshot?.name || 'Article';
      const lines: InvoiceLineItem[] = [
        { description: name, unitPrice: i.unit_price, quantity: i.quantity, lineTotal: i.line_total },
      ];
      const insurance = Number(i.insurance_cost) || 0;
      if (i.insured && insurance > 0) {
        lines.push({ description: `Assurance transport — ${name}`, unitPrice: insurance, quantity: 1, lineTotal: insurance });
      }
      const entrupy = Number(i.entrupy_cost) || 0;
      if (i.entrupy_requested && entrupy > 0) {
        lines.push({ description: `Certificat d'authenticité Entrupy — ${name}`, unitPrice: entrupy, quantity: 1, lineTotal: entrupy });
      }
      return lines;
    }),
  ...(Number(lateFee?.amount) > 0
    ? [{
        description: `Pénalité de retard de paiement (${lateFee!.days || 1} jour${(lateFee!.days || 1) > 1 ? 's' : ''} × 5 % du prix du lot)`,
        unitPrice: Number(lateFee!.amount),
        quantity: 1,
        lineTotal: Number(lateFee!.amount),
      }]
    : []),
];

export interface InvoiceBillingDetails {
  name?: string | null;
  entity_name?: string | null;
  legal_form?: string | null;
  siret?: string | null;
  vat_number?: string | null;
  address?: string | null;
  city?: string | null;
  postal_code?: string | null;
  country?: string | null;
}

export interface InvoiceData {
  invoiceNumber: string;
  issuedAt: string;
  orderNumber: string;
  orderDate: string;
  totalAmount: number;
  legalStatus: 'individual' | 'sole_proprietorship' | 'company';
  billingDetails: InvoiceBillingDetails;
  paymentMethod: string;
  items: InvoiceLineItem[];
  /** false : facture à régler (ex. facture d'avance de sourcing pas encore
   * payée) — sinon « Facture acquittée ». */
  paid?: boolean;
  /** Avoir (0232) : titre « AVOIR », référence à la facture d'origine. */
  creditNote?: { invoiceNumber: string; reason?: string | null; refundMethod: string };
  /** Taux de TVA figé sur le document (invoices / credit_notes.vat_rate, 0281) :
   * > 0 → HT, TVA, TTC sans la mention 293 B ; null / 0 → franchise. */
  vatRate?: number | null;
  /** N° de TVA intracommunautaire de la société (vat_settings, 0280). */
  vatNumber?: string | null;
  /** Facture (ou avoir) rectificative d'un document émis sans TVA (0281). */
  /** reason : motif libre (ex. moyen de paiement corrigé, 0287) — sinon
   * rectification TVA (document émis à tort en franchise). */
  rectification?: { originalNumber: string; originalIssuedAt: string; reason?: string | null };
}

// Espaces insécables (fines) du format fr-FR remplacées : la police standard
// de jsPDF ne les a pas (« 1/325,00 € » au lieu de « 1 325,00 € »).
const EUR = (n: number) => (Number(n) || 0).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/[\u202F\u00A0]/g, ' ') + ' €';
const dateStr = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });

/**
 * Dessine UNE facture sur la page courante de `doc` (dessin natif jsPDF :
 * texte sélectionnable, pas un rendu html2canvas rasterisé, inadapté à un
 * document légal). Ne crée ni ne sauvegarde le document — permet de dessiner
 * plusieurs factures à la suite sur des pages successives d'un même PDF
 * (voir generateInvoicesBulkPdf, "Export groupé des factures du mois").
 *
 * OZË Paris est en franchise en base de TVA (art. 293 B du CGI, voir
 * config/legal.ts et Terms.tsx) : la mention légale reflète ce régime,
 * jamais une TVA sur marge (art. 297 A) qui ne s'applique pas ici.
 */
const drawInvoicePage = (doc: JsPDFType, data: InvoiceData): void => {
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 18;

  // Logo en haut à gauche — image fournie par l'utilisateur (voir
  // src/assets/ozeLogoBase64.ts), largeur fixe et hauteur dérivée de son
  // ratio réel (670x601) pour ne jamais la déformer.
  const logoW = 30;
  const logoH = logoW / OZE_LOGO_ASPECT_RATIO;
  doc.addImage(OZE_LOGO_BASE64, 'PNG', marginX, 12, logoW, logoH);

  // Titre facture + références, aligné à droite — même hauteur que le logo.
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  const vatRate = Number(data.vatRate) || 0;
  const title = data.rectification ? (data.creditNote ? 'AVOIR RECTIFICATIF' : 'FACTURE RECTIFICATIVE') : data.creditNote ? 'AVOIR' : 'FACTURE';
  doc.text(title, pageWidth - marginX, 20, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(`N° ${data.invoiceNumber}`, pageWidth - marginX, 27, { align: 'right' });
  if (data.creditNote) {
    doc.text(`Sur facture : ${data.creditNote.invoiceNumber}`, pageWidth - marginX, 32, { align: 'right' });
    doc.text(`Commande : ${data.orderNumber}`, pageWidth - marginX, 37, { align: 'right' });
    doc.text(`Date : ${dateStr(data.issuedAt)}`, pageWidth - marginX, 42, { align: 'right' });
  } else {
    doc.text(`Commande : ${data.orderNumber}`, pageWidth - marginX, 32, { align: 'right' });
    doc.text(`Date : ${dateStr(data.rectification ? data.issuedAt : data.orderDate)}`, pageWidth - marginX, 37, { align: 'right' });
  }
  if (data.rectification) {
    doc.text(
      `Rectifie : ${data.rectification.originalNumber} du ${dateStr(data.rectification.originalIssuedAt)}`,
      pageWidth - marginX,
      data.creditNote ? 47 : 42,
      { align: 'right' }
    );
  }
  doc.setTextColor(0);

  let y = 12 + logoH + 16;

  // Deux colonnes ÉMETTEUR / FACTURÉ À, cote à cote.
  const colRight = pageWidth / 2 + 8;
  const labelY = y;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(140);
  doc.text('ÉMETTEUR', marginX, labelY);
  doc.text('FACTURÉ À', colRight, labelY);
  doc.setTextColor(0);

  const emitterLines = [
    COMPANY_LEGAL_NAME,
    COMPANY_ADDRESS,
    `SIRET : ${COMPANY_SIRET}`,
    `TVA : ${data.vatNumber || COMPANY_VAT_NUMBER}`,
    COMPANY_RCS,
  ];

  const b = data.billingDetails;
  const clientLines: string[] = [];
  if (data.legalStatus === 'individual') {
    if (b.name) clientLines.push(b.name);
  } else {
    if (b.entity_name) clientLines.push(b.legal_form ? `${b.entity_name} (${b.legal_form})` : b.entity_name);
    if (b.siret) clientLines.push(`${b.country && b.country !== 'FR' ? "N° d'entreprise" : 'SIRET'} : ${b.siret}`);
    if (b.vat_number) clientLines.push(`N° TVA intracommunautaire : ${b.vat_number}`);
  }
  if (b.address) clientLines.push(b.address);
  if (b.city || b.postal_code) clientLines.push(`${b.postal_code || ''} ${b.city || ''}`.trim());
  if (b.country) clientLines.push(b.country);

  const drawBlock = (lines: string[], x: number, boldFirst: boolean) => {
    let blockY = labelY + 6;
    doc.setFontSize(9.5);
    lines.forEach((line, i) => {
      doc.setFont('helvetica', boldFirst && i === 0 ? 'bold' : 'normal');
      doc.text(line, x, blockY);
      blockY += 5;
    });
    return blockY;
  };

  const emitterEndY = drawBlock(emitterLines, marginX, true);
  const clientEndY = drawBlock(clientLines, colRight, true);
  y = Math.max(emitterEndY, clientEndY) + 6;

  // Tableau des lignes — dessin manuel (pas de plugin autotable installé),
  // en-tête sur bande grise comme le modèle fourni.
  const col = { desc: marginX + 2, qty: pageWidth - 68, unit: pageWidth - 46, total: pageWidth - marginX - 2 };
  doc.setFillColor(245, 245, 245);
  doc.rect(marginX, y, pageWidth - marginX * 2, 8, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('Article', col.desc, y + 5.5);
  doc.text('Qté', col.qty, y + 5.5, { align: 'right' });
  doc.text(vatRate ? 'P.U. HT' : 'P.U.', col.unit, y + 5.5, { align: 'right' });
  doc.text(vatRate ? 'Total HT' : 'Total', col.total, y + 5.5, { align: 'right' });
  y += 13;

  doc.setFont('helvetica', 'normal');
  data.items.forEach((item) => {
    const wrapped = doc.splitTextToSize(item.description, col.qty - marginX - 8);
    doc.text(wrapped, col.desc, y);
    doc.text(String(item.quantity), col.qty, y, { align: 'right' });
    // Prix inchangés, TTC depuis la bascule : lignes affichées HT.
    doc.text(EUR(splitTtc(item.unitPrice, vatRate).ht), col.unit, y, { align: 'right' });
    doc.text(EUR(splitTtc(item.lineTotal, vatRate).ht), col.total, y, { align: 'right' });
    y += 4.5 * wrapped.length + 3;
  });

  doc.setDrawColor(210);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 7;

  const subtotal = data.items.reduce((sum, i) => sum + i.lineTotal, 0);
  // Reliquat = livraison, ou remise (volume / code promo) quand il est négatif.
  const shipping = data.totalAmount - subtotal;

  const totals = splitTtc(data.totalAmount, vatRate);
  doc.setFontSize(9.5);
  doc.text(vatRate ? 'Sous-total HT' : 'Sous-total', pageWidth - 80, y);
  doc.text(EUR(splitTtc(subtotal, vatRate).ht), pageWidth - marginX, y, { align: 'right' });
  if (Math.abs(shipping) > 0.005) {
    y += 5;
    doc.text(`${shipping < 0 ? 'Remise' : 'Livraison'}${vatRate ? ' HT' : ''}`, pageWidth - 80, y);
    doc.text(EUR(splitTtc(shipping, vatRate).ht), pageWidth - marginX, y, { align: 'right' });
  }
  if (vatRate) {
    y += 5;
    doc.text('Total HT', pageWidth - 80, y);
    doc.text(EUR(totals.ht), pageWidth - marginX, y, { align: 'right' });
    y += 5;
    doc.text(`TVA ${String(vatRate).replace('.', ',')} %`, pageWidth - 80, y);
    doc.text(EUR(totals.vat), pageWidth - marginX, y, { align: 'right' });
  }
  y += 3;
  doc.setDrawColor(0);
  doc.line(pageWidth - 80, y, pageWidth - marginX, y);
  y += 6;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(data.creditNote ? (vatRate ? 'TOTAL AVOIR TTC' : 'TOTAL AVOIR') : vatRate ? 'TOTAL TTC' : 'TOTAL', pageWidth - 80, y);
  doc.text(EUR(data.totalAmount), pageWidth - marginX, y, { align: 'right' });
  y += 12;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  if (data.creditNote) {
    const lines = [
      `Avoir émis suite à l'annulation de l'article${data.creditNote.reason ? ` (${data.creditNote.reason})` : ''}.`,
      `Montant remboursé — ${data.creditNote.refundMethod}.`,
    ];
    lines.forEach((line) => {
      const wrapped = doc.splitTextToSize(line, pageWidth - marginX * 2);
      doc.text(wrapped, marginX, y);
      y += 5 * wrapped.length;
    });
    y += 1;
  } else {
    doc.text(
      // Moyen de paiement inconnu : on ne précise rien (jamais deviné).
      data.paid === false
        ? data.paymentMethod ? `Facture à régler par ${data.paymentMethod} à réception.` : 'Facture à régler à réception.'
        : data.paymentMethod ? `Facture acquittée — paiement par ${data.paymentMethod}.` : 'Facture acquittée.',
      marginX,
      y
    );
    y += 6;
  }

  // Mention légale de TVA : franchise en base (art. 293 B) tant que le
  // document est antérieur à la bascule (0280) ; ensuite aucune mention de
  // franchise. Une rectificative rappelle le document qu'elle corrige.
  doc.setFontSize(8);
  doc.setTextColor(120);
  if (data.rectification?.reason) {
    const line = `Facture rectificative de la facture n° ${data.rectification.originalNumber} du ${dateStr(data.rectification.originalIssuedAt)} — ${data.rectification.reason}`;
    const wrapped = doc.splitTextToSize(line, pageWidth - marginX * 2);
    doc.text(wrapped, marginX, y);
    y += 4 * wrapped.length + 1;
  }
  const mention = data.rectification && !data.rectification.reason
    ? `Ce document rectifie le n° ${data.rectification.originalNumber} du ${dateStr(data.rectification.originalIssuedAt)}, émis à tort avec la mention « ${FRANCHISE_MENTION} » : montant TTC inchangé, TVA ${String(vatRate).replace('.', ',')} % incluse.`
    : vatRate
      ? null
      : 'TVA non applicable, article 293 B du Code Général des Impôts (franchise en base de TVA).';
  if (mention) doc.text(doc.splitTextToSize(mention, pageWidth - marginX * 2), marginX, y);
  doc.setTextColor(0);
};

/** N° de TVA intracom de la société lu dans vat_settings (0280) si absent. */
const withVatNumber = async (data: InvoiceData): Promise<InvoiceData> =>
  data.vatNumber !== undefined ? data : { ...data, vatNumber: (await fetchVatSettings())?.vat_number ?? null };

/** Génère et télécharge le PDF d'UNE facture — jsPDF chargé en dynamique
 * pour ne pas alourdir le bundle principal (déjà une dépendance de ce repo,
 * voir ProductLabel.tsx). */
export const generateInvoicePdf = async (data: InvoiceData): Promise<void> => {
  const { jsPDF } = await importOrReload(() => import('jspdf'));
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  drawInvoicePage(doc, await withVatNumber(data));
  // Le numéro séquentiel (obligatoire, art. 242 nonies A du CGI) reste
  // affiché SUR le PDF, mais n'a pas à apparaître dans le nom du fichier :
  // un client qui télécharge sa facture ne doit pas voir, rien qu'en
  // regardant son dossier Téléchargements, combien de factures ont déjà été
  // émises au total (référence à la commande uniquement, pas au rang global).
  doc.save(`OZE-Paris_${data.creditNote ? 'Avoir' : 'Facture'}_${data.orderNumber}.pdf`);
};

/** Même PDF que generateInvoicePdf, rendu en Blob sans téléchargement
 * (facture affichée et envoyée par email depuis l'assistant SAV). */
export const renderInvoicePdfBlob = async (data: InvoiceData): Promise<{ blob: Blob; filename: string }> => {
  const { jsPDF } = await importOrReload(() => import('jspdf'));
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  drawInvoicePage(doc, await withVatNumber(data));
  return {
    blob: doc.output('blob'),
    filename: `OZE-Paris_${data.creditNote ? 'Avoir' : 'Facture'}_${data.orderNumber}.pdf`,
  };
};

/**
 * "Export groupé des factures du mois" — un unique PDF multi-pages (une
 * facture par page), pas une archive ZIP : aucune bibliothèque de gestion de
 * ZIP (jszip ou équivalent) n'existe dans ce repo, et le résultat (un seul
 * fichier téléchargeable, imprimable tel quel) rend le même service pour un
 * usage comptable sans ajouter de dépendance.
 */
export const generateInvoicesBulkPdf = async (invoices: InvoiceData[], filename: string): Promise<void> => {
  const { jsPDF } = await importOrReload(() => import('jspdf'));
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const settings = await fetchVatSettings();
  invoices.forEach((data, index) => {
    if (index > 0) doc.addPage();
    drawInvoicePage(doc, { ...data, vatNumber: data.vatNumber ?? settings?.vat_number ?? null });
  });
  doc.save(filename);
};
