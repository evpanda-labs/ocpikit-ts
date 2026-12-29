// The OCPI versions this package speaks. Each comes from its OpenAPI document
// (openapi/<version>.yaml, which npm run generate also writes as JSON):
//   - the tables the server and the client route by: modules, sides and
//     operations, read from the document's tags and paths. The x-ocpi- keys
//     carry what OpenAPI has no keyword for: the roles of each side, required
//     operations and dependencies;
//   - a validator per version, and reading JSON as an object of the document;
//   - validate and decode, which src/v221.ts and src/v230.ts export.
// Objects and enums are not in the tables: the validator reads them from the
// document itself (src/core/validator.ts).
import v221 from "../gen/v221/openapi.json" with { type: "json" };
import v230 from "../gen/v230/openapi.json" with { type: "json" };
import { CiString, DateTime, isRecord, parse, plain, toDecimal } from "./types.ts";
import type { Issue, Schema, Validators } from "./validator.ts";
import { neverEmpty, refName, Validator } from "./validator.ts";

// The tables.

/** An OCPI version this package speaks. */
export type VersionNumber = "2.2.1" | "2.3.0";

export interface ParamRule {
  name: string;
  /** Carried as a JSON integer, such as offset: a query value is read as a number. */
  integer?: true;
  /** The named schema of any other value, such as DateTime. */
  type?: string;
  /** What OCPI has it mean when it is left out. */
  default?: string;
  required?: true;
}

/** A request body, or the data of a successful response. */
export interface BodyRule {
  /** The named schema it holds: an object or an enum. Absent when it holds anything else, read as plain JSON. */
  object?: string;
  /** The objects it may hold: the one that validates without issues is the one read, or the one with the fewest. */
  oneOf?: readonly string[];
  list?: true;
  /** A request body that must be sent. */
  required?: true;
}

/** An HTTP method OCPI uses. */
export type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";

export interface OperationRule {
  /** The operation's name: its handler and client method, for example putLocation or listLocations. */
  name: string;
  method: Method;
  /** The path after the module's URL, for example /{country_code}/{party_id}/{location_id}. */
  path: string;
  /** Further paths a server answers the operation at. OCPI has none: getCdr has one, with the CDR's owner before its id. */
  alsoAt?: readonly string[];
  pathParams: readonly ParamRule[];
  query: readonly ParamRule[];
  paginated?: true;
  request?: BodyRule;
  response?: BodyRule;
  /** The fields of the request's object that the URL says too, each with its path parameter: { country_code: "country_code", id: "location_id" }. */
  alsoInUrl?: Readonly<Record<string, string>>;
  /** Left out when a platform implementing the side must implement the operation. */
  need?: "optional" | "conditional";
}

/** The side of a module's interface. Versions and credentials have one interface and no sides. */
export type Side = "sender" | "receiver";

interface SideRule {
  /** The roles that implement this side, for example ["CPO"]. */
  roles: readonly string[];
  /** The modules the specification says this side depends on, for example ["tariffs"]. */
  dependsOn?: readonly string[];
  operations: readonly OperationRule[];
}

/** A version's modules by identifier (locations, cdrs), and each module's sides. */
type Tables = Readonly<Record<string, Readonly<Partial<Record<Side, SideRule>>>>>;

/** Versions and credentials, which every server serves itself: each has one interface and no sides. */
type BuiltIn = Readonly<Record<string, SideRule>>;

// Reading the tables from a document.

interface Parameter {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  schema: Schema;
}

interface Operation {
  tags?: string[];
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content?: Record<string, { schema: Schema }> };
  responses?: Record<string, { content?: Record<string, { schema: Schema }> }>;
  "x-ocpi-operation": string;
  "x-ocpi-paginated"?: boolean;
  "x-ocpi-need"?: "optional" | "conditional";
}

interface Tag {
  name: string;
  "x-ocpi-module": string;
  "x-ocpi-module-name": string;
  /** Left out for versions and credentials, which have no sides. */
  "x-ocpi-side"?: Side;
  "x-ocpi-roles": string[];
  "x-ocpi-depends-on"?: string[];
}

/** An OCPI version's OpenAPI document, as this reader needs it. */
interface OcpiOpenApi {
  info: { version: string };
  tags: Tag[];
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

const METHODS = ["get", "put", "post", "patch", "delete"];

/** The tables of an OCPI version, from its OpenAPI document: the modules with sides, and the built-in ones without. */
function tablesFromOpenApi(doc: OcpiOpenApi): { modules: Tables; builtIn: BuiltIn } {
  const schemas = doc.components.schemas;
  /** The schema a $ref names, or the schema itself. */
  const resolved = (s: Schema): Schema => {
    if (!s.$ref) return s;
    const target = schemas[refName(s.$ref)];
    if (!target) throw new Error(`${s.$ref} names no schema`);
    return target;
  };
  const named = (s: Schema): string | undefined => (s.$ref ? refName(s.$ref) : undefined);
  const body = (s: Schema | undefined, required?: boolean): BodyRule | undefined => {
    if (!s) return undefined;
    const list = s.type === "array";
    const item = list ? (s.items ?? {}) : s;
    if (item.$ref) resolved(item);
    const oneOf = item.oneOf?.map(named).filter((n): n is string => n !== undefined);
    return compact({
      object: named(item),
      oneOf: oneOf?.length ? oneOf : undefined,
      list: list ? (true as const) : undefined,
      required: required ? (true as const) : undefined,
    });
  };
  const param = ({ name, schema, required }: Parameter): ParamRule => {
    const integer = resolved(schema).type === "integer" ? (true as const) : undefined;
    return compact({ name, integer, type: named(schema), default: schema.default, required: required ? (true as const) : undefined });
  };

  /** The fields of a request's object, or of the object a PATCH is of, that repeat a path parameter. The last one is the object's id: {evse_uid} is its uid. */
  const alsoInUrl = (pathParams: readonly ParamRule[], request: BodyRule | undefined): Record<string, string> | undefined => {
    const fields = schemas[request?.object?.replace(/Patch$/, "") ?? ""]?.properties ?? {};
    const repeated = pathParams.flatMap(({ name }, i) => {
      const id = i === pathParams.length - 1 ? name.replace(/^.*_/, "") : name;
      const field = [name, id].find((f) => fields[f]);
      return field ? [[field, name]] : [];
    });
    return repeated.length > 0 ? Object.fromEntries(repeated) : undefined;
  };

  const tags = new Map(doc.tags.map((t) => [t.name, t]));
  const modules: Record<string, Partial<Record<Side, SideRule>>> = {};
  const builtIn: Record<string, SideRule> = {};
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const tag = tags.get(op.tags?.[0] ?? "");
      if (!tag) throw new Error(`${method.toUpperCase()} ${path} has no tag naming its module`);
      const id = tag["x-ocpi-module"];
      const side = tag["x-ocpi-side"];
      const fresh = (): SideRule => compact({ roles: tag["x-ocpi-roles"], dependsOn: tag["x-ocpi-depends-on"], operations: [] });
      let sideRule: SideRule;
      if (side) {
        modules[id] ??= {};
        modules[id][side] ??= fresh();
        sideRule = modules[id][side];
      } else {
        // Versions and credentials have no sides.
        builtIn[id] ??= fresh();
        sideRule = builtIn[id];
      }
      const prefix = side ? `/${side}/${id}` : `/${id}`;
      const tail = path.startsWith(prefix) ? path.slice(prefix.length) : path;
      // A second path with an operation's name is that operation at one more URL.
      const first = sideRule.operations.find((o) => o.name === op["x-ocpi-operation"]);
      if (first) {
        if (first.method !== method.toUpperCase()) throw new Error(`${first.name} is ${first.method} at one path and ${method.toUpperCase()} at ${path}`);
        (first as { alsoAt?: string[] }).alsoAt = [...(first.alsoAt ?? []), tail];
        continue;
      }
      const params = op.parameters ?? [];
      const pathParams = params.filter((p) => p.in === "path").map(param);
      const request = body(op.requestBody?.content?.["application/json"]?.schema, op.requestBody?.required);
      (sideRule.operations as OperationRule[]).push(
        compact({
          name: op["x-ocpi-operation"],
          method: method.toUpperCase() as OperationRule["method"],
          path: tail,
          pathParams,
          query: params.filter((p) => p.in === "query").map(param),
          paginated: op["x-ocpi-paginated"] ? (true as const) : undefined,
          request,
          alsoInUrl: alsoInUrl(pathParams, request),
          response: body(op.responses?.["200"]?.content?.["application/json"]?.schema),
          need: op["x-ocpi-need"],
        }),
      );
    }
  }

  return { modules, builtIn };
}

/** Drops absent values, which the tables leave out. */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

// The versions.

const DOCUMENTS: Record<VersionNumber, OcpiOpenApi> = { "2.2.1": v221 as unknown as OcpiOpenApi, "2.3.0": v230 as unknown as OcpiOpenApi };

const READ = { "2.2.1": tablesFromOpenApi(DOCUMENTS["2.2.1"]), "2.3.0": tablesFromOpenApi(DOCUMENTS["2.3.0"]) };

/** Each version's modules, sides and operations, read from its document. */
export const TABLES: Readonly<Record<VersionNumber, Tables>> = { "2.2.1": READ["2.2.1"].modules, "2.3.0": READ["2.3.0"].modules };

/** Each version's versions and credentials modules, read from its document. */
export const BUILT_IN: Readonly<Record<VersionNumber, BuiltIn>> = { "2.2.1": READ["2.2.1"].builtIn, "2.3.0": READ["2.3.0"].builtIn };

/** A version's validator: its fields, by the document, and ocpikit's own logic. */
export function validatorFor(version: VersionNumber): Validator {
  return validatorWith(version, {});
}

/** A version's validator with what a server adds to it and overrides in it. */
export function validatorWith(version: VersionNumber, own: Validators): Validator {
  return new Validator(DOCUMENTS[version], (object, value) => readObject(version, object, value), own);
}

/** The names of a version's objects: the schemas with fields. */
export function objectNames(version: VersionNumber): string[] {
  return Object.entries(DOCUMENTS[version].components.schemas).flatMap(([name, schema]) => (schema.properties ? [name] : []));
}

/**
 * Reads a parsed value as the named object of a version: every OCPI number
 * field becomes a Decimal, every other number a plain number, and fields the
 * object does not define are kept. A field that is null is left out, which in
 * OCPI is the same, so an optional field is there or undefined, as its type
 * says. Not in a PATCH, where a field left out stays as it was: there null
 * makes an optional field empty, and is kept.
 */
export function readObject(version: VersionNumber, object: string, raw: unknown): unknown {
  const { schemas } = DOCUMENTS[version].components;
  if (!schemas[object]) throw new Error(`OCPI ${version} has no object ${object}`);
  const read = (schema: Schema | undefined, value: unknown): unknown => {
    if (schema?.$ref === "#/components/schemas/Decimal") return toDecimal(value);
    if (schema?.$ref) return read(schemas[refName(schema.$ref)], value);
    if (Array.isArray(value)) return value.map((item: unknown) => read(schema?.items, item));
    if (isRecord(value)) {
      const fields = Object.entries(value).filter(([key, v]) => v !== null || !schema?.properties?.[key]);
      // Built from entries, so every key, __proto__ included, is an own field.
      return Object.fromEntries(fields.map(([key, v]) => [key, read(schema?.properties?.[key], v)]));
    }
    return plain(value);
  };
  // By its name, so that a bare Decimal is read as one too.
  const value = read({ $ref: `#/components/schemas/${object}` }, raw);
  if (!object.endsWith("Patch") || !isRecord(raw) || !isRecord(value)) return value;
  const { properties = {}, required = [] } = schemas[object];
  const stays = [...required, ...neverEmpty(DOCUMENTS[version], object)];
  const emptied = Object.entries(raw).filter(([field, v]) => v === null && Object.hasOwn(properties, field) && !stays.includes(field));
  return { ...value, ...Object.fromEntries(emptied) };
}

// What every version offers on top of its generated types: validating a value
// as one of its objects, reading JSON as one of its objects, and OCPI's rules
// for an object that is changed in part (patch, withEvse, withConnector, and
// withCalendar for OCPI 2.3.0's bookings).

/** A value read from JSON, and what validating it found. */
export interface Decoded<T> {
  /** The value, with numbers exact. Returned even when issues were found. */
  value: T;
  /** The issues, sorted by path and then rule. Empty when the value is valid. */
  issues: Issue[];
}

/** What each version has for its objects: validate, decode and patch. */
export interface VersionFunctions<Objects> {
  /** Validates a value as the named object. */
  validate: (object: keyof Objects & string, value: unknown) => Issue[];
  /**
   * Reads JSON as the named object: parsed with numbers exact, validated, and
   * typed. The value is returned whatever the issues, so the caller decides
   * what to accept.
   */
  decode: <K extends keyof Objects & string>(object: K, json: string) => Decoded<Objects[K]>;
  /**
   * The object after a PATCH, by OCPI's rules: a field the PATCH carries takes
   * the place of the object's, one it carries as null is left out from then on,
   * and every other field stays. One list is added to and not replaced: the
   * charging_periods of a Session. Nothing is
   * validated here, and the object given is not changed.
   */
  patch: <K extends Patchable<Objects>>(object: K, current: Objects[K], fields: PatchOf<Objects, K>) => Objects[K];
}

/** The objects OCPI has a PATCH for: those with an object for its fields beside them, as Session has SessionPatch. */
type Patchable<Objects> = { [K in keyof Objects & string]: `${K}Patch` extends keyof Objects ? K : never }[keyof Objects & string];

/** The fields a PATCH of an object may carry. */
type PatchOf<Objects, K extends string> = `${K}Patch` extends keyof Objects ? Objects[`${K}Patch`] : never;

/**
 * The lists a PATCH adds to, by object. OCPI on a Session: "this SHALL be
 * processed as a request to add all the ChargingPeriod objects to the existing
 * Session object", and a PATCH without the list, or with an empty one, leaves
 * it as it is.
 */
const ADDED: Readonly<Record<string, readonly string[]>> = { Session: ["charging_periods"] };

function patched(object: string, current: object, fields: object): object {
  // By entries, so that every key, __proto__ included, stays an own field (as readObject keeps it).
  const next = new Map<string, unknown>(Object.entries(current));
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue; // left out
    const had = next.get(field);
    if (ADDED[object]?.includes(field)) {
      if (Array.isArray(value) && value.length > 0) next.set(field, [...(Array.isArray(had) ? had : []), ...value]);
    } else if (value === null) {
      next.delete(field);
    } else {
      next.set(field, value);
    }
  }
  return Object.fromEntries(next);
}

/** What withEvse, withConnector and withCalendar read of an OCPI object. */
interface Dated {
  last_updated: DateTime;
}

/** The later of two last_updated values: when an object or a part of it last changed, also when two changes arrive in the wrong order. */
const later = (one: DateTime, other: DateTime): DateTime => (DateTime.toDate(one) > DateTime.toDate(other) ? one : other);

/** A list with an item in place of the one with its id, or added when there is none. */
function withItem<T>(list: readonly T[] | undefined = [], item: T, id: (item: T) => string): T[] {
  const at = list.findIndex((one) => CiString.equals(id(one), id(item)));
  return at < 0 ? [...list, item] : list.with(at, item);
}

/**
 * A location with an EVSE put in: in place of the one with its uid, or added
 * when there is none. The location's last_updated becomes the EVSE's, unless
 * it is later already, which OCPI has a receiver do when an EVSE is sent on
 * its own. That is a PUT of an EVSE; for a PATCH, give it the patched one:
 * withEvse(location, patch("EVSE", evse, fields)).
 */
export function withEvse<L extends Dated & { evses?: E[] | undefined }, E extends Dated & { uid: string }>(location: L, evse: E): L {
  return { ...location, evses: withItem(location.evses, evse, (e) => e.uid), last_updated: later(location.last_updated, evse.last_updated) };
}

/**
 * An EVSE with a connector put in: in place of the one with its id, or added
 * when there is none. The EVSE's last_updated moves on to the connector's, and
 * its location's must too: withEvse(location, withConnector(evse, connector)).
 */
export function withConnector<E extends Dated & { connectors: C[] }, C extends Dated & { id: string }>(evse: E, connector: C): E {
  return { ...evse, connectors: withItem(evse.connectors, connector, (c) => c.id), last_updated: later(evse.last_updated, connector.last_updated) };
}

/**
 * A booking location with a calendar put in: in place of the one with its id,
 * or added when there is none. The booking location's last_updated moves on to
 * the calendar's, which OCPI has a receiver do when one is sent on its own.
 */
export function withCalendar<L extends Dated & { calendars?: C[] | undefined }, C extends Dated & { id: string }>(location: L, calendar: C): L {
  return { ...location, calendars: withItem(location.calendars, calendar, (c) => c.id), last_updated: later(location.last_updated, calendar.last_updated) };
}

export function versionFunctions<Objects>(version: VersionNumber): VersionFunctions<Objects> {
  // Asked for when it is used: importing ocpikit then compiles neither version's schemas.
  const validator = () => validatorFor(version);
  return {
    validate: (object, value) => validator().validate(object, value),
    decode: <K extends keyof Objects & string>(object: K, json: string): Decoded<Objects[K]> => {
      const raw = parse(json);
      return { value: readObject(version, object, raw) as Objects[K], issues: validator().validate(object, raw) };
    },
    patch: <K extends Patchable<Objects>>(object: K, current: Objects[K], fields: PatchOf<Objects, K>): Objects[K] =>
      patched(object, current as object, fields as object) as Objects[K],
  };
}
