// OCPI's values: the scalar types that need more than a plain string or
// number, and JSON read and written without losing numbers.
// scripts/generate.ts gives the schemas CiString, PartyId, URL, DateTime and
// Decimal these types in the generated types.
//
// JSON.parse turns 18.000 into 18 and rounds long decimals. Node 22 passes
// each number's original text to the reviver, so parse() keeps every number
// with a fraction or an exponent as a RawNumber, and every other number as a
// plain number. Reading a value as an OCPI object (src/core/versions.ts) then
// turns each RawNumber in an OCPI number field into a Decimal. Writing needs
// nothing special: Decimal and RawNumber write their exact text.

declare const brand: unique symbol;

/** A string that TypeScript treats as its own type. At runtime it is a plain string. */
type Branded<T, Name extends string> = T & { readonly [brand]: Name };

/** OCPI's CiString: a case-insensitive string of printable ASCII. */
export type CiString = Branded<string, "CiString">;

export const CiString = {
  /** Marks a string as a CiString. Its rules are checked by validation, not here. */
  of(value: string): CiString {
    return value as CiString;
  },
  /** Compares two CiStrings the way OCPI does: without regard to case. */
  equals(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
  },
};

/** OCPI's URL type: at most 255 characters. Named UrlString because URL is JavaScript's own class. */
export type UrlString = Branded<string, "URL">;

export const UrlString = {
  /** Marks a string as a URL. Its rules are checked by validation, not here. */
  of(value: string): UrlString {
    return value as UrlString;
  },
};

/**
 * OCPI's DateTime: RFC 3339 in UTC, at most 25 characters. A missing time zone
 * designator means UTC. The text is kept exactly as received.
 */
export type DateTime = Branded<string, "DateTime">;

export const DateTime = {
  /** Marks a string as a DateTime. Its rules are checked by validation, not here. */
  of(value: string): DateTime {
    return value as DateTime;
  },
  /** The DateTime of a moment, the way OCPI wants it: UTC, with Z, to the millisecond. */
  from(date: Date): DateTime {
    return date.toISOString() as DateTime;
  },
  /** The DateTime of the current moment. */
  now(): DateTime {
    return new Date().toISOString() as DateTime;
  },
  /** The moment a DateTime stands for. A missing Z means UTC. */
  toDate(value: string): Date {
    return new Date(value.endsWith("Z") ? value : `${value}Z`);
  },
};

const JSON_NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;

// JSON.rawJSON (Node 22) is not in TypeScript's library yet.
const json = JSON as unknown as { rawJSON: (text: string) => unknown };

/**
 * OCPI's number type, kept exact: its text is never read into a floating-point
 * number, so 18.000 stays 18.000 when it is received and when it is sent.
 */
export class Decimal {
  /** Not #text, which hides from everything outside: two Decimals would be equal to any test library, and a log would show nothing. */
  private readonly text: string;

  private constructor(text: string) {
    this.text = text;
  }

  /** A Decimal from its text ("18.000") or from a number (18). */
  static of(value: string | number): Decimal {
    const text = typeof value === "number" ? String(value) : value;
    if (!JSON_NUMBER.test(text)) {
      throw new RangeError(`not a JSON number: ${text}`);
    }
    return new Decimal(text);
  }

  /** The exact text, as received or given. */
  toString(): string {
    return this.text;
  }

  /** The value as a JavaScript number. This can lose precision: use it to show or compare a value, not for sums. */
  toNumber(): number {
    return Number(this.text);
  }

  /** Lets JSON.stringify write the exact text as a JSON number. */
  toJSON(): unknown {
    return json.rawJSON(this.text);
  }
}

/** A number from parsed JSON with a fraction or an exponent, kept as its exact text. */
class RawNumber {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }

  /** Lets JSON.stringify write the exact text as a JSON number. */
  toJSON(): unknown {
    return json.rawJSON(this.text);
  }
}

type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
const parseWithSource = JSON.parse as (text: string, reviver: Reviver) => unknown;

/**
 * Parses JSON. A number with a fraction or an exponent, or an integer too large
 * to be exact, becomes a RawNumber; any other number a plain number.
 */
export function parse(text: string): unknown {
  return parseWithSource(text, (_key, value, context) => {
    if (typeof value !== "number") return value;
    const source = context?.source ?? String(value);
    return /[.eE]/.test(source) || !Number.isSafeInteger(value) ? new RawNumber(source) : value;
  });
}

/** Replaces RawNumbers with plain numbers, everywhere in a value; anything else is kept. */
export function plain(value: unknown): unknown {
  if (value instanceof RawNumber) {
    return Number(value.text);
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

/** A plain object: not an array, a RawNumber, or a class instance such as Decimal. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** A number read with its exact text (parse) becomes a Decimal, and so does a plain number. */
export function toDecimal(value: unknown): unknown {
  if (value instanceof RawNumber) return Decimal.of(value.text);
  if (typeof value === "number") return Decimal.of(value);
  // A Decimal already, or not a number: left as it came, for validation to report.
  return value;
}
