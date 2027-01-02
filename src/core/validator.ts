// Validation of OCPI objects, in three layers, run in this order:
//   1. Fields: ajv, the standard JSON Schema validator, validates a value
//      against its schema in the version's OpenAPI document (which is JSON
//      Schema), and its errors become ocpikit's issues: a path, a rule and a
//      message. Each object inside another is validated by itself, so that the
//      logic knows which objects there are, and so that validation can stop at
//      ISSUE_LIMIT issues.
//   2. Logic: what takes more than one field to see, such as an end before its
//      start. LOGIC holds ocpikit's own checks.
//   3. A server's validators setting: checks of the same shape, which add to
//      both and override a rule of either kind by its name.
// The Validator, at the end, runs the three. The cases in test/cases/ say
// exactly which issues each input gives.
//
// What OpenAPI has no keyword for is taught to ajv here: OCPI's formats
// (a DateTime without a time zone designator is UTC), ranges on decimals
// carried as strings (x-ocpi-minimum, x-ocpi-maximum), code lists compared
// without regard to case (x-ocpi-case-insensitive), the parts of a value that
// are validated by themselves (x-ocpi-part, set here), and that a plain string
// is printable text. A field OCPI does not define is no issue: OCPI 2.3.0 says a
// payload shall not be rejected for one.

import type { ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { fullFormats } from "ajv-formats/dist/formats.js";
import type { Decimal } from "./types.ts";
import { DateTime, isRecord, parse } from "./types.ts";

/** One problem found in an object. A validator of your own makes one with Issue.of. */
export interface Issue {
  /** Where, for example evses[0].connectors[1].id. Empty for the object itself. */
  path: string;
  /** What, by its name: required, type, max_length, pattern, enum, ... ocpikit fills in the name a validator of your own stands under. */
  rule: Rule;
  /** What, in words that follow the path: "must have at most 36 characters". */
  message: string;
  /**
   * What the field holds, for a field's rule: text, a number, or true or false.
   * Text longer than 100 characters is cut, and ends in "…". There is none
   * where nothing was there, for an object or a list, and for a field that can
   * hold a token or identifies a driver's token, such as a uid or a contract_id.
   */
  value?: string | number | boolean | undefined;
  /** On a page of a list: the index in data of the object the issue is in. */
  item?: number | undefined;
}

/** Makes the issue a validator returns: where in its object, and what is wrong there. */
export const Issue = {
  of: (path: string, message: string): Issue => ({ path, rule: "", message }),
};

/** Issues in words, the first ten of them: each path and its message. whole says what an issue without a path is of. */
export function issuesText(issues: readonly Issue[], whole = "(object)"): string {
  return issues
    .slice(0, 10)
    .map((issue) => `${issue.path || whole}: ${issue.message}`)
    .join("; ");
}

/** The rules of single fields, which the document's schemas give. docs/reference/validation.md says what each one means. */
export const FIELD_RULES = [
  "required",
  "type",
  "min_items",
  "min_length",
  "max_length",
  "pattern",
  "charset",
  "format",
  "enum",
  "minimum",
  "maximum",
  "multiple_of",
  "unknown_code",
] as const;

/**
 * The rule an issue broke: a field's, one of ocpikit's logic (LOGIC), one of a
 * partner's response (RESPONSE_RULES), or one a server's validators add. The
 * names of the first three are listed for an editor to suggest; any other name
 * is a string.
 */
export type Rule = (typeof FIELD_RULES)[number] | LogicRule | ResponseRule | (string & Record<never, never>);

/**
 * The rules of a partner's response that a call cannot use, its outcome
 * unreadable, and owner: an object of a company the partner does not represent.
 * They are not checks of an object, so a server's validators cannot turn them off.
 */
export const RESPONSE_RULES = [
  "too_large",
  "not_json",
  "no_envelope",
  "no_data",
  "not_a_list",
  "too_many_issues",
  "too_many_pages",
  "bad_link",
  "link_loop",
  "owner",
] as const;

/** A rule of a partner's response. */
export type ResponseRule = (typeof RESPONSE_RULES)[number];

/** The most characters of text an issue's value shows. */
const VALUE_CUT = 100;

/**
 * The fields whose value an issue never shows, by object: a token, and what
 * identifies a driver's token. A value of the wrong type in place of one of
 * these objects is not shown either: no value is shown where an object was due.
 */
const UNSHOWN: Readonly<Record<string, readonly string[]>> = {
  Credentials: ["token"],
  Token: ["uid", "contract_id", "visual_number"],
  TokenPatch: ["uid", "contract_id", "visual_number"],
  CdrToken: ["uid", "contract_id"],
  PublishTokenType: ["uid", "visual_number"],
  BookingToken: ["uid", "contract_id"],
  EnergyContract: ["contract_id"],
};

/** The specification's character sets, as patterns: CiString's printable ASCII, and a plain string's printable text. */
const PRINTABLE_ASCII = "^[\\x20-\\x7E]*$";
const PRINTABLE = "^[^\\x00-\\x1F\\x7F-\\x9F]*$";

/** The parts of a JSON Schema ocpikit reads itself. ajv reads them all. */
export interface Schema {
  $ref?: string;
  type?: string | string[];
  format?: string;
  pattern?: string;
  enum?: (string | number)[];
  default?: string;
  oneOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  /** The part's schema, for the keyword of that name. Set here, never in the document. */
  "x-ocpi-part"?: string;
}

/** The name of the schema a $ref points at. */
export function refName(ref: string): string {
  return ref.slice(ref.lastIndexOf("/") + 1);
}

/** The parts of an OpenAPI document the validator reads. */
interface ValidatedDocument {
  info: { version: string };
  components: { schemas: Record<string, Schema> };
}

/** An OCPI object inside a value. */
interface Located {
  object: string;
  /** Where it is, as ajv says it: /evses/0. pathOf makes an issue's path of it. */
  pointer: string;
  value: Record<string, unknown>;
  /** The object it is in. */
  inside: Located | undefined;
  /** It has an issue, or an object inside it has. */
  wrong: boolean;
  /** One of its fields is missing or not of its type, or an object inside it has such a field. */
  unreadable: boolean;
}

/** What validating a value has found so far. */
interface Finds {
  /** The OCPI objects in it, an object before those inside it. */
  objects: Located[];
  /** The issues of its fields, without those of rules the server turned off. */
  issues: Issue[];
  /** Validates a part of the value, an object or an item of a list, at ajv's pointer to it. */
  validate(name: string, value: unknown, pointer: string): void;
}

/**
 * The most issues one validation reports. It stops looking there: nobody reads
 * the next hundred thousand, and finding them would take a server's time and memory.
 */
const ISSUE_LIMIT = 100;

// 1. Fields.

/** What is made of a document once, however many validators use it: ajv with its schemas, and which of them are objects. */
interface Compiled {
  ajv: Ajv2020;
  objects: ReadonlySet<string>;
  functions: Map<string, ValidateFunction>;
}

const COMPILED = new WeakMap<ValidatedDocument, Compiled>();

/** ajv for one OCPI version's OpenAPI document, taught what OpenAPI has no keyword for. */
function compile(doc: ValidatedDocument): Compiled {
  // strict: false lets the document keep its x-ocpi keys. strictNumbers stays on: a number too large to hold (1e999) is not one.
  const ajv = new Ajv2020({ strict: false, strictNumbers: true, allErrors: true, verbose: true, passContext: true, multipleOfPrecision: 6 });
  // OCPI's DateTime is RFC 3339 with the zone optional, which ajv-formats calls iso-date-time. The schema's pattern
  // keeps it to UTC and refuses a leap second, which a Date cannot hold.
  ajv.addFormat("date-time", fullFormats["iso-date-time"]);
  ajv.addFormat("date", fullFormats.date);
  ajv.addFormat("uri", fullFormats.uri);
  ajv.addKeyword({
    keyword: "x-ocpi-minimum",
    type: "string",
    schemaType: "string",
    validate: (min: string, s: string) => !DECIMAL.test(s) || Number(s) >= Number(min),
  });
  ajv.addKeyword({
    keyword: "x-ocpi-maximum",
    type: "string",
    schemaType: "string",
    validate: (max: string, s: string) => !DECIMAL.test(s) || Number(s) <= Number(max),
  });
  // An object inside another, and an item of a list, is validated by its own schema and not as a part of the one
  // around it, so that validation can stop between two of them. passContext makes the Finds the keyword's this.
  ajv.addKeyword({
    keyword: "x-ocpi-part",
    schemaType: "string",
    errors: false,
    validate: function validatePart(this: Finds, name: string, value: unknown, _schema?: unknown, at?: { instancePath: string }): boolean {
      if (this.issues.length < ISSUE_LIMIT) this.validate(name, value, at?.instancePath ?? "");
      return true;
    },
  });
  const schemas = structuredClone(doc.components.schemas);
  for (const schema of Object.values(schemas)) specify(schema);
  for (const name of Object.keys(schemas)) split(name, schemas);
  ajv.addSchema({ $id: "ocpi", components: { schemas } });
  return { ajv, objects: new Set(Object.keys(schemas).filter((name) => schemas[name]?.properties)), functions: new Map() };
}

/** One ajv error as an issue, or nothing when ocpikit allows what ajv refused. The message never holds the value: it may be a token. */
function issueOf(e: ErrorObject, path: string): Issue | undefined {
  const schema = (e.parentSchema ?? {}) as Schema & Record<string, unknown>;
  const params = e.params as Record<string, unknown>;
  const issue = (rule: Rule, message: string, at = path): Issue => ({ path: at, rule, message });
  switch (e.keyword) {
    case "required":
      return issue("required", "is required", join(path, String(params.missingProperty)));
    case "enum": {
      const codes = schema["x-ocpi-codes"];
      if (codes) {
        const code = typeof e.data === "string" ? e.data.toUpperCase() : undefined;
        if (schema["x-ocpi-case-insensitive"] === true && schema.enum?.some((v) => String(v).toUpperCase() === code)) return undefined;
        return issue("unknown_code", `must be a code of ${CODE_LISTS[String(codes)] ?? codes}`);
      }
      return issue("enum", "is not one of the values OCPI lists");
    }
    case "maxLength":
      return issue("max_length", `must have at most ${params.limit} characters`);
    case "minLength":
      return issue("min_length", `must have at least ${params.limit} characters`);
    case "minItems":
      return issue("min_items", `must have at least ${params.limit} in its list`);
    case "minimum":
    case "x-ocpi-minimum":
      return issue("minimum", `must be at least ${schema[e.keyword]}`);
    case "maximum":
    case "x-ocpi-maximum":
      return issue("maximum", `must be at most ${schema[e.keyword]}`);
    case "multipleOf":
      return issue("multiple_of", `must be a multiple of ${params.multipleOf}`);
    case "pattern": {
      if (params.pattern === PRINTABLE_ASCII || params.pattern === PRINTABLE) return issue("charset", "has characters OCPI does not allow");
      // A type's pattern with a format (DateTime) is part of that format.
      return schema.format ? issue("format", formatMessage(schema.format)) : issue("pattern", `must match ${params.pattern}`);
    }
    case "format":
      return issue("format", formatMessage(schema.format));
    default:
      return issue("type", `must be ${TYPES[String(params.type)] ?? "of its OCPI type"}`);
  }
}

/**
 * An issue of a field with what the field holds, where it may be shown: text,
 * a number, or true or false, not in place of an object or a list, and not in
 * a field UNSHOWN names. inside is the object the field is in.
 */
function withValue(issue: Issue, e: ErrorObject, inside: Located | undefined): Issue {
  const value: unknown = e.data;
  if (issue.rule === "required" || (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) return issue;
  // Text where an object was due may be one of its fields, such as a token's uid.
  const due = [(e.parentSchema as Schema | undefined)?.type].flat();
  if (due.includes("object") || due.includes("array")) return issue;
  const bare = issue.path.replace(/(\[[0-9]+\])+$/, "");
  const field = bare.slice(bare.lastIndexOf(".") + 1);
  if (inside && UNSHOWN[inside.object]?.includes(field)) return issue;
  return { ...issue, value: typeof value === "string" ? cut(value) : value };
}

/** Text cut to VALUE_CUT characters, the last of them "…", without splitting a character in two. */
function cut(text: string): string {
  if (text.length <= VALUE_CUT) return text;
  // A character past U+FFFF is two code units: the first of them alone is no character.
  const end = /[\uD800-\uDBFF]/.test(text[VALUE_CUT - 2] ?? "") ? VALUE_CUT - 2 : VALUE_CUT - 1;
  return `${text.slice(0, end)}…`;
}

/** The code lists OCPI takes its codes from (x-ocpi-codes), by name. */
const CODE_LISTS: Readonly<Record<string, string>> = {
  "iso-3166-1-alpha-2": "ISO 3166-1 alpha-2, such as NL",
  "iso-3166-1-alpha-3": "ISO 3166-1 alpha-3, such as NLD",
  "iso-4217": "ISO 4217, such as EUR",
  "iso-639-1": "ISO 639-1, such as en",
  "iana-tz": "the IANA time zones, such as Europe/Amsterdam",
};

const TYPES: Readonly<Record<string, string>> = {
  string: "text",
  number: "a number",
  integer: "a whole number",
  boolean: "true or false",
  array: "a list",
  object: "an object",
};

function formatMessage(format: unknown): string {
  if (format === "date-time") return "must be a date and time in UTC, such as 2026-01-31T10:00:00Z";
  if (format === "date") return "must be a date, such as 2026-01-31";
  return "must be a full URL";
}

/**
 * Adds, for validation only, a rule of the specification that JSON Schema
 * leaves to the reader: a plain string is printable text.
 */
function specify(schema: Schema): void {
  if (schema.type === "string" && !schema.pattern && !schema.enum && !schema.format) schema.pattern = PRINTABLE;
  for (const field of Object.values(schema.properties ?? {})) specify(field);
  if (schema.items) specify(schema.items);
}

/** Points an object's fields that hold objects, and its lists, at the schema of the part, for x-ocpi-part to validate. */
function split(name: string, schemas: Record<string, Schema>): void {
  for (const [field, schema] of Object.entries(schemas[name]?.properties ?? {})) {
    if (schema.$ref && schemas[refName(schema.$ref)]?.properties) {
      schema["x-ocpi-part"] = refName(schema.$ref);
      delete schema.$ref;
    } else if (schema.items) {
      const { $ref, ...more } = schema.items;
      const item = $ref && Object.keys(more).length === 0 ? refName($ref) : `${name}_${field}_item`;
      schemas[item] ??= schema.items;
      schema.items = { "x-ocpi-part": item };
    }
  }
}

/** ajv's /evses/0/connectors/1/id as evses[0].connectors[1].id. */
function pathOf(pointer: string): string {
  let out = "";
  for (const part of pointer.split("/").slice(1)) {
    const name = part.replaceAll("~1", "/").replaceAll("~0", "~");
    out = /^[0-9]+$/.test(name) ? `${out}[${name}]` : join(out, name);
  }
  return out;
}

function join(path: string, name: string): string {
  return path === "" ? name : `${path}.${name}`;
}

/** Orders strings by code unit, the same order in every language for ASCII paths. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A decimal as OCPI writes one in a string. Text that is not one is the pattern's to report. */
const DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/;

// Checks: the shape of ocpikit's logic and of a server's validators.

/**
 * A check of a whole object: it returns what is wrong, with paths read from
 * its object, or undefined when all is well. It returns an issue and does not
 * throw one, so every problem of an object is found, not the first alone.
 */
export type Check<T> = (object: T) => Issue | Issue[] | undefined;

/**
 * The validators of one object, each under the name of its rule. A function
 * is a check of your own; under the name of a rule there is already, it takes
 * that rule's place. false turns a rule off.
 */
export interface ChecksOf<T> {
  [rule: string]: Check<T> | false;
}

/** The objects validators may be given for: not those ocpikit reads for itself in a handshake, and a PATCH's fields are its object's. */
type Validated<Objects, K extends keyof Objects> = K extends HandshakeObject | `${string}Patch` | number | symbol
  ? never
  : Objects[K] extends string | number | boolean | Decimal
    ? never
    : K;

/** A version's validators by object, each check typed with its object. */
export type ValidatorsOf<Objects> = { [K in keyof Objects as Validated<Objects, K>]?: ChecksOf<Objects[K]> };

/** Validators without their types, as they are run. */
export type Validators = Readonly<Record<string, Readonly<Record<string, Check<never> | false>> | undefined>>;

/** What a handshake and a hub's Hub Client Info are read with: who a platform is must not depend on a setting. */
export const HANDSHAKE_OBJECTS = ["Credentials", "CredentialsRole", "ClientInfo", "Version", "VersionDetails", "Endpoint"] as const;
type HandshakeObject = (typeof HANDSHAKE_OBJECTS)[number];

// 2. Logic.

/** A check that a period does not end before it begins, by the names of its two DateTime fields. */
const inOrder =
  (begin: string, end: string) =>
  (o: object): Issue | undefined => {
    const { [begin]: from, [end]: to } = o as Record<string, string | undefined>;
    return from && to && time(to) < time(from) ? Issue.of(end, `is before ${begin}`) : undefined;
  };
const time = (t: string): number => DateTime.toDate(t).getTime();

const startToEnd = inOrder("start_date_time", "end_date_time");
const periodInOrder = inOrder("period_begin", "period_end");

/** A check that no object is twice in a list: id gives what each is known by, and field is where that stands in it. */
function noneTwice<T>(list: string, field: string, id: (item: T) => string): Check<Record<string, T[] | undefined>> {
  return (o) => {
    const seen = new Set<string>();
    return (o[list] ?? []).flatMap((item, i) => {
      const key = id(item).toUpperCase();
      if (seen.has(key)) return [Issue.of(field ? `${list}[${i}].${field}` : `${list}[${i}]`, "is in the list already")];
      seen.add(key);
      return [];
    });
  };
}

/** What the specification marks as Session Only: "SHALL therefore only be used in Sessions". */
const SESSION_ONLY = new Set(["CURRENT", "ENERGY_EXPORT", "ENERGY_IMPORT", "POWER", "STATE_OF_CHARGE"]);

/** The fields of a CDR that ocpikit's own checks read. */
interface Cdr {
  id: string;
  end_date_time: string;
  credit?: boolean;
  credit_reference_id?: string;
  charging_periods: { dimensions: { type: string }[] }[];
}

/** The fields that name a token a Location is published to. */
interface PublishToken {
  uid?: string;
  type?: string;
  visual_number?: string;
  issuer?: string;
  group_id?: string;
}

/**
 * ocpikit's own logic, the same in both versions: what the specification says
 * of an object in its text, quoted above each, and what cannot be true, such
 * as an end before its start. Judging whether a true object is a sensible one
 * is not for here.
 */
const OWN_LOGIC = {
  Location: {
    // "This field may only be used when the publish field is set to false."
    limited_but_published: (l: { publish: boolean; publish_allowed_to?: unknown[] }) =>
      l.publish && l.publish_allowed_to?.length ? Issue.of("publish_allowed_to", "may only be used when publish is false") : undefined,
    // "Uniquely identifies the EVSE within the CPOs platform."
    repeated_evse: noneTwice("evses", "uid", (e: { uid: string }) => e.uid),
    // From OCPI 2.3.0: "The value of this field MUST be unique among all Parking objects in the same Location object."
    repeated_parking: noneTwice("parking_places", "id", (p: { id: string }) => p.id),
    // "The string in this field refers to a Parking object from the containing Location's parking_places field by its id field."
    unknown_parking: (l: { parking_places?: { id: string }[]; evses?: { parking?: { parking_id: string }[] }[] }) => {
      const known = new Set(l.parking_places?.map((p) => p.id.toUpperCase()));
      return (l.evses ?? []).flatMap(({ parking = [] }, i) =>
        parking.flatMap(({ parking_id }, j) =>
          known.has(parking_id.toUpperCase())
            ? []
            : [Issue.of(`evses[${i}].parking[${j}].parking_id`, "is not the id of one of the location's parking_places")],
        ),
      );
    },
  },
  // "Two Connectors may have the same id as long as they do not belong to the same EVSE object."
  EVSE: { repeated_connector: noneTwice("connectors", "id", (c: { id: string }) => c.id) },
  // "At least one of the following fields SHALL be set: uid, visual_number, or group_id. When uid is set, type SHALL
  // also be set. When visual_number is set, issuer SHALL also be set."
  PublishTokenType: {
    names_no_token: (t: PublishToken) => (t.uid || t.visual_number || t.group_id ? undefined : Issue.of("", "must have a uid, a visual_number or a group_id")),
    type_missing: (t: PublishToken) => (t.uid && !t.type ? Issue.of("type", "is required when uid is set") : undefined),
    issuer_missing: (t: PublishToken) => (t.visual_number && !t.issuer ? Issue.of("issuer", "is required when visual_number is set") : undefined),
  },
  Hours: {
    // "Only to be used if twentyfourseven=false, then this field needs to contain at least one RegularHours object."
    hours_not_needed: (h: { twentyfourseven: boolean; regular_hours?: unknown[] }) =>
      h.twentyfourseven && h.regular_hours?.length ? Issue.of("regular_hours", "may only be used when twentyfourseven is false") : undefined,
    hours_missing: (h: { twentyfourseven: boolean; regular_hours?: unknown[] }) =>
      !h.twentyfourseven && !h.regular_hours?.length ? Issue.of("regular_hours", "is required when twentyfourseven is false") : undefined,
  },
  RegularHours: {
    // "Must be later than period_begin." Both are HH:MM.
    end_before_start: (h: { period_begin: string; period_end: string }) =>
      h.period_end <= h.period_begin ? Issue.of("period_end", "must be later than period_begin") : undefined,
  },
  ExceptionalPeriod: { end_before_start: periodInOrder },
  StatusSchedule: { end_before_start: periodInOrder },
  Session: { end_before_start: startToEnd },
  CDR: {
    // A CDR whose end nobody knows has 1970-01-01 there, when both parties agreed to that.
    end_before_start: (c: Cdr) => (time(c.end_date_time) === 0 ? undefined : startToEnd(c)),
    // "When set to true, this is a Credit CDR, and the field credit_reference_id needs to be set as well."
    credit_reference_missing: (c: Cdr) => (c.credit && !c.credit_reference_id ? Issue.of("credit_reference_id", "is required when credit is true") : undefined),
    // "This credit CDR SHALL have a different CDR.id."
    credits_itself: (c: Cdr) =>
      c.credit && c.credit_reference_id?.toUpperCase() === c.id.toUpperCase() ? Issue.of("credit_reference_id", "must be the id of another CDR") : undefined,
    // "Normal (non-credit) CDRs SHALL only have an ID with a maximum length of 36."
    id_too_long: (c: Cdr) => (!c.credit && c.id.length > 36 ? Issue.of("id", "must have at most 36 characters when credit is not true") : undefined),
    session_only: (c: Cdr) =>
      c.charging_periods.flatMap((period, i) =>
        period.dimensions.flatMap(({ type }, j) =>
          SESSION_ONLY.has(type)
            ? [Issue.of(`charging_periods[${i}].dimensions[${j}].type`, "must be a dimension that a CDR can have: this one is only for Sessions")]
            : [],
        ),
      ),
  },
  CdrDimension: {
    // "Current state of charge of the EV, in percentage, values allowed: 0 to 100."
    not_a_percentage: (d: { type: string; volume: number }) =>
      d.type === "STATE_OF_CHARGE" && (d.volume < 0 || d.volume > 100) ? Issue.of("volume", "must be 0 to 100 for STATE_OF_CHARGE") : undefined,
  },
  Tariff: { end_before_start: startToEnd },
  TariffElement: {
    // "A reservation can only have FLAT and TIME TariffDimensions." In 2.3.0 also: "A booking can only have: FLAT and TIME TariffDimensions."
    dimension_not_allowed: (e: { price_components: { type: string }[]; restrictions?: { reservation?: string; booking?: string } }) => {
      const cost = e.restrictions?.reservation ? "a reservation" : e.restrictions?.booking ? "a booking" : undefined;
      if (!cost) return undefined;
      return e.price_components.flatMap(({ type }, i) =>
        type === "FLAT" || type === "TIME" ? [] : [Issue.of(`price_components[${i}].type`, `must be FLAT or TIME for the cost of ${cost}`)],
      );
    },
  },
  TariffRestrictions: {
    // Both are YYYY-MM-DD. The times may well end before they start: 22:00 to 06:00.
    end_before_start: (r: { start_date?: string; end_date?: string }) =>
      r.start_date && r.end_date && r.end_date < r.start_date ? Issue.of("end_date", "is before start_date") : undefined,
  },
  StartSession: {
    // "Required when connector_id is set."
    evse_missing: (s: { evse_uid?: string; connector_id?: string }) =>
      s.connector_id && !s.evse_uid ? Issue.of("evse_uid", "is required when connector_id is set") : undefined,
  },
  Credentials: {
    // "Every role needs a unique combination of: role, party_id and country_code."
    repeated_role: noneTwice("roles", "", (r: OneRole) => `${r.country_code}-${r.party_id} ${r.role}`),
  },
  // Bookings, in 2.3.0.
  Period: { end_before_start: startToEnd },
  Timeslot: { end_before_start: startToEnd },
  Calendar: { end_before_start: inOrder("begin_from", "end_before") },
};

/** ocpikit's own logic, typed for lookup by any object's name: this also checks that each one is a Check. */
export const LOGIC: Readonly<Record<string, Readonly<Record<string, Check<never>>> | undefined>> = OWN_LOGIC;

/** The name of every rule in LOGIC, read from it, so a rule is written in one place. */
type LogicRule = { [O in keyof typeof OWN_LOGIC]: keyof (typeof OWN_LOGIC)[O] & string }[keyof typeof OWN_LOGIC];

/** What a role in a Credentials object is known by. */
interface OneRole {
  country_code: string;
  party_id: string;
  role: string;
}

// 3. A server's validators, and the Validator that runs all three layers.

/** Rules without which a check could not read its object, whatever a server says of them. */
const SHAPE = new Set(["required", "type", "format"]);

/** Validates values against one OCPI version's OpenAPI document: fields, then logic, then a server's validators. */
export class Validator {
  readonly #doc: ValidatedDocument;
  readonly #compiled: Compiled;
  readonly #read: (object: string, value: unknown) => unknown;
  readonly #own: Validators;

  /** read gives a value as its object, numbers exact: what a check is typed to receive. own is what a server adds and overrides. */
  constructor(doc: ValidatedDocument, read: (object: string, value: unknown) => unknown, own: Validators = {}) {
    this.#doc = doc;
    this.#compiled = COMPILED.get(doc) ?? compile(doc);
    COMPILED.set(doc, this.#compiled);
    this.#read = read;
    this.#own = own;
  }

  /**
   * Validates plain JSON as the named object, and stops looking into further
   * objects and list items once there are ISSUE_LIMIT issues. wanted is asked
   * of each issue, with the innermost object it is in, whether the server wants it.
   * It is validate's first step; the tests look at it too.
   */
  fields(object: string, value: unknown, wanted: (issue: Issue, inside: Located | undefined) => boolean): Finds {
    let inside: Located | undefined;
    const finds: Finds = {
      objects: [],
      issues: [],
      validate: (name, part, pointer) => {
        const validate = this.#function(name);
        const outer = inside;
        if (this.#compiled.objects.has(name) && isRecord(part)) {
          inside = { object: name, pointer, value: part, inside: outer, wrong: false, unreadable: false };
          finds.objects.push(inside);
        }
        // The context ajv hands from one schema to the next: only the path of it is used here.
        const at = { instancePath: pointer, parentData: {}, parentDataProperty: "", rootData: {}, dynamicAnchors: {} };
        if (!validate.call(finds, part, at)) {
          const path = pathOf(pointer);
          const issues = new Map<string, Issue>();
          // A value of the wrong type fails its field's other rules too, such as its list of values: only the type is said.
          const mistyped = new Set<string>();
          for (const e of validate.errors ?? []) {
            const issue = issueOf(e, e.instancePath === pointer ? path : pathOf(e.instancePath));
            if (issue) issues.set(`${issue.path}\u0000${issue.rule}`, withValue(issue, e, inside));
            if (issue && e.keyword === "type") mistyped.add(issue.path);
          }
          for (const issue of issues.values()) {
            if ((issue.rule !== "type" && mistyped.has(issue.path)) || !wanted(issue, inside)) continue;
            finds.issues.push(issue);
            for (let o = inside; o && !o.wrong; o = o.inside) o.wrong = true;
          }
        }
        inside = outer;
      },
    };
    finds.validate(object, value, "");
    return finds;
  }

  /** The compiled schema of a named object. */
  #function(object: string): ValidateFunction {
    let v = this.#compiled.functions.get(object);
    if (!v) {
      v = this.#compiled.ajv.getSchema(`ocpi#/components/schemas/${object}`);
      if (!v) throw new Error(`OCPI ${this.#doc.info.version} has no object ${object}`);
      this.#compiled.functions.set(object, v);
    }
    return v;
  }

  /**
   * Validates a value as the named object and returns its issues, sorted by
   * path and then rule. The value can come from parse() or be built in code
   * (numbers as Decimal or number). It is validated as the JSON it is sent as,
   * so a check gets a copy.
   */
  validate(object: string, value: unknown): Issue[] {
    const text = value === undefined ? undefined : JSON.stringify(value);
    // ajv validates plain JSON: exact numbers become JSON numbers for it.
    const json: unknown = text === undefined ? undefined : withoutNulls(JSON.parse(text), neverEmpty(this.#doc, object));
    // ocpikit's own logic waits for the fields to be there and of their type, also when a server has turned those rules off.
    const { issues, objects } = this.fields(object, json, (issue, inside) => {
      if (SHAPE.has(issue.rule)) for (let o = inside; o && !o.unreadable; o = o.inside) o.unreadable = true;
      return this.#wanted(issue, inside);
    });
    // A server's check gets the object typed, numbers exact. ocpikit's own take the JSON.
    let whole: unknown;
    // A copy for each check, so what one does to it is not seen by the next.
    const exact = (o: Located): unknown => {
      whole ??= parse(text ?? "null");
      return this.#read(o.object, valueAt(whole, o.pointer));
    };
    for (const o of objects) {
      if (issues.length >= ISSUE_LIMIT) break;
      // A check runs once nothing in its object is an issue, so it can read the fields without asking.
      if (o.wrong) continue;
      const own = this.#own[o.object] ?? {};
      for (const [rule, check] of Object.entries(o.unreadable ? {} : (LOGIC[o.object] ?? {}))) {
        if (!Object.hasOwn(own, rule)) issues.push(...run(o, rule, check, o.value));
      }
      for (const [rule, check] of Object.entries(own)) {
        if (typeof check === "function") issues.push(...run(o, rule, check, exact(o)));
      }
    }
    return issues.slice(0, ISSUE_LIMIT).sort((a, b) => compare(a.path, b.path) || compare(a.rule, b.rule));
  }

  /** Whether the server wants a field's issue: not when an object around it has its rule turned off, or in another's place. */
  #wanted(issue: Issue, inside: Located | undefined): boolean {
    for (let o = inside; o; o = o.inside) {
      const own = this.#own[o.object.replace(/Patch$/, "")];
      if (own && Object.hasOwn(own, issue.rule)) return false;
    }
    return true;
  }
}

/** Runs one check on its object: what it finds, under the rule's name and with paths from where validation began. */
function run({ pointer }: Located, rule: string, check: Check<never>, value: unknown): Issue[] {
  const found = (check as Check<unknown>)(value);
  if (!found) return [];
  const path = pathOf(pointer);
  return (Array.isArray(found) ? found.slice(0, ISSUE_LIMIT) : [found]).map((f) => ({
    path: f.path === "" ? path : f.path.startsWith("[") ? path + f.path : join(path, f.path),
    rule,
    message: f.message,
  }));
}

/**
 * Takes the fields that are null out of plain JSON, in place. OCPI on a field
 * that is optional: "If not set, it might be null, or the field might be
 * omitted." So the two are one, and a required field that is null is missing.
 * Only the fields kept names stay null, for ajv to refuse.
 */
function withoutNulls(value: unknown, kept: readonly string[] = []): unknown {
  if (Array.isArray(value)) for (const item of value) withoutNulls(item);
  else if (isRecord(value)) {
    for (const [field, held] of Object.entries(value)) {
      if (held !== null) withoutNulls(held);
      else if (!kept.includes(field)) delete value[field];
    }
  }
  return value;
}

/**
 * The fields a PATCH may leave out but not make empty: those the whole object
 * requires, a Location's for a LocationPatch. A field a PATCH leaves out stays
 * as it was, so null is how one is made empty, which only an optional one can
 * be. None for an object that is not a PATCH's.
 */
export function neverEmpty({ components: { schemas } }: ValidatedDocument, object: string): readonly string[] {
  if (!object.endsWith("Patch")) return [];
  const always = schemas[object]?.required ?? [];
  return (schemas[object.slice(0, -"Patch".length)]?.required ?? []).filter((field) => !always.includes(field));
}

/** The object at a pointer, which is made of OCPI's field names and places in lists: /evses/0/connectors/1. */
function valueAt(value: unknown, pointer: string): unknown {
  return pointer
    .split("/")
    .slice(1)
    .reduce<unknown>((v, key) => (v as Record<string, unknown>)[key], value);
}
