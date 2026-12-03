/** Exact token amounts. Pure: no I/O, so any module (and any test) can use it as is. */

/** A token amount in its smallest unit: every Stellar asset has 7 decimal places. String math, so no float drift. */
export function toStroops(amount: string | number): bigint {
  const [whole, frac = ''] = String(amount).split('.');
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(frac) || frac.length > 7) {
    throw new Error(`Invalid amount: ${amount}`);
  }
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0') || '0');
}

/** The inverse of toStroops, as Horizon writes amounts ("12.5000000"). */
export function fromStroops(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, '0');
  return `${whole}.${frac}`;
}

/** Adds amounts exactly: each is rounded to the 7 places Stellar holds, then summed as whole stroops. Not a float sum. */
export function sumAmounts(amounts: Array<string | number>): number {
  return Number(fromStroops(amounts.reduce<bigint>((sum, a) => sum + toStroops(Number(a).toFixed(7)), 0n)));
}

/** An amount as the plain decimal text Stellar takes. String(1e-7) is "1e-7", which Horizon rejects. */
export function formatAmount(amount: number): string {
  return amount.toFixed(7);
}
