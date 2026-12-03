import { describe, it, expect } from 'vitest';
import { formatAmount, fromStroops, sumAmounts, toStroops } from '../lib/amounts.js';

describe('exact token amounts', () => {
  it('converts to and from the 7-decimal smallest unit without float drift', () => {
    expect(toStroops('0.1')).toBe(1_000_000n);
    expect(toStroops(25.5)).toBe(255_000_000n);
    expect(toStroops('0.0000001')).toBe(1n);
    expect(fromStroops(toStroops('0.1') + toStroops('0.2'))).toBe('0.3000000'); // 0.1 + 0.2 is exactly 0.3 here
    expect(fromStroops(355_000_000n)).toBe('35.5000000');
  });

  it('refuses what is not a plain non-negative amount with at most 7 decimals', () => {
    for (const bad of ['1.00000001', '-1', 'abc', '1e-7', '']) {
      expect(() => toStroops(bad), bad).toThrow();
    }
  });
});

describe('summing and writing amounts', () => {
  it('adds without float drift, whether amounts are numbers or strings', () => {
    expect(0.1 + 0.2).not.toBe(0.3); // the float sum this replaces
    expect(sumAmounts([0.1, 0.2])).toBe(0.3);
    expect(sumAmounts(['0.1000000', 0.2, '0.0000001'])).toBe(0.3000001);
    expect(sumAmounts([])).toBe(0);
  });

  it('rounds each amount to the 7 places Stellar holds before adding', () => {
    expect(sumAmounts([0.123456789, 0.000000001])).toBe(0.1234568);
  });

  it('writes plain decimal text, never exponent notation', () => {
    expect(String(1e-7)).toBe('1e-7'); // what String() gave Horizon
    expect(formatAmount(1e-7)).toBe('0.0000001');
    expect(formatAmount(12.5)).toBe('12.5000000');
  });
});
