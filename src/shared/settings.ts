// The settings of a client and of a server, those that both have among them, and
// how they are checked: ajv checks each configuration against one schema, which
// also holds every default, and what a schema cannot say (a function, a
// validator, the identities, the registry) is checked here too. Every problem is invalid_config,
// and its message names the setting.
import type { ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import { Ajv2020 } from "ajv/dist/2020.js";
import { isRecord } from "../core/types.ts";
import type { Check, Issue, Validators, ValidatorsOf } from "../core/validator.ts";
import { FIELD_RULES, HANDSHAKE_OBJECTS, LOGIC } from "../core/validator.ts";
import { objectNames, TABLES, validatorWith } from "../core/versions.ts";
import type { Logging, ObjectsOf } from "./middleware.ts";
import { checkIdentities } from "./parties.ts";
import type { Context, SharedSettings } from "./protocol.ts";
import { errorText, quietRegistry } from "./protocol.ts";
import type { Identities, PlatformRegistry, VersionNumber } from "./types.ts";
import { OcpikitError } from "./types.ts";

/** A setting, a handler or a validator that a client or a server cannot be created with. The message names it. */
export const configError = (message: string): OcpikitError => new OcpikitError("invalid_config", message);

const ajv = new Ajv2020({ useDefaults: true, verbose: true });
// What URLs are built from: a query, a fragment, a user name or a space in it would be in the middle of each.
ajv.addFormat("http or https URL", (v) => /^https?:\/\/[^\s?#@]+$/i.test(v) && URL.canParse(v));

// The settings' schemas are written with these.
export const whole = (minimum: number, fallback: number, maximum = Number.MAX_SAFE_INTEGER) => ({ type: "integer", minimum, maximum, default: fallback });
export const flag = (fallback: boolean) => ({ type: "boolean", default: fallback });

/** The longest wait a timer takes, in milliseconds: about 24 days. */
export const LONGEST_WAIT = 2 ** 31 - 1;

/**
 * What a server and a client both take. Define it once and give it to both,
 * with what only one of them takes beside it:
 * createOcpiServer({ ...config, baseUrl, handlers }) and createOcpiClient(config).
 */
export interface OcpiConfig<V extends VersionNumber = VersionNumber> {
  /** The OCPI version spoken with every platform: "2.2.1" or "2.3.0". */
  ocpiVersion: V;
  /**
   * Your parties: for each company you act for, one party in each of its roles,
   * with its country code, party id and business details. Parties with the
   * same codes are one company, and each platform is connected to one company.
   * A list, or a function that reads it, for companies that come and go. They
   * are read from here and never stored: when a company's details change,
   * updateCredentials tells a platform.
   */
  identities: Identities;
  /**
   * Where platforms, their tokens and their parties are kept: a registry on your
   * database. memoryPlatformRegistry() is for tests and examples: it loses them
   * when the process ends.
   */
  registry: PlatformRegistry;
  /**
   * What validation adds or does differently, by object and rule:
   * { CDR: { cost_without_energy: (cdr) => ... }, Tariff: { unknown_code: false } }.
   * Every object is first validated by ocpikit: its fields, then its logic.
   * A function is a check of your own, or takes the place of the rule it is
   * named after: it returns Issue.of(path, message) when something is wrong.
   * false turns a rule off.
   */
  validators?: ValidatorsOf<ObjectsOf[V]> | undefined;
  /**
   * One line for every request and every call: true, the default, writes the
   * HTTP method, the URL without its query (for a request, its path) and the
   * HTTP status code on the console, false writes none, and a function gets the
   * line in place of the console. Warnings and errors are always written.
   */
  logging?: Logging | undefined;
  /** How long a call waits for a platform's answer, in whole milliseconds. Default 30000. */
  timeoutMs?: number | undefined;
  /**
   * How a GET is tried again after a network error, no answer in time, a 429 or
   * a 5xx: how many times in all, and how many whole milliseconds apart (a platform's
   * Retry-After comes first, a minute at most). Default 3 attempts, 1000.
   * Nothing else is sent twice.
   */
  retry?: { attempts?: number | undefined; delayMs?: number | undefined } | undefined;
  /**
   * true: calls go only to https URLs on public addresses, and redirects are
   * not followed. Default false, which allows http, localhost and private
   * addresses for local development: set it to true in production.
   */
  httpsOnly?: boolean | undefined;
  /** The largest body read from a platform, of a request or of an answer, in bytes. Default 5242880 (5 MB). */
  maxBodyBytes?: number | undefined;
}

/** Every key of OcpiConfig as a JSON Schema: typed so that a key added there must be added here. */
export const SHARED_SETTINGS: Record<keyof OcpiConfig, object> = {
  ocpiVersion: { enum: Object.keys(TABLES) },
  // Checked by sharedContext, or where it is used.
  identities: {},
  registry: { type: "object" },
  validators: { type: "object", additionalProperties: { type: "object" } },
  logging: {},
  timeoutMs: whole(1, 30_000, LONGEST_WAIT),
  retry: { type: "object", default: {}, additionalProperties: false, properties: { attempts: whole(1, 3, 10), delayMs: whole(0, 1000, LONGEST_WAIT) } },
  httpsOnly: flag(false),
  maxBodyBytes: whole(1, 5 * 1024 * 1024),
};

/** What a client and a server both work with, from the configuration of one of them and its settings, already checked. */
export function sharedContext<S extends SharedSettings>(
  { identities, registry, logging, validators }: OcpiConfig,
  settings: S,
): Omit<Context, "config" | "middleware" | "beforeCall" | "afterCall"> & { config: S } {
  const { ocpiVersion } = settings;
  const checked = identitiesFrom(ocpiVersion, identities);
  return {
    // Frozen: a server's routes and a client's checks were made from them, so a change later would hold for only part of it.
    config: Object.freeze({ ...settings, retry: Object.freeze({ ...settings.retry }) }),
    identities: checked,
    registry: quietRegistry(checkedRegistry(registry, checked)),
    logging: checkedLogging(logging),
    validator: validatorWith(ocpiVersion, checkValidators(ocpiVersion, validators)),
    listeners: new Map(),
  };
}

/** The identities of the configuration: a list is checked now, and what a function reads when it is used. */
function identitiesFrom(version: VersionNumber, given: unknown): Identities {
  if (typeof given === "function") return given as Identities;
  try {
    return checkIdentities(version, given, "config.identities");
  } catch (err) {
    throw configError(errorText(err));
  }
}

/** What a platform registry has to have (true), and what only a hub needs (false). */
const REGISTRY: Record<keyof PlatformRegistry, boolean> = {
  getPlatformById: true,
  getPlatformByToken: true,
  getPlatformByParty: true,
  savePlatform: true,
  listParties: true,
  saveParties: true,
  listConnectedClients: false,
};

/**
 * The registry of the configuration. One without a method would fail at the
 * first request, or only at the first handshake. A list of identities with a
 * hub says now that listConnectedClients is needed; a function, when the hub is used.
 */
function checkedRegistry(registry: PlatformRegistry, identities: Identities): PlatformRegistry {
  const has = (method: string): boolean => typeof registry[method as keyof PlatformRegistry] === "function";
  const missing = Object.entries(REGISTRY).flatMap(([method, required]) => (required && !has(method) ? [method] : []));
  if (missing.length > 0) throw configError(`config.registry must be a platform registry: it has no ${missing.join(", ")}`);
  if (registry.listConnectedClients !== undefined && !has("listConnectedClients")) throw configError("config.registry.listConnectedClients must be a function");
  const hub = Array.isArray(identities) ? identities.find((p) => p.role === "HUB") : undefined;
  if (hub && !has("listConnectedClients")) {
    throw configError(`config.registry has no listConnectedClients, which a hub needs: ${hub.country_code}-${hub.party_id} is one`);
  }
  return registry;
}

/** A configuration's schema: every key it may have, and those it must. */
export function settingsSchema<T>(properties: Record<string, object>, required: string[]): ValidateFunction<T> {
  return ajv.compile<T>({ type: "object", required, additionalProperties: false, properties });
}

/** Checks a configuration and applies the defaults. Every missing key is named at once, and an unknown one is refused, so a typo cannot pass silently. */
export function checkedSettings<T>(check: ValidateFunction<T>, config: unknown): T {
  // A copy: ajv writes the defaults into what it checks.
  const copy: unknown = isRecord(config) ? { ...config, ...(isRecord(config.retry) && { retry: { ...config.retry } }) } : config;
  const { required } = check.schema as { required: string[] };
  const missing = isRecord(copy) ? required.filter((key) => copy[key] === undefined).map((key) => `config.${key}`) : [];
  if (missing.length > 0) throw configError(`${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} required`);
  if (!check(copy)) throw configError(settingError(check.errors?.[0]));
  return copy;
}

/** What ajv found wrong, as the error's text: the setting, then what is wrong with it. */
function settingError(e: ErrorObject | undefined): string {
  const where = `config${e?.instancePath.replaceAll("/", ".") ?? ""}`;
  const params: Record<string, unknown> = e?.params ?? {};
  if (e?.keyword === "enum") return `${where} must be one of ${(params.allowedValues as string[]).join(", ")}`;
  if (e?.keyword === "additionalProperties") {
    const known = Object.keys((e.parentSchema as { properties: object }).properties);
    return `${where}: unknown setting ${String(params.additionalProperty)} (known: ${known.join(", ")})`;
  }
  return `${where} ${e?.message ?? "is invalid"}`;
}

/** A list of functions of the configuration, middleware or hooks: a copy, once each is a function. */
export function checkedFunctions<T>(setting: string, given: readonly T[] = []): T[] {
  // By index: a list with a hole in it has nothing to run there.
  for (let i = 0; i < given.length; i++) {
    if (typeof given[i] !== "function") throw configError(`config.${setting}[${i}] must be a function`);
  }
  return [...given];
}

/** The logging of the configuration: on unless it says otherwise. */
function checkedLogging(given: unknown = true): Logging {
  if (typeof given !== "boolean" && typeof given !== "function") throw configError("config.logging must be true, false or a function that gets each line");
  return given as Logging;
}

/** The validators of the configuration: each for an object of the version, and each a check, or false under the name of a rule. */
function checkValidators(version: VersionNumber, given: object = {}): Validators {
  const names = objectNames(version);
  const validators: Record<string, Record<string, Check<never> | false>> = {};
  // The settings' schema has made sure each is an object.
  for (const [name, rules] of Object.entries(given as Record<string, Record<string, unknown>>)) {
    const where = `config.validators.${name}`;
    if (!names.includes(name)) throw configError(`${where}: OCPI ${version} has no object ${name}`);
    if ((HANDSHAKE_OBJECTS as readonly string[]).includes(name)) throw configError(`${where}: ocpikit always validates this object itself`);
    if (name.endsWith("Patch")) throw configError(`${where}: give them for ${name.replace(/Patch$/, "")}, whose fields a PATCH carries`);
    const checked: Record<string, Check<never> | false> = {};
    for (const [rule, check] of Object.entries(rules)) {
      if (typeof check === "function") {
        checked[rule] = guarded(`${where}.${rule}`, check as Check<unknown>);
        continue;
      }
      if (check !== false) throw configError(`${where}.${rule} must be a function or false`);
      // Turning off a rule that is not there does nothing, so it is a typo.
      const known = [...FIELD_RULES, ...Object.keys(LOGIC[name] ?? {})];
      if (!known.includes(rule)) throw configError(`${where}: no rule ${rule} to turn off (there is ${known.join(", ")})`);
      checked[rule] = check;
    }
    validators[name] = checked;
  }
  return validators;
}

/** A check of the configuration as ocpikit runs it: when it fails, or returns something else than issues, the error names it. */
function guarded(where: string, check: Check<unknown>): Check<unknown> {
  return (value) => {
    let found: unknown;
    try {
      found = check(value);
    } catch (err) {
      throw new OcpikitError("validator_failed", `${where} failed: ${errorText(err)}`, { cause: err });
    }
    if (found === undefined || found === null) return undefined;
    // A check cannot wait. What an async one ends with has nobody to tell, and would end the process if it failed.
    if (found instanceof Promise) found.catch(() => undefined);
    for (const f of Array.isArray(found) ? found : [found]) {
      if (isRecord(f) && typeof f.path === "string" && typeof f.message === "string") continue;
      throw new OcpikitError("validator_failed", `${where} must return an issue, such as Issue.of("id", "is wrong"), a list of them, or undefined`);
    }
    return found as Issue | Issue[];
  };
}
