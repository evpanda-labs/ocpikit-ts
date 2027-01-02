// Exact numbers for the cost calculation: a fraction of two whole numbers of
// any size (BigInt). A price times a volume, a tax rate and every sum stay
// exact, so a number is rounded only where src/pricing says, and once.

const JSON_NUMBER = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;

/**
 * How far parse moves a number's point: its exponent less its decimal places
 * is from -RANGE to RANGE. Beyond, the number is out of range: JSON writes
 * 2e-1000000 in ten characters, which validation reads as 0, while its exact
 * value would take a million digits to work with.
 */
export const RANGE = 1000;

/**
 * The greatest common divisor, by Euclid's algorithm. Its loop ends: y gets
 * smaller at every step, and Lamé's theorem bounds the steps to five for each
 * decimal digit of the smaller number, so 5,000 steps for a number of 1,000
 * digits. How many digits a number has is bounded by the JSON it was read
 * from and by RANGE.
 */
function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

/** An exact rational number, always reduced, with a positive denominator. */
export class Fraction {
  readonly n: bigint;
  readonly d: bigint;

  private constructor(n: bigint, d: bigint) {
    const sign = d < 0n ? -1n : 1n;
    const common = gcd(n, d) || 1n;
    this.n = (sign * n) / common;
    this.d = (sign * d) / common;
  }

  static readonly ZERO = new Fraction(0n, 1n);
  static readonly ONE = new Fraction(1n, 1n);

  /** n/d, from whole numbers. d must not be 0. */
  static of(n: bigint | number, d: bigint | number = 1n): Fraction {
    const denominator = BigInt(d);
    if (denominator === 0n) throw new RangeError("division by zero");
    return new Fraction(BigInt(n), denominator);
  }

  /** The exact value of a JSON number's text: "0.25", "-1.5e-3". Throws a RangeError for a number out of RANGE. */
  static parse(text: string): Fraction {
    const m = JSON_NUMBER.exec(text);
    if (!m) throw new RangeError(`not a JSON number: ${text}`);
    const [, sign = "", whole = "0", fraction = "", exponent = "0"] = m;
    // Without the zeros in front, which can be many when the exponent moves the point back.
    const significant = `${whole}${fraction}`.replace(/^0+/, "");
    if (significant === "") return Fraction.ZERO;
    // A JavaScript number first, so that an exponent of many digits is out of range at once.
    const shift = Number(exponent) - fraction.length;
    if (!(Math.abs(shift) <= RANGE)) throw new RangeError(`out of range: more than ${RANGE} decimal places, or more than ${RANGE} zeros at its end`);
    const digits = BigInt(`${sign}${significant}`);
    const power = BigInt(shift);
    return power >= 0n ? new Fraction(digits * 10n ** power, 1n) : new Fraction(digits, 10n ** -power);
  }

  plus(o: Fraction): Fraction {
    return new Fraction(this.n * o.d + o.n * this.d, this.d * o.d);
  }

  minus(o: Fraction): Fraction {
    return new Fraction(this.n * o.d - o.n * this.d, this.d * o.d);
  }

  times(o: Fraction): Fraction {
    return new Fraction(this.n * o.n, this.d * o.d);
  }

  /** This divided by o, which must not be 0. */
  over(o: Fraction): Fraction {
    if (o.n === 0n) throw new RangeError("division by zero");
    return new Fraction(this.n * o.d, this.d * o.n);
  }

  /** -1, 0 or 1. */
  sign(): number {
    return this.n === 0n ? 0 : this.n < 0n ? -1 : 1;
  }

  /** Negative when this is less than o, 0 when equal, positive when greater. */
  compare(o: Fraction): number {
    const a = this.n * o.d;
    const b = o.n * this.d;
    return a === b ? 0 : a < b ? -1 : 1;
  }

  equals(o: Fraction): boolean {
    return this.n === o.n && this.d === o.d;
  }

  /** The smallest whole number at or above this. */
  ceil(): bigint {
    const q = this.n / this.d; // BigInt division truncates towards zero
    return this.n > 0n && q * this.d !== this.n ? q + 1n : q;
  }

  /** Rounded to places decimals, half away from zero. */
  round(places: number): Fraction {
    const scale = 10n ** BigInt(places);
    const scaled = this.n * scale;
    const magnitude = scaled < 0n ? -scaled : scaled;
    let q = magnitude / this.d;
    if (2n * (magnitude % this.d) >= this.d) q += 1n;
    return new Fraction(scaled < 0n ? -q : q, scale);
  }

  /** The decimal text, rounded to exactly places decimals: "7.00". */
  toFixed(places: number): string {
    const r = this.round(places);
    const scaled = (r.n * 10n ** BigInt(places)) / r.d;
    const negative = scaled < 0n;
    const digits = (negative ? -scaled : scaled).toString().padStart(places + 1, "0");
    const whole = digits.slice(0, digits.length - places);
    const fraction = digits.slice(digits.length - places);
    return `${negative ? "-" : ""}${whole}${places > 0 ? `.${fraction}` : ""}`;
  }

  /** The decimal text, rounded to at most places decimals, without zeros at the end: "0.6667", "20". */
  toShort(places: number): string {
    const fixed = this.toFixed(places);
    return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
  }

  /** A JavaScript number, close to the exact value: for times in milliseconds, never for money. */
  toNumber(): number {
    return Number(this.n) / Number(this.d);
  }
}
