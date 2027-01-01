import { describe, it, expect } from 'vitest';
import { areasFor } from '../../src/views/ui';
import { permissionsOf } from '../../src/lib/auth';
import { sessionSecret } from '../../src/lib/crypto';
import { DEFAULTS } from '../../src/lib/defaults';

describe('areas for people with more than one role', () => {
  const person = (roles: string[]) => ({ id: 1, name: 'A', email: null, phone: null, roles, active: 1, inducted: 1, tips_hidden: [] });
  it('volunteer, artist and committee get all three, in order', () => {
    expect(areasFor(permissionsOf(person(['artist', 'committee', 'volunteer']), DEFAULTS as any))).toEqual(['volunteer', 'artist', 'committee']);
  });
  it('an artist only has one area', () => {
    expect(areasFor(permissionsOf(person(['artist']), DEFAULTS as any))).toEqual(['artist']);
  });
});

describe('sessionSecret', () => {
  it('never falls back outside demo mode', () => {
    expect(sessionSecret({ SESSION_SECRET: 'abc' })).toBe('abc');
    expect(sessionSecret({ DEMO_MODE: 'true' })).toBe('dev-secret');
    expect(() => sessionSecret({})).toThrow();
    expect(() => sessionSecret({ DEMO_MODE: 'false' })).toThrow();
  });
});
