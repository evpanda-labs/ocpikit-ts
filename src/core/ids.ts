// The two ids with a format of their own: the EVSE id and the contract id
// (eMA ID). The format is the one of "E-mobility ID-codes: the purpose of IDs,
// ID usage and ID format" (version 2023), which OCPI 2.3.0 names for evse_id
// and contract_id; OCPI 2.2.1 names its predecessor, eMI3 V1.0, which has the
// same format for these two ids. The format is the same in both versions.
//
// The first five characters (the country code and the operator or provider id)
// are issued by the country's ID registration office; the instance is the
// CPO's or the eMSP's own. The operator id is usually the OCPI party_id, but
// OCPI allows the two to differ (Credentials).

import { randomInt } from "node:crypto";

const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** What evseId makes an EVSE id of. */
export interface EvseIdOptions {
  /** Two letters (ISO 3166-1 alpha-2), as registered with the operator id. */
  countryCode: string;
  /** Three letters or digits: the operator id issued by the ID registration office, usually your OCPI party_id. */
  partyId: string;
  /** E for an EVSE when left out, P for a charging pool, S for a charging station. */
  type?: "E" | "P" | "S" | undefined;
  /** Your own part, after the type: 1 to 30 letters or digits. Random, 10 characters, when left out. */
  instance?: string | undefined;
  /** Writes the separator *: true when left out. */
  separator?: boolean | undefined;
}

/** What contractId makes a contract id of. */
export interface ContractIdOptions {
  /** Two letters (ISO 3166-1 alpha-2), as registered with the provider id. */
  countryCode: string;
  /** Three letters or digits: the provider id issued by the ID registration office, usually your OCPI party_id. */
  partyId: string;
  /** Your own part, after the type C: exactly 8 letters or digits. Random when left out. */
  instance?: string | undefined;
  /** Writes the check digit, which ocpikit computes: true when left out. */
  checkDigit?: boolean | undefined;
  /** Writes the separator -: true when left out. */
  separator?: boolean | undefined;
}

/** Random upper-case letters and digits, each drawn evenly. */
function random(length: number): string {
  let text = "";
  for (let i = 0; i < length; i++) {
    text += ALPHANUMERIC[randomInt(ALPHANUMERIC.length)];
  }
  return text;
}

/** A part in upper case, or a TypeError that names it, says what it must be, and shows what it is. */
function part(name: string, value: unknown, pattern: RegExp, what: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`${name} must be ${what}: got ${typeof value}`);
  }
  if (!pattern.test(value)) {
    throw new TypeError(`${name} must be ${what}: got ${JSON.stringify(value)}, ${value.length} characters`);
  }
  return value.toUpperCase();
}

/** An option that is true or false, or left out. */
function flag(name: string, value: unknown): void {
  if (value !== undefined && typeof value !== "boolean") throw new TypeError(`${name} must be true or false: got ${typeof value}`);
}

/**
 * Makes an EVSE id: NL*TNM*E1234. When the instance is left out it is
 * random: ocpikit keeps no store of ids, so check that yours is not in use.
 */
export function evseId(options: EvseIdOptions): string {
  const country = part("countryCode", options.countryCode, /^[A-Za-z]{2}$/, "two letters");
  const party = part("partyId", options.partyId, /^[A-Za-z0-9]{3}$/, "three letters or digits");
  const type = options.type ?? "E";
  if (type !== "E" && type !== "P" && type !== "S") {
    throw new TypeError(`type must be E, P or S: got ${JSON.stringify(type)}`);
  }
  const instance = options.instance === undefined ? random(10) : part("instance", options.instance, /^[A-Za-z0-9]{1,30}$/, "1 to 30 letters or digits");
  flag("separator", options.separator);
  return options.separator === false ? `${country}${party}${type}${instance}` : `${country}*${party}*${type}${instance}`;
}

/**
 * Makes a contract id (eMA ID) with its check digit: NL-TST-C12345678-S. When
 * the instance is left out it is random: ocpikit keeps no store of ids, so
 * check that yours is not in use.
 */
export function contractId(options: ContractIdOptions): string {
  const country = part("countryCode", options.countryCode, /^[A-Za-z]{2}$/, "two letters");
  const party = part("partyId", options.partyId, /^[A-Za-z0-9]{3}$/, "three letters or digits");
  const instance = options.instance === undefined ? random(8) : part("instance", options.instance, /^[A-Za-z0-9]{8}$/, "exactly 8 letters or digits");
  flag("checkDigit", options.checkDigit);
  flag("separator", options.separator);
  const digit = options.checkDigit === false ? "" : checkDigit(`${country}${party}C${instance}`);
  if (options.separator === false) {
    return `${country}${party}C${instance}${digit}`;
  }
  return `${country}-${party}-C${instance}${digit && `-${digit}`}`;
}

// The check digit of a contract id, as Annex 1 of the format document gives it
// (after Chen, Niemenmaa and Vinck, 2013). Each character a, from 0 to 35 in
// 0-9A-Z, is split as a = 9q + r: q a pair of bits (Z2 x Z2), r a pair of
// digits from 0 to 2 (Z3 x Z3). The check digit, the 15th character, makes both
// sums zero: q1 P1 + q2 P1^2 + ... + q15 P1^15 over Z2, and the same with r
// and P2 over Z3.

type Pair = readonly [number, number];
type Matrix = readonly [Pair, Pair];

const P1: Matrix = [
  [0, 1],
  [1, 1],
];
const P2: Matrix = [
  [0, 1],
  [1, 2],
];

/** A row vector times a matrix, modulo m. */
function times(v: Pair, m: Matrix, modulo: number): Pair {
  return [(v[0] * m[0][0] + v[1] * m[1][0]) % modulo, (v[0] * m[0][1] + v[1] * m[1][1]) % modulo];
}

/** The product of two matrices, modulo m. */
function product(a: Matrix, b: Matrix, modulo: number): Matrix {
  return [times(a[0], b, modulo), times(a[1], b, modulo)];
}

/** The sum of two vectors, modulo m. */
function plus(a: Pair, b: Pair, modulo: number): Pair {
  return [(a[0] + b[0]) % modulo, (a[1] + b[1]) % modulo];
}

/** A character's q and r. */
function split(char: string): { q: Pair; r: Pair } {
  const a = ALPHANUMERIC.indexOf(char);
  const q = Math.floor(a / 9);
  const r = a % 9;
  return { q: [q >> 1, q & 1], r: [Math.floor(r / 3), r % 3] };
}

/** The check digit of the first 14 characters of a contract id: upper case, without separators. */
export function checkDigit(first: string): string {
  let sum1: Pair = [0, 0];
  let sum2: Pair = [0, 0];
  let power1 = P1;
  let power2 = P2;
  for (const char of first) {
    const { q, r } = split(char);
    sum1 = plus(sum1, times(q, power1, 2), 2);
    sum2 = plus(sum2, times(r, power2, 3), 3);
    power1 = product(power1, P1, 2);
    power2 = product(power2, P2, 3);
  }
  for (const candidate of ALPHANUMERIC) {
    const { q, r } = split(candidate);
    const last1 = plus(sum1, times(q, power1, 2), 2);
    const last2 = plus(sum2, times(r, power2, 3), 3);
    if (last1[0] === 0 && last1[1] === 0 && last2[0] === 0 && last2[1] === 0) {
      return candidate;
    }
  }
  throw new Error("a contract id has no check digit: this cannot happen");
}
