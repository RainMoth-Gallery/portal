import { describe, it, expect } from 'vitest';
import { receiptText, receiptNo } from '../../src/lib/receipt';
import { formatCode } from '../../src/lib/numbers';
import { DEFAULTS } from '../../src/lib/defaults';

describe('receipts', () => {
  const sale = { id: 42, date: '2026-11-23', total_cents: 9000, method: 'cash', voucher_code: null, voucher_cents: 0, cash_received_cents: 10000, change_cents: 1000 };
  const lines = [{ description: 'Bowl', price_cents: 8000, qty: 1, kind: 'custom' }, { description: 'Donation', price_cents: 1000, qty: 1, kind: 'donation' }];
  it('is a plain receipt when not registered for GST, with full date and ABN', () => {
    const s = { ...DEFAULTS, receipts: { ...DEFAULTS.receipts, abn: '12 345 678 901' } };
    const t = receiptText(s, sale, lines).rows.join('\n');
    expect(receiptNo(s, 42)).toBe('R-00042');
    expect(t).toContain('Receipt R-00042');
    expect(t).toContain('ABN 12 345 678 901');
    expect(t).toContain('23 November 2026');
    expect(t).not.toMatch(/GST|Tax invoice/);
    expect(t).toContain('Donations are not tax deductible.');
  });
  it('becomes a tax invoice over $82.50 only when GST-registered, and a gift receipt when a DGR', () => {
    const s = { ...DEFAULTS, receipts: { ...DEFAULTS.receipts, gst_registered: true, dgr: true } };
    const t = receiptText(s, sale, lines).rows.join('\n');
    expect(t).toContain('Tax invoice R-00042');
    expect(t).toContain('includes GST of $8.18');
    expect(t).toContain('is a gift to');
  });
});

describe('item numbers', () => {
  it('formats from settings', () => {
    expect(formatCode('RM-', 4, 42)).toBe('RM-0042');
    expect(formatCode('', 3, 7)).toBe('007');
    expect(formatCode('GV-', 2, 123)).toBe('GV-123');
  });
});
