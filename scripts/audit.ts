// Compares openapi/<version>.yaml with the specification's own tables: every object's
// fields (name, type, length, cardinality) and every enum's values and
// openness, from the AsciiDoc sources of github.com/ocpi/ocpi.
//
//   git clone --depth 1 --branch release-2.2.1-bugfixes https://github.com/ocpi/ocpi spec-2.2.1
//   node scripts/audit.ts 2.2.1 spec-2.2.1
//
// A version can need several checkouts: 2.3.0 is its core release plus the
// Bookings and Payments extensions, each on its own branch. Their tables are
// merged, the first checkout's taking precedence. The sources this repository
// was last audited against are in AUDITED below.
// A difference that is on purpose is listed in KNOWN, with the reason, so the
// audit stays quiet about it. Exits with 1 when other differences remain.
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

/** Differences on purpose, by version, as the audit prints them, with the reason. */
const KNOWN: Record<string, Record<string, string>> = {
  "2.2.1": {},
  "2.3.0": {
    "Calendar.available_timeslots: the specification says TimeSlot +, the document Timeslot +": "The link text misspells the object: its heading is Timeslot.",
    "BookingRequest.tokens: the specification says BookingTokens *, the document BookingToken *":
      "The link text misspells the object: its heading is BookingToken.",
    "object InvoiceReconciliationRecord: in the specification, not in the document":
      "The Payments extension's invoicereconciliation module (mod_invoice_reconciliation.asciidoc) is not defined yet.",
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

interface Spec {
  objects: Map<string, SpecField[]>;
  enums: Map<string, { open: boolean; values: string[] }>;
}

/** The objects' field tables and the enums' value tables of every AsciiDoc file in the checkouts, merged. */
function readSpec(dirs: string[]): Spec {
  const spec: Spec = { objects: new Map(), enums: new Map() };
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
  }
  return spec;
}

function readCheckout(dir: string): Spec {
  const objects = new Map<string, SpecField[]>();
  const enums = new Map<string, { open: boolean; values: string[] }>();
  let open = false;
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".asciidoc"))
    .sort()) {
    const lines = readFileSync(join(dir, file), "utf8").split("\n");
    let object: string | undefined;
    let enumName: string | undefined;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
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
          const linked = LINK.exec(type)?.[1] ?? type.split(/[\s(]/)[0] ?? "";
          const base = linked === "String" ? "string" : linked;
          const max = /[([](\d+)[)\]]/.exec(type.replace(/<<[^>]*>>/g, ""))?.[1]; // string(36), sometimes CiString[36]
          fields.push({ name, type: base, card, ...(max ? { max: Number(max) } : {}) });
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
  return { objects, enums };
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

/** The objects' fields and the enums' values of a version's OpenAPI document. */
function readDocument(version: string): { objects: Map<string, OurField[]>; enums: Map<string, { open: boolean; values: string[] }> } {
  const doc = parse(readFileSync(resolve(import.meta.dirname, "..", "openapi", `${version}.yaml`), "utf8")) as {
    components: { schemas: Record<string, Schema> };
  };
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
          type: item.$ref ? item.$ref.slice(item.$ref.lastIndexOf("/") + 1) : (INLINE[item.type ?? ""] ?? ""),
          ...(list ? { list: true as const } : {}),
          ...(required.has(field) ? { required: true as const } : {}),
          ...(item.maxLength !== undefined ? { maxLength: item.maxLength } : {}),
          ...(list && prop.minItems !== undefined ? { minItems: prop.minItems } : {}),
          ...(item.maximum !== undefined ? { maximum: item.maximum } : {}),
        };
      }),
    );
  }
  return { objects, enums };
}

/** A field of ours in the specification's terms. */
function specForm(f: OurField): SpecField {
  const named = SPEC_FORM[f.type];
  const card = f.list ? (f.minItems ? "+" : "*") : f.required ? "1" : "?";
  const max = f.maxLength ?? named?.max;
  return { name: f.name, type: named?.type ?? f.type, card, ...(max !== undefined ? { max } : {}) };
}

/** Every difference between a version's OpenAPI document and its specification. */
function audit(version: string, specDirs: string[]): string[] {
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
  compared.objects = spec.objects.size;
  compared.fields = [...spec.objects.values()].reduce((n, f) => n + f.length, 0);
  compared.enums = spec.enums.size;
  return out.filter((line) => !(line in (KNOWN[version] ?? {})));
}

/** How much the last audit compared, so a run that finds nothing can be told from one that read nothing. */
const compared = { objects: 0, fields: 0, enums: 0 };

function show(f: SpecField): string {
  return `${f.type}${f.max !== undefined ? `(${f.max})` : ""} ${f.card}`;
}

if (process.argv[1] === import.meta.filename) {
  const [version, ...specDirs] = process.argv.slice(2);
  if (!version || specDirs.length === 0) {
    console.error("usage: node scripts/audit.ts <version> <checkout of github.com/ocpi/ocpi>...");
    process.exit(2);
  }
  const found = audit(version, specDirs);
  for (const line of found) console.log(line);
  const what = `${compared.objects} objects, ${compared.fields} fields and ${compared.enums} enums compared`;
  console.log(found.length === 0 ? `${version}: no differences from the specification (${what})` : `${version}: ${found.length} differences (${what})`);
  process.exit(found.length === 0 ? 0 : 1);
}
