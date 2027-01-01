import { describe, it, expect } from 'vitest';
import { toCsv } from '../../src/routes/committee';

describe('CSV', () => {
  it('writes CSV safely', () => {
    expect(toCsv([{ a: 'x,y', b: 'he said "hi"', c: null }])).toBe('a,b,c\n"x,y","he said ""hi""",');
  });
  it('CSV marks formulas as text', () => {
    expect(toCsv([{ name: '=HYPERLINK("x")', n: -5 }])).toContain(`"'=HYPERLINK(""x"")"`);
    expect(toCsv([{ name: '=1+1', n: -5 }]).split('\n')[1]).toBe("'=1+1,-5");
  });
});
