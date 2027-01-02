// Compares openapi/<version>.yaml with the specification's own tables, from the
// AsciiDoc sources of github.com/ocpi/ocpi: every object's fields (name, type,
// length, cardinality), every enum's values and openness, and every
// endpoint's path and query parameters (name, type, length, and whether
// required), from the Request Parameters tables of each module's interfaces,
// versions and credentials included.
//
//   git clone --depth 1 --branch release-2.2.1-bugfixes https://github.com/ocpi/ocpi spec-2.2.1
//   node scripts/audit.ts 2.2.1 spec-2.2.1
//
// A version can need several checkouts: 2.3.0 is its core release plus the
// Bookings and Payments extensions, each on its own branch. Their tables are
// merged, the first checkout's taking precedence (for a module's endpoints,
// the first checkout that describes the module). The sources this repository
// was last audited against are in AUDITED below.
// A parameter table is for one side and one method of a module. A PATCH that
// is "Same as the PUT method" takes the PUT's table. An operation is compared
// with the table of its side and method that names most of its parameters, and
// the operations of one table are compared as one, because the document gives
// each of OCPI's optional URL segments a path of its own.
// A difference that is on purpose is listed in KNOWN, with the reason, so the
// audit stays quiet about it. Exits with 1 when other differences remain, or
// when KNOWN lists a difference that the audit no longer finds.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";

/** The branch and commit of github.com/ocpi/ocpi each version was audited against. */
export const AUDITED: Record<string, { branch: string; commit: string }[]> = {
  "2.2.1": [{ branch: "release-2.2.1-bugfixes", commit: "ca8c04c5c8cc10ad1be2a82f61b19377d98e2a67" }],
  "2.3.0": [
    { branch: "release-2.3.0-bugfixes", commit: "9ed1e39c24f5b84cb1e4008939f47bea838f9b25" },
    { branch: "2.3.0/release/bookings", commit: "6ad981f428eac2f2f5ebfabe68f85d9d9675e021" },
    { branch: "2.3.0/release/payments", commit: "5a961c25a99d90695a9927ad35aba72beab06561" },
  ],
};

/** Differences on purpose in both versions, as the audit prints them, with the reason. */
const KNOWN_IN_BOTH: Record<string, string> = {
  "commands receiver sendCancelReservation/sendReserveNow/sendStartSession/sendStopSession/sendUnlockConnector: command in the specification (CommandType required), not in the document":
    "Each command has a path of its own, /commands/START_SESSION, because each has a request body of its own: the command is in the path, not a parameter.",
  "sessions sender listSessions: date_from: the specification says DateTime required, the document DateTime optional":
    "On purpose: a call may leave date_from out, and the client then sends 1970-01-01T00:00:00Z, the beginning (src/client/calls.ts); a server also answers a platform that leaves it out.",
  "cdrs receiver getCdr at /{cdr_id}: the document has parameters (cdr_id), the specification has no table of them":
    "OCPI leaves the URL of a stored CDR to the eMSP, which gives it in the Location header of its answer to the POST, so it has no table. The path is the id alone, as OCPI's example has it.",
  "cdrs receiver getCdr at /{country_code}/{party_id}/{cdr_id}: the document has parameters (country_code, party_id, cdr_id), the specification has no table of them":
    "A second path of getCdr, which is not in OCPI: some platforms ask for a CDR with its owner before its id, as for every other object (receiverGetCdrByOwner).",
};

const NO_INVOICE_RECONCILIATION =
  "ocpikit does not implement the Invoice Reconciliation module yet (docs/reference/modules-2.3.0.md). The second edition of 2.3.0 adds it (the payments branch's changelog), and mod_invoice_reconciliation.asciidoc defines it; only that branch's ModuleID table leaves it out.";
const NO_CALENDAR_ROW =
  "The Receiver Interface's endpoint structure definition has /{calendar_id} after {booking_location_id}, and the sender's table gives calendar_id as CiString(36); the receiver's tables leave out its row.";
const BOOKING_ID =
  "The Booking Interface's endpoint structure definition is {booking_endpoint_url}/{country_code}/{party_id}/{booking_id}, and the GET Booking table names booking_id (Booking.id): only the PUT table, which the PATCH takes, says booking_request_id.";

/** Differences on purpose, by version, as the audit prints them, with the reason. */
const KNOWN: Record<string, Record<string, string>> = {
  "2.2.1": KNOWN_IN_BOTH,
  "2.3.0": {
    ...KNOWN_IN_BOTH,
    "Calendar.available_timeslots: the specification says TimeSlot +, the document Timeslot +": "The link text misspells the object: its heading is Timeslot.",
    "BookingRequest.tokens: the specification says BookingTokens *, the document BookingToken *":
      "The link text misspells the object: its heading is BookingToken.",
    "object InvoiceReconciliationRecord: in the specification, not in the document": NO_INVOICE_RECONCILIATION,
    "module invoicereconciliation: in the specification, not in the document": NO_INVOICE_RECONCILIATION,
    "payments sender deactivateTerminal at /terminals/{terminal_id}/deactivate: the document has parameters (terminal_id), the specification has no table of them":
      "The Deactivate Terminal method has no table, but its endpoint structure definition, {payments_endpoint_url}/terminals/{terminal_id}/deactivate, names terminal_id, which the tables of the other terminal methods give as CiString(36).",
    "bookings receiver getBookingLocation/getCalendar: calendar_id in the document (CiString(36) optional), not in the specification": NO_CALENDAR_ROW,
    "bookings receiver putBookingLocation/putCalendar: calendar_id in the document (CiString(36) optional), not in the specification": NO_CALENDAR_ROW,
    "bookings receiver patchBookingLocation/patchCalendar: calendar_id in the document (CiString(36) optional), not in the specification": NO_CALENDAR_ROW,
    "bookings receiver putBooking: booking_request_id in the specification (CiString(36) required), not in the document": BOOKING_ID,
    "bookings receiver putBooking: booking_id in the document (CiString(36) required), not in the specification": BOOKING_ID,
    "bookings receiver patchBooking: booking_request_id in the specification (CiString(36) required), not in the document": BOOKING_ID,
    "bookings receiver patchBooking: booking_id in the document (CiString(36) required), not in the specification": BOOKING_ID,
  },
};

/**
 * How the specification writes each named type of the OpenAPI documents.
 * The code types compare without regard to case, so they also stand for the
 * CiString the specification writes in some places (Terminal.country).
 */
const SPEC_FORM: Record<string, { type: string; max?: number; also?: string }> = {
  Decimal: { type: "number" },
  CountryCode: { type: "CiString", max: 2 },
  PartyId: { type: "CiString", max: 3 },
  CountryAlpha3: { type: "string", max: 3, also: "CiString" },
  Currency: { type: "string", max: 3, also: "CiString" },
  Language: { type: "string", max: 2, also: "CiString" },
  TimeZone: { type: "string", max: 255 },
  // The document allows one character more than the length OCPI gives these two: OCPI's own pattern does, for a minus sign and seven decimals.
  Latitude: { type: "string", max: 10 },
  Longitude: { type: "string", max: 11 },
  TimeOfDay: { type: "string", max: 5 },
  LocalDate: { type: "string", max: 10 },
};

interface SpecField {
  name: string;
  type: string;
  max?: number;
  card: string;
}

const OBJECT_HEADING = [/^=+\s+([A-Za-z][A-Za-z0-9 ]*?)\s+_(?:object|class)_\s*$/i, /^=+\s+_([A-Za-z][A-Za-z0-9 ]*?)_\s+(?:Object|Class)\s*$/i];
const ENUM_HEADING = /^=+\s+([A-Za-z][A-Za-z0-9]*)\s+_(enum|OpenEnum)_\s*$/i;
const LINK = /<<[^,>]*,\s*([A-Za-z][A-Za-z0-9]*)>>/;

/** A row of an endpoint's Request Parameters table: a parameter of the path or the query. */
interface SpecParam {
  name: string;
  type: string;
  max?: number;
  required: boolean;
}

/** A Request Parameters table, with the side and the method of the endpoint it is under. */
interface ParamTable {
  side: string;
  method: string;
  params: SpecParam[];
}

interface Spec {
  objects: Map<string, SpecField[]>;
  enums: Map<string, { open: boolean; values: string[] }>;
  /** The parameter tables of each module, by ModuleID. */
  params: Map<string, ParamTable[]>;
}

/** The files that describe a module's endpoints, and the module's ModuleID: mod_hub_client_info is hubclientinfo. */
function moduleOf(file: string): string | undefined {
  if (file === "version_information_endpoint.asciidoc") return "versions";
  if (file === "credentials.asciidoc") return "credentials";
  return /^mod_(.*)\.asciidoc$/.exec(file)?.[1]?.replaceAll("_", "");
}

const METHOD_WORD = /\b(GET|PUT|POST|PATCH|DELETE)\b/;

/** The objects' field tables, the enums' value tables and the endpoints' parameter tables of every AsciiDoc file in the checkouts, merged. */
function readSpec(dirs: string[]): Spec {
  const spec: Spec = { objects: new Map(), enums: new Map(), params: new Map() };
  for (const dir of dirs) {
    const one = readCheckout(dir);
    for (const [name, fields] of one.objects) {
      const have = spec.objects.get(name) ?? [];
      spec.objects.set(name, [...have, ...fields.filter((f) => !have.some((h) => h.name === f.name))]);
    }
    for (const [name, e] of one.enums) {
      const have = spec.enums.get(name);
      spec.enums.set(name, have ? { open: have.open, values: [...have.values, ...e.values.filter((v) => !have.values.includes(v))] } : e);
    }
    // A module's endpoints are read from the first checkout that describes the module.
    for (const [module, tables] of one.params) if (!spec.params.has(module)) spec.params.set(module, tables);
  }
  return spec;
}

/** A table row's type, as the field tables and the parameter tables write it: CiString(36), <<...,DateTime>>, int. */
function readType(cell: string): { type: string; max?: number } {
  const linked = LINK.exec(cell)?.[1] ?? cell.split(/[\s(]/)[0] ?? "";
  const type = linked === "String" ? "string" : linked;
  const max = /[([](?:\d+\.\.)?(\d+)[)\]]/.exec(cell.replace(/<<[^>]*>>/g, ""))?.[1]; // string(36), sometimes CiString[36] or CiString[1..255]
  return { type, ...(max ? { max: Number(max) } : {}) };
}

function readCheckout(dir: string): Spec {
  const objects = new Map<string, SpecField[]>();
  const enums = new Map<string, { open: boolean; values: string[] }>();
  const params = new Map<string, ParamTable[]>();
  let open = false;
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".asciidoc"))
    .sort()) {
    const lines = readFileSync(join(dir, file), "utf8").split("\n");
    const module = moduleOf(file);
    let object: string | undefined;
    let enumName: string | undefined;
    // Where a parameter table is: the interface (==== Sender Interface) and the method (===== *GET* Method, ====== GET List: Request Parameters).
    let side: string | undefined;
    let method: string | undefined;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const title = /^(=+)\s+(.*)$/.exec(line);
      if (title && module) {
        const level = title[1]?.length ?? 0;
        const text = (title[2] ?? "").replace(/[*_]/g, "").trim();
        if (level <= 4) method = undefined;
        if (level <= 3) side = undefined;
        if (level === 4) side = /^(Sender|Receiver) Interface$/i.exec(text)?.[1]?.toLowerCase();
        // A heading without a method keeps the one above it: ===== Request Parameters under ===== *GET* Method.
        if (level >= 5) method = METHOD_WORD.exec(text)?.[1] ?? method;
      }
      if (module && side && method && /^\|\s*Parameter\s*\|\s*Datatype\s*\|\s*Required\s*\|/.test(line)) {
        const rows: SpecParam[] = [];
        for (i++; i < lines.length && !(lines[i] ?? "").startsWith("|==="); i++) {
          const [, name = "", type = "", required = ""] = (lines[i] ?? "").split("|").map((p) => p.trim());
          if (/^[a-z_][a-z0-9_]*$/.test(name)) rows.push({ name, ...readType(type), required: required.toLowerCase() === "yes" });
        }
        params.set(module, [...(params.get(module) ?? []), { side, method, params: rows }]);
        continue;
      }
      // A PATCH that is "Same as the PUT method" takes the parameters of the PUT above it.
      if (module && side && method === "PATCH" && /^Same as the <<[^>]*,\s*PUT>> method/.test(line)) {
        const put = (params.get(module) ?? []).findLast((t) => t.side === side && t.method === "PUT");
        if (put) params.set(module, [...(params.get(module) ?? []), { ...put, method: "PATCH" }]);
        continue;
      }
      const heading = OBJECT_HEADING.map((re) => re.exec(line)).find(Boolean);
      if (heading) {
        object = heading[1]?.replaceAll(" ", "");
        enumName = undefined;
        continue;
      }
      const e = ENUM_HEADING.exec(line);
      if (e) {
        enumName = e[1];
        open = e[2]?.toLowerCase() === "openenum";
        object = undefined;
        continue;
      }
      if (object && /^\|\s*Property\s*\|\s*Type\s*\|\s*Card\./.test(line)) {
        const fields: SpecField[] = [];
        for (i++; i < lines.length && !(lines[i] ?? "").startsWith("|==="); i++) {
          const parts = (lines[i] ?? "").split("|");
          const [, cell = "", type = "", card = ""] = parts.map((p) => p.trim());
          const name = cell.replace(/\[\[[^\]]*\]\]/g, "").trim(); // a cell may start with an anchor
          if (!/^[a-z_][a-z0-9_]*$/.test(name)) continue;
          fields.push({ name, ...readType(type), card });
        }
        if (fields.length > 0 && !objects.has(object)) objects.set(object, fields);
        object = undefined;
        continue;
      }
      if (enumName && /^\|\s*Value\s*\|/.test(line)) {
        const values: string[] = [];
        for (i++; i < lines.length && !(lines[i] ?? "").startsWith("|==="); i++) {
          const v = /^\|\s*([A-Za-z0-9_.\-/]+)\s*a?\|/.exec(lines[i] ?? "")?.[1];
          if (v) values.push(v);
        }
        if (values.length > 0 && !enums.has(enumName)) enums.set(enumName, { open, values });
        enumName = undefined;
      }
    }
  }
  return { objects, enums, params };
}

/** The parts of a JSON Schema the audit reads. */
interface Schema {
  $ref?: string;
  type?: string;
  maxLength?: number;
  maximum?: number;
  minItems?: number;
  enum?: (string | number)[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  "x-ocpi-codes"?: string;
  "x-ocpi-open"?: boolean;
}

/** A field of the document: what its schema names, as the specification would. */
interface OurField {
  name: string;
  /** A schema's name, or int, string or boolean for an inline type. */
  type: string;
  list?: true;
  required?: true;
  maxLength?: number;
  minItems?: number;
  maximum?: number;
}

const INLINE: Record<string, string> = { integer: "int", string: "string", boolean: "boolean" };

/** An operation of the document, at one of its paths, with its path and query parameters. */
interface OurOperation {
  module: string;
  /** sender or receiver; none for versions and credentials. */
  side?: string;
  method: string;
  name: string;
  /** The path after the side and the module, as in the routing tables: /{location_id}. */
  path: string;
  params: (OurField & { required?: true })[];
}

interface Document {
  tags: { name: string; "x-ocpi-module": string; "x-ocpi-side"?: string }[];
  paths: Record<
    string,
    Record<string, { tags?: string[]; "x-ocpi-operation": string; parameters?: { name: string; in: string; required?: boolean; schema: Schema }[] }>
  >;
  components: { schemas: Record<string, Schema> };
}

/** A schema's type as a field of ours: a schema's name, or int, string or boolean for an inline type. */
function ourType(s: Schema): string {
  return s.$ref ? s.$ref.slice(s.$ref.lastIndexOf("/") + 1) : (INLINE[s.type ?? ""] ?? "");
}

/** Every operation of the document, at each of its paths, with the parameters of the path and the query. */
function readOperations(doc: Document): OurOperation[] {
  const tags = new Map(doc.tags.map((t) => [t.name, t]));
  const operations: OurOperation[] = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) {
      const tag = tags.get(op.tags?.[0] ?? "");
      if (!tag) continue;
      const module = tag["x-ocpi-module"];
      const side = tag["x-ocpi-side"];
      const prefix = side ? `/${side}/${module}` : `/${module}`;
      operations.push({
        module,
        ...(side ? { side } : {}),
        method: method.toUpperCase(),
        name: op["x-ocpi-operation"],
        path: path.startsWith(prefix) ? path.slice(prefix.length) || "/" : path,
        params: (op.parameters ?? [])
          .filter((p) => p.in === "path" || p.in === "query")
          .map((p) => ({
            name: p.name,
            type: ourType(p.schema),
            ...(p.required ? { required: true as const } : {}),
            ...(p.schema.maxLength !== undefined ? { maxLength: p.schema.maxLength } : {}),
          })),
      });
    }
  }
  return operations;
}

/** The objects' fields, the enums' values and the operations of a version's OpenAPI document. */
function readDocument(version: string): {
  objects: Map<string, OurField[]>;
  enums: Map<string, { open: boolean; values: string[] }>;
  operations: OurOperation[];
} {
  const doc = parse(readFileSync(resolve(import.meta.dirname, "..", "openapi", `${version}.yaml`), "utf8")) as Document;
  const objects = new Map<string, OurField[]>();
  const enums = new Map<string, { open: boolean; values: string[] }>();
  for (const [name, s] of Object.entries(doc.components.schemas)) {
    if (s.enum && !s["x-ocpi-codes"]) enums.set(name, { open: s["x-ocpi-open"] ?? false, values: s.enum.map(String) });
    if (!(s.type === "object" || s.properties)) continue;
    const required = new Set(s.required ?? []);
    objects.set(
      name,
      Object.entries(s.properties ?? {}).map(([field, prop]): OurField => {
        const list = prop.type === "array";
        const item = list ? (prop.items ?? {}) : prop;
        return {
          name: field,
          type: ourType(item),
          ...(list ? { list: true as const } : {}),
          ...(required.has(field) ? { required: true as const } : {}),
          ...(item.maxLength !== undefined ? { maxLength: item.maxLength } : {}),
          ...(list && prop.minItems !== undefined ? { minItems: prop.minItems } : {}),
          ...(item.maximum !== undefined ? { maximum: item.maximum } : {}),
        };
      }),
    );
  }
  return { objects, enums, operations: readOperations(doc) };
}

/** A field of ours in the specification's terms. */
function specForm(f: OurField): SpecField {
  const named = SPEC_FORM[f.type];
  const card = f.list ? (f.minItems ? "+" : "*") : f.required ? "1" : "?";
  const max = f.maxLength ?? named?.max;
  return { name: f.name, type: named?.type ?? f.type, card, ...(max !== undefined ? { max } : {}) };
}

/** How much an audit compared, so a run that finds nothing can be told from one that read nothing. */
interface Compared {
  objects: number;
  fields: number;
  enums: number;
  tables: number;
  params: number;
  operations: number;
}

/**
 * Every difference between a version's OpenAPI document and its
 * specification that KNOWN does not list, the entries of KNOWN that are no
 * longer a difference, and how much was compared.
 */
function audit(version: string, specDirs: string[]): { found: string[]; stale: string[]; compared: Compared } {
  const spec = readSpec(specDirs);
  const d = readDocument(version);
  const out: string[] = [];
  for (const [name, fields] of spec.objects) {
    const ours = d.objects.get(name);
    if (!ours) {
      out.push(`object ${name}: in the specification, not in the document`);
      continue;
    }
    for (const sf of fields) {
      const of = ours.find((f) => f.name === sf.name);
      if (!of) {
        out.push(`${name}.${sf.name}: in the specification (${show(sf)}), not in the document`);
        continue;
      }
      const o = specForm(of);
      if (SPEC_FORM[of.type]?.also === sf.type) o.type = sf.type;
      // The specification's int(n) is a number of at most n digits: a maximum below 10^n.
      const intFits = sf.type === "int" && o.type === "int" && sf.max !== undefined && of.maximum !== undefined && Number(of.maximum) < 10 ** sf.max;
      if (intFits) o.max = sf.max;
      if (o.type !== sf.type || o.max !== sf.max || o.card !== sf.card) {
        out.push(`${name}.${sf.name}: the specification says ${show(sf)}, the document ${show(o)}`);
      }
    }
    for (const of of ours) {
      if (!fields.some((f) => f.name === of.name)) out.push(`${name}.${of.name}: in the document, not in the specification`);
    }
  }
  for (const [name, { open, values }] of spec.enums) {
    const ours = d.enums.get(name);
    if (!ours) {
      out.push(`enum ${name}: in the specification, not in the document`);
      continue;
    }
    if (ours.open !== open) out.push(`enum ${name}: the specification makes it ${open ? "open" : "closed"}, the document ${ours.open ? "open" : "closed"}`);
    const missing = values.filter((v) => !ours.values.includes(v));
    const extra = ours.values.filter((v) => !values.includes(v));
    if (missing.length > 0) out.push(`enum ${name}: the document lacks ${missing.join(", ")}`);
    if (extra.length > 0) out.push(`enum ${name}: the document adds ${extra.join(", ")}`);
  }
  const params = auditParams(spec, d.operations);
  out.push(...params.lines);
  const differences = new Set(out);
  const known = KNOWN[version] ?? {};
  return {
    found: [...differences].filter((line) => !(line in known)),
    stale: Object.keys(known).filter((line) => !differences.has(line)),
    compared: {
      objects: spec.objects.size,
      fields: [...spec.objects.values()].reduce((n, f) => n + f.length, 0),
      enums: spec.enums.size,
      tables: params.tables,
      params: params.params,
      operations: d.operations.length,
    },
  };
}

/**
 * Every difference between the document's path and query parameters and the
 * specification's Request Parameters tables. A table is for the endpoints of
 * one side and one method of a module. Where a side has several tables for a
 * method (a list and an object), each operation is compared with the table
 * that names most of its parameters. A table can stand for several
 * operations: OCPI's optional segment, {evse_uid} in
 * /{location_id}[/{evse_uid}], is a path of its own in the document. So
 * the operations of a table are compared as one: a parameter is required when
 * every one of them requires it.
 */
function auditParams(spec: Spec, operations: OurOperation[]): { lines: string[]; tables: number; params: number } {
  const out: string[] = [];
  const modules = new Set(operations.map((o) => o.module));
  for (const [module, tables] of spec.params) {
    if (tables.length > 0 && !modules.has(module)) out.push(`module ${module}: in the specification, not in the document`);
  }
  const groups = new Map<string, { module: string; tables: ParamTable[]; ops: OurOperation[] }>();
  const group = (module: string, side: string | undefined, method: string) => {
    const key = `${module} ${side ?? ""} ${method}`;
    const g = groups.get(key) ?? { module, tables: [], ops: [] };
    groups.set(key, g);
    return g;
  };
  for (const [module, tables] of spec.params) {
    if (modules.has(module)) for (const t of tables) group(module, t.side, t.method).tables.push(t);
  }
  for (const op of operations) group(op.module, op.side, op.method).ops.push(op);

  for (const { module, tables, ops } of groups.values()) {
    const by = new Map<ParamTable, OurOperation[]>(tables.map((t) => [t, []]));
    const overlap = (op: OurOperation, t: ParamTable) => op.params.filter((p) => t.params.some((s) => s.name === p.name)).length;
    const best = ops.map((op) => {
      const most = Math.max(0, ...tables.map((t) => overlap(op, t)));
      return { op, tables: tables.filter((t) => overlap(op, t) === most) };
    });
    // An operation that fits one table best goes to it; one that fits several, to one of them that no other operation took.
    for (const {
      op,
      tables: [only, ...more],
    } of best)
      if (only && more.length === 0) by.get(only)?.push(op);
    for (const { op, tables: tied } of best) {
      if (tied.length > 1) by.get(tied.find((t) => by.get(t)?.length === 0) ?? (tied[0] as ParamTable))?.push(op);
    }
    for (const { op } of best.filter((b) => b.tables.length === 0 && b.op.params.length > 0)) {
      out.push(
        `${where(op)} ${op.name} at ${op.path}: the document has parameters (${op.params.map((p) => p.name).join(", ")}), the specification has no table of them`,
      );
    }
    for (const [t, matched] of by) {
      const first = matched[0];
      if (!first) {
        out.push(`${module} ${t.side} ${t.method} (${t.params.map((p) => p.name).join(", ")}): in the specification, not in the document`);
        continue;
      }
      const label = `${where(first)} ${[...new Set(matched.map((o) => o.name))].join("/")}`;
      const ours = (name: string) => matched.flatMap((o) => o.params.filter((p) => p.name === name));
      for (const sp of t.params) {
        const having = ours(sp.name);
        if (having.length === 0) {
          out.push(`${label}: ${sp.name} in the specification (${showParam(sp)}), not in the document`);
          continue;
        }
        const required = having.length === matched.length && having.every((p) => p.required);
        for (const p of having) {
          const o = specParam(p, required, sp.type);
          if (o.type !== sp.type || o.max !== sp.max || o.required !== sp.required) {
            out.push(`${label}: ${sp.name}: the specification says ${showParam(sp)}, the document ${showParam(o)}`);
          }
        }
      }
      for (const name of new Set(matched.flatMap((o) => o.params.map((p) => p.name)))) {
        if (t.params.some((s) => s.name === name)) continue;
        const having = ours(name);
        const required = having.length === matched.length && having.every((p) => p.required);
        out.push(`${label}: ${name} in the document (${showParam(specParam(having[0] as OurField, required))}), not in the specification`);
      }
    }
  }
  return {
    lines: out,
    tables: [...groups.values()].reduce((n, g) => n + g.tables.length, 0),
    params: [...groups.values()].reduce((n, g) => n + g.tables.reduce((m, t) => m + t.params.length, 0), 0),
  };
}

/** The module and the side of an operation, as the audit prints them: locations receiver. */
function where(op: OurOperation): string {
  return op.side ? `${op.module} ${op.side}` : op.module;
}

/** A parameter of ours in the specification's terms. */
function specParam(p: OurField, required: boolean, theirs?: string): SpecParam {
  const f = specForm(p);
  const type = SPEC_FORM[p.type]?.also === theirs && theirs !== undefined ? theirs : f.type;
  return { name: p.name, type, required, ...(f.max !== undefined ? { max: f.max } : {}) };
}

function show(f: SpecField): string {
  return `${f.type}${f.max !== undefined ? `(${f.max})` : ""} ${f.card}`;
}

function showParam(p: SpecParam): string {
  return `${p.type}${p.max !== undefined ? `(${p.max})` : ""} ${p.required ? "required" : "optional"}`;
}

if (process.argv[1] === import.meta.filename) {
  const [version, ...specDirs] = process.argv.slice(2);
  if (!version || specDirs.length === 0) {
    console.error("usage: node scripts/audit.ts <version> <checkout of github.com/ocpi/ocpi>...");
    process.exit(2);
  }
  const { found, stale, compared } = audit(version, specDirs);
  for (const line of found) console.log(line);
  for (const line of stale) console.log(`KNOWN lists a difference that the audit no longer finds: ${line}`);
  const what = `${compared.objects} objects, ${compared.fields} fields, ${compared.enums} enums, and ${compared.tables} parameter tables (${compared.params} parameters) against ${compared.operations} operations compared`;
  console.log(found.length === 0 ? `${version}: no differences from the specification (${what})` : `${version}: ${found.length} differences (${what})`);
  process.exit(found.length === 0 && stale.length === 0 ? 0 : 1);
}
