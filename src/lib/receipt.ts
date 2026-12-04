// Receipts for desk sales. Australian Consumer Law: a receipt must show the supplier's name and ABN,
// the date, what was bought and the price. Must be given for sales of $75 or more, and on request for less.
// Not GST-registered: never call it a tax invoice or show GST. Not a DGR: donations are not tax deductible.
import type { Settings } from './defaults';
import { DEFAULTS } from './defaults';
import { money } from './money';

export type ReceiptSale = { id: number; date: string; total_cents: number; method: string; voucher_code: string | null; voucher_cents: number; cash_received_cents: number | null; change_cents: number | null };
export type ReceiptLine = { description: string; price_cents: number; qty: number; kind: string | null };

export const receiptSettings = (s: Settings) => ({ ...DEFAULTS.receipts, ...(s.receipts ?? {}) });
export const receiptNo = (s: Settings, saleId: number) => {
  const r = receiptSettings(s);
  return `${r.prefix}${String(saleId).padStart(r.digits, '0')}`;
};

/** Receipts always show the full date with the year, e.g. 23 November 2026. */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fullDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

const METHOD: Record<string, string> = { cash: 'Cash', eftpos: 'Card (EFTPOS)', voucher: 'Gift voucher', mixed: 'Gift voucher and cash or card' };

/** Plain-text receipt, used for the email and shown on screen for the paper receipt book. */
export function receiptText(s: Settings, sale: ReceiptSale, lines: ReceiptLine[]): { title: string; rows: string[] } {
  const r = receiptSettings(s);
  const taxInvoice = r.gst_registered && sale.total_cents > 8250;
  const rows: string[] = [];
  rows.push(s.gallery.organisation + (s.gallery.name && s.gallery.name !== s.gallery.organisation ? ` (${s.gallery.name})` : ''));
  if (r.abn) rows.push(`ABN ${r.abn}`);
  if (s.gallery.address) rows.push(s.gallery.address);
  rows.push('');
  rows.push(`${taxInvoice ? 'Tax invoice' : 'Receipt'} ${receiptNo(s, sale.id)}`);
  rows.push(`Date: ${fullDate(sale.date)}`);
  rows.push('');
  for (const l of lines) rows.push(`${l.description}${l.qty > 1 ? ` x ${l.qty}` : ''}: ${money(l.price_cents * l.qty)}`);
  rows.push('');
  rows.push(`Total: ${money(sale.total_cents)}`);
  if (taxInvoice) rows.push(`Total price includes GST of ${money(Math.round(sale.total_cents / 11))}`);
  if (sale.voucher_code && sale.voucher_cents) rows.push(`Gift voucher ${sale.voucher_code}: ${money(sale.voucher_cents)}`);
  rows.push(`Paid by: ${METHOD[sale.method] ?? sale.method}`);
  const donations = lines.filter((l) => l.kind === 'donation');
  if (donations.length) {
    rows.push('');
    rows.push(r.dgr
      ? `Gift: ${money(donations.reduce((t, l) => t + l.price_cents * l.qty, 0))} is a gift to ${s.gallery.organisation}, a Deductible Gift Recipient.`
      : 'Donations are not tax deductible.');
  }
  if (r.footer) { rows.push(''); rows.push(r.footer); }
  return { title: `${taxInvoice ? 'Tax invoice' : 'Receipt'} ${receiptNo(s, sale.id)} from ${s.gallery.name}`, rows };
}
