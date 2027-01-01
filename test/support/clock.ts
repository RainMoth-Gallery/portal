import { beforeEach, afterEach, vi } from 'vitest';

/** Sets today's date for every test in the file. Only Date is faked, so timers still run. */
export function freezeDate(at: string) {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(at)); });
  afterEach(() => { vi.useRealTimers(); });
}
