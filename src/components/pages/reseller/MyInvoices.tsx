import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, FileText, Loader2, ExternalLink, FileDown } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { useResellerAuth } from '../../../hooks/useResellerAuth';
import { useMyB2BOrders, MyB2BOrder } from '../../../hooks/useMyB2BOrders';
import { useInvoices, useAdvanceInvoices, CREDIT_NOTE_SELECT, CreditNoteRow, downloadCreditNote } from '../../../hooks/useInvoices';
import { buildInvoiceItems } from '../../../utils/generateInvoicePdf';

/**
 * « Mes factures » (espace pro) : toutes les factures du membre connecté —
 * commandes, factures d'avance et factures de pièces du sourcing sur mesure
 * (0196/0220/0325) — et ses avoirs (0232). Lecture via la RLS (profile_id =
 * auth.uid()) : chaque sous-compte voit SES factures, comme sur « Mes commandes ».
 * Une commande payée sans facture encore générée garde le même bouton que
 * « Mes commandes » (génération au clic, jamais en masse à l'ouverture).
 */

interface InvoiceRow {
  id: string;
  invoice_number: string;
  qonto_invoice_number: string | null;
  issued_at: string;
  total_amount: number;
  kind: 'order' | 'advance' | 'service';
  transmission_status: string | null;
  pdf_url: string | null;
  order_id: string | null;
  sourcing_item_lines?: unknown[] | null;
  merged_into_invoice_id: string | null;
  service_label?: string | null;
  sourcing_mission: { reference: string | null; title: string | null } | null;
  order: { order_number: string } | null;
}

type Line =
  | { type: 'invoice'; date: string; invoice: InvoiceRow }
  | { type: 'pending'; date: string; order: MyB2BOrder }
  | { type: 'credit'; date: string; credit: CreditNoteRow };

const eur = (n: number) => n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });

const isPaidOrder = (o: MyB2BOrder) =>
  ['paid', 'succeeded'].includes(o.payment_status) || ['confirmed', 'shipped', 'delivered'].includes(o.status);

const subject = (inv: InvoiceRow) => {
  const mission = [inv.sourcing_mission?.reference, inv.sourcing_mission?.title].filter(Boolean).join(' — ');
  if (inv.kind === 'advance') {
    const n = Array.isArray(inv.sourcing_item_lines) ? inv.sourcing_item_lines.length : 0;
    return n > 0
      ? `Sourcing sur mesure — ${n} pièce${n > 1 ? 's' : ''}${mission ? ` (${mission})` : ''}`
      : `Avance — Sourcing sur mesure${mission ? ` (${mission})` : ''}`;
  }
  if (inv.kind === 'service') return inv.service_label || 'Prestation';
  return inv.order?.order_number ? `Commande ${inv.order.order_number}` : 'Commande';
};

const StatusBadge: React.FC<{ inv: InvoiceRow }> = ({ inv }) => {
  // Une facture de commande est émise sur une commande déjà réglée.
  const paid = inv.kind !== 'advance' || inv.transmission_status === 'paid';
  if (inv.transmission_status === 'cancelled') {
    return <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">Annulée</span>;
  }
  return paid ? (
    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Payée</span>
  ) : (
    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">À régler</span>
  );
};

interface MyInvoicesProps {
  onGoToProfile?: () => void;
}

export const MyInvoices: React.FC<MyInvoicesProps> = ({ onGoToProfile }) => {
  const { isReseller, profile } = useResellerAuth();
  const { orders, loading: ordersLoading } = useMyB2BOrders(isReseller, profile?.id);
  const { downloadInvoice, downloadingOrderId, downloadError } = useInvoices();
  const { download: downloadAdvance } = useAdvanceInvoices(null);
  const [allInvoices, setAllInvoices] = useState<InvoiceRow[]>([]);
  const [credits, setCredits] = useState<CreditNoteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!profile?.id) return;
    setLoading(true);
    setError(null);
    const [inv, cn] = await Promise.all([
      supabase
        .from('invoices')
        .select('*, sourcing_mission:b2b_sourcing_missions(reference, title), order:orders(order_number)')
        .eq('profile_id', profile.id)
        .order('issued_at', { ascending: false }),
      supabase.from('credit_notes').select(CREDIT_NOTE_SELECT).eq('profile_id', profile.id).order('issued_at', { ascending: false }),
    ]);
    if (inv.error) setError(inv.error.message);
    setAllInvoices((inv.data || []) as unknown as InvoiceRow[]);
    setCredits(cn.error ? [] : ((cn.data || []) as unknown as CreditNoteRow[]));
    setLoading(false);
  }, [profile?.id]);

  useEffect(() => {
    load();
  }, [load]);

  // Facture commune à plusieurs commandes (0227) : les factures fusionnées
  // ne sont pas listées, mais leurs commandes comptent comme facturées.
  const invoices = useMemo(() => allInvoices.filter((i) => !i.merged_into_invoice_id), [allInvoices]);

  const lines = useMemo<Line[]>(() => {
    const invoicedOrders = new Set(allInvoices.map((i) => i.order_id).filter(Boolean));
    const pending: Line[] = orders
      .filter((o) => isPaidOrder(o) && o.status !== 'cancelled' && !invoicedOrders.has(o.id) && Number(o.total_amount) > 0)
      .map((o) => ({ type: 'pending', date: o.created_at, order: o }));
    return [
      ...invoices.map((i): Line => ({ type: 'invoice', date: i.issued_at, invoice: i })),
      ...pending,
      ...credits.map((c): Line => ({ type: 'credit', date: c.issued_at, credit: c })),
    ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [allInvoices, invoices, orders, credits]);

  const toPay = invoices.filter((i) => i.kind === 'advance' && i.transmission_status !== 'paid' && i.transmission_status !== 'cancelled');
  const legalOk = Boolean(profile?.legal_status);

  const downloadOrder = async (order: MyB2BOrder) => {
    await downloadInvoice(
      { id: order.id, order_number: order.order_number, created_at: order.created_at, total_amount: order.total_amount },
      buildInvoiceItems(order.order_items, { amount: order.late_fee_amount, days: order.late_fee_days })
    );
    load();
  };

  const openInvoice = async (inv: InvoiceRow) => {
    if (inv.pdf_url) {
      window.open(inv.pdf_url, '_blank', 'noopener,noreferrer');
      return;
    }
    setBusyId(inv.id);
    try {
      if (inv.kind === 'advance') {
        await downloadAdvance(inv.id);
      } else if (inv.order_id) {
        const order = orders.find((o) => o.id === inv.order_id);
        if (order) await downloadOrder(order);
        else setError('Commande introuvable pour cette facture : téléchargez-la depuis « Mes commandes ».');
      } else {
        setError('PDF pas encore disponible pour cette facture : contactez-nous via « Mes demandes ».');
      }
    } finally {
      setBusyId(null);
    }
  };

  const busy = loading || ordersLoading;

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold text-gray-900">Mes factures</h1>
        <p className="text-sm text-gray-500">Vos factures de commandes et de sourcing sur mesure, et vos avoirs.</p>
      </div>

      {!legalOk && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 flex-shrink-0" /> Complétez votre statut juridique pour télécharger les factures de vos commandes.
          </span>
          {onGoToProfile && (
            <button onClick={onGoToProfile} className="font-medium underline hover:text-amber-900">
              Mon profil
            </button>
          )}
        </div>
      )}

      {toPay.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          {toPay.length === 1 ? '1 facture à régler' : `${toPay.length} factures à régler`} :{' '}
          <strong>{eur(toPay.reduce((sum, i) => sum + Number(i.total_amount), 0))}</strong>. Le règlement se fait par virement : les coordonnées
          bancaires et la référence à indiquer figurent sur la facture.
        </div>
      )}

      {(error || downloadError) && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error || downloadError}</div>
      )}

      {busy ? (
        <div className="flex justify-center p-12 text-gray-400">
          <Loader2 className="h-6 w-6 animate-spin" />
        </div>
      ) : lines.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-200 bg-white p-10 text-center">
          <FileText className="mx-auto h-8 w-8 text-gray-300" />
          <p className="mt-3 text-sm text-gray-600">Aucune facture pour l'instant.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
          <ul className="divide-y divide-gray-100">
            {lines.map((line) => {
              if (line.type === 'invoice') {
                const inv = line.invoice;
                return (
                  <li key={`i-${inv.id}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900">{subject(inv)}</p>
                      <p className="text-xs text-gray-500">
                        {inv.qonto_invoice_number || inv.invoice_number} · {day(inv.issued_at)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusBadge inv={inv} />
                      <span className="w-24 text-right text-sm font-semibold tabular-nums text-gray-900">{eur(Number(inv.total_amount))}</span>
                      <button
                        onClick={() => openInvoice(inv)}
                        disabled={busyId === inv.id || downloadingOrderId === inv.order_id || (inv.kind === 'order' && !inv.pdf_url && !legalOk)}
                        className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        title={inv.pdf_url ? 'Ouvrir la facture officielle' : 'Télécharger la facture (PDF)'}
                      >
                        {inv.pdf_url ? <ExternalLink className="h-3.5 w-3.5" /> : <FileDown className="h-3.5 w-3.5" />}
                        {busyId === inv.id || downloadingOrderId === inv.order_id ? '...' : inv.pdf_url ? 'Voir' : 'PDF'}
                      </button>
                    </div>
                  </li>
                );
              }
              if (line.type === 'pending') {
                const o = line.order;
                return (
                  <li key={`o-${o.id}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900">Commande {o.order_number}</p>
                      <p className="text-xs text-gray-500">Facture disponible au téléchargement · {day(o.created_at)}</p>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Payée</span>
                      <span className="w-24 text-right text-sm font-semibold tabular-nums text-gray-900">{eur(Number(o.total_amount))}</span>
                      <button
                        onClick={() => (legalOk ? downloadOrder(o) : onGoToProfile?.())}
                        disabled={downloadingOrderId === o.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        title={legalOk ? 'Télécharger la facture (PDF)' : 'Compléter votre profil pour débloquer la facture'}
                      >
                        <FileDown className="h-3.5 w-3.5" />
                        {downloadingOrderId === o.id ? '...' : 'PDF'}
                      </button>
                    </div>
                  </li>
                );
              }
              const c = line.credit;
              return (
                <li key={`c-${c.id}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-900">
                      Avoir{c.order?.order_number ? ` — commande ${c.order.order_number}` : ''}
                    </p>
                    <p className="text-xs text-gray-500">
                      {c.credit_note_number} · {day(c.issued_at)}
                      {c.invoice?.invoice_number ? ` · sur la facture ${c.invoice.invoice_number}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">Avoir</span>
                    <span className="w-24 text-right text-sm font-semibold tabular-nums text-gray-900">−{eur(Number(c.amount))}</span>
                    <button
                      onClick={() => downloadCreditNote(c)}
                      className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                      title="Télécharger l'avoir (PDF)"
                    >
                      <FileDown className="h-3.5 w-3.5" /> PDF
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
};
