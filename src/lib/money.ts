/** Parse "12.50", "$12.5", "12" into cents. Returns null for empty or invalid input. */
export function toCents(input: unknown): number | null {
  if (input === null || input === undefined) return null;
  const s = String(input).replace(/[$,\s]/g, '');
  if (s === '') return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const sign = whole.startsWith('-') ? -1 : 1;
  return sign * (Math.abs(Number(whole)) * 100 + Number(frac.padEnd(2, '0')));
}

export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-AU')}.${String(abs % 100).padStart(2, '0')}`;
}

/** Likely notes a customer hands over for a total: exact, then the next round amounts. */
export function likelyTendered(totalCents: number): number[] {
  const out = new Set<number>([totalCents]);
  for (const step of [500, 1000, 2000, 5000, 10000]) {
    const v = Math.ceil(totalCents / step) * step;
    if (v > totalCents) out.add(v);
  }
  out.add(Math.max(20000, Math.ceil(totalCents / 10000) * 10000 + 10000));
  return [...out].sort((a, b) => a - b).slice(0, 6);
}

/** Artist share of a sale after commission. */
export function artistShare(priceCents: number, commissionPct: number): number {
  return Math.round(priceCents * (1 - commissionPct / 100));
}
