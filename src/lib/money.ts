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
  if (cents === null || cents === undefined) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-AU')}.${String(abs % 100).padStart(2, '0')}`;
}

/** Likely notes a customer hands over for a total: exact, then the next round amounts. */
export function likelyTendered(totalCents: number): number[] {
  // The exact amount, then what people really hand over: the total rounded up to the next
  // $5, $10, $20, $50 or $100 (Australian notes). At most 4, so they fit on one line.
  // e.g. $85 → $85, $90, $100 · $12.30 → $12.30, $15, $20, $50 · $47 → $47, $50, $60, $100
  const out = new Set<number>([totalCents]);
  for (const step of [500, 1000, 2000, 5000, 10000]) {
    const v = Math.ceil(totalCents / step) * step;
    if (v > totalCents) out.add(v);
  }
  return [...out].sort((a, b) => a - b).slice(0, 4);
}

/**
 * A typed amount of cash far more than the sale needs ($900 for $862): ask before working out the change.
 * The note buttons above never ask.
 */
export function unusualCash(dueCents: number, givenCents: number): boolean {
  if (givenCents <= dueCents || likelyTendered(dueCents).includes(givenCents)) return false;
  return givenCents >= 50000 || givenCents - dueCents >= 10000;
}

/** Artist share of a sale after commission. */
export function artistShare(priceCents: number, commissionPct: number): number {
  return Math.round(priceCents * (1 - commissionPct / 100));
}
