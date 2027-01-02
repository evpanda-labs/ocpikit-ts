// Compares calculateCost with the test data of TandemDrive's ocpi-tariffs, a
// cost calculator for OCPI in Rust (codeberg.org/tandemdrive/ocpi-tariffs,
// MIT or Apache-2.0), at the commit in COMPARED below:
//
//   git clone https://codeberg.org/tandemdrive/ocpi-tariffs tandem
//   git -C tandem checkout 65c9daab6da94a0f1eb6268f0415cc17da0bdcdb
//   node scripts/compare-costs.ts tandem
//
// The script only reads the checkout's JSON files. Two kinds of OCPI 2.2.1
// case there have expected totals:
//
// - A CDR, test_data/v221/real_world/<case>/cdr*.json. It is priced with the
//   tariff.json beside it, or else with its own tariffs, in its location's
//   time_zone, or else the time zone of its country, as TandemDrive does. The
//   expected totals are the CDR's own, except those that
//   output_price__<cdr>.json states under cdr_price.
// - A test run, test_data/popular/<tariff>/test_run*.json: a session that
//   TandemDrive's generator makes from a start, an end, a power and the energy
//   asked for, with the totals expected and their tolerances. The script makes
//   the same session: it charges at that power, at the current given, until
//   the energy is delivered or the session ends, then parks until the end. It
//   starts a new period wherever a price can change, as a CPO must and as
//   TandemDrive's generator does: calculateCost prices a period at its start.
//
// TandemDrive names three totals differently: total_charging_time_cost is
// total_time_cost, total_idle_time is total_parking_time, and total_idle_cost
// is total_parking_cost. A total that a case leaves out, or states as null,
// is expected to be 0. A CDR's money agrees when it is the same to 2 places,
// the places calculateCost rounds to, and its energy too. A CDR's duration
// agrees within 1 second, or 10 seconds against the CDR's own total_time, as
// TandemDrive's tests allow, and a test run's totals within its own
// tolerances. A test run's charging and parking time check the session made.
//
// A difference on purpose is in KNOWN, with the reason. The script prints
// every difference and every case it cannot price, then a summary. It exits
// with 1 when one of them is not in KNOWN, or when KNOWN lists a case that
// now agrees.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CiString, DateTime, Decimal, v221 } from "../src/index.ts";

/** The commit of codeberg.org/tandemdrive/ocpi-tariffs that calculateCost was last compared with. */
export const COMPARED = { repository: "codeberg.org/tandemdrive/ocpi-tariffs", commit: "65c9daab6da94a0f1eb6268f0415cc17da0bdcdb" };

const CREDIT =
  "outside calculateCost: OCPI negates the total_cost of a Credit CDR, and so does TandemDrive; calculateCost prices the session, and does not read credit";
const SESSION_TIME = "not valid in 2.2.1: SESSION_TIME is not a TariffDimensionType, so calculateCost throws; TandemDrive warns and leaves the component out";
const NUMBER = "not valid in 2.2.1: max_price is a number, not a Price, so calculateCost throws; TandemDrive warns and reads it as excl_vat";

/**
 * The cases that differ on purpose, or that calculateCost cannot price, by name
 * or by folder, with the reason. A choice names its place in docs/guides/costs.md.
 */
const KNOWN: Record<string, string> = {
  "real_world/periods_state_no_time/cdr":
    "a choice, Assumptions, A period without TIME: the period reports only ENERGY, for 2 hours, and calculateCost bills them as TIME; TandemDrive bills no TIME",
  "real_world/step_size/cdr1":
    "a choice, Assumptions, A period without TIME: the last period reports 2 minutes of PARKING_TIME in 5, and calculateCost bills the other 3 as TIME; TandemDrive bills no TIME",
  "real_world/codeberg_issue_228/cdr":
    "a choice, Rounding: calculateCost rounds each item, 1.6045 to 1.60 and 0.2326 to 0.23, and adds them; TandemDrive rounds the exact total, 1.8370, to 1.84",
  "real_world/credit_cdr/cdr": CREDIT,
  "real_world/025kwh_min_price/cdr3_credit_less_than_2kWh": CREDIT,
  "popular/AC-0014": SESSION_TIME,
  "popular/AC-0018": SESSION_TIME,
  "popular/AC-0019": `${SESSION_TIME}, and its max_price is a number`,
  "popular/DC-0016": SESSION_TIME,
  "popular/DC-0018": NUMBER,
};

/** The time zone TandemDrive gives a CDR whose location has none, by its country. */
const ZONES: Record<string, string> = {
  ALB: "Europe/Tirane",
  AND: "Europe/Andorra",
  AUT: "Europe/Vienna",
  BEL: "Europe/Brussels",
  BGR: "Europe/Sofia",
  BIH: "Europe/Sarajevo",
  BLR: "Europe/Minsk",
  CHE: "Europe/Zurich",
  CYP: "Europe/Nicosia",
  CZE: "Europe/Prague",
  DEU: "Europe/Berlin",
  DNK: "Europe/Copenhagen",
  ESP: "Europe/Madrid",
  EST: "Europe/Tallinn",
  FIN: "Europe/Helsinki",
  FRA: "Europe/Paris",
  GBR: "Europe/London",
  GRC: "Europe/Athens",
  HRV: "Europe/Zagreb",
  HUN: "Europe/Budapest",
  IRL: "Europe/Dublin",
  ISL: "Atlantic/Reykjavik",
  ITA: "Europe/Rome",
  LIE: "Europe/Vaduz",
  LTU: "Europe/Vilnius",
  LUX: "Europe/Luxembourg",
  LVA: "Europe/Riga",
  MCO: "Europe/Monaco",
  MDA: "Europe/Chisinau",
  MKD: "Europe/Skopje",
  MLT: "Europe/Malta",
  MNE: "Europe/Podgorica",
  NLD: "Europe/Amsterdam",
  NOR: "Europe/Oslo",
  POL: "Europe/Warsaw",
  PRT: "Europe/Lisbon",
  ROU: "Europe/Bucharest",
  RUS: "Europe/Moscow",
  SMR: "Europe/San_Marino",
  SRB: "Europe/Belgrade",
  SVK: "Europe/Bratislava",
  SVN: "Europe/Ljubljana",
  SWE: "Europe/Stockholm",
  TUR: "Europe/Istanbul",
  UKR: "Europe/Kyiv",
};

type Json = Record<string, unknown>;

/** One total a case expects: money and kWh in millionths, a duration in milliseconds. */
interface Expected {
  field: string;
  value: bigint;
  /** The largest difference that agrees, in the same unit. */
  tolerance: bigint;
  /** When given, both numbers are rounded to these places first, and must be the same. */
  places?: number | undefined;
}

interface Case {
  name: string;
  input?: v221.CostInput | undefined;
  /** Why the case cannot be priced. */
  unreadable?: string | undefined;
  expected: Expected[];
  /** What the script changed to read the case. */
  notes: string[];
  /** For a test run: the charging time of the session made, in milliseconds. */
  charging?: bigint | undefined;
}

const MILLION = 1_000_000n;
const MONEY = ["total_cost", "total_fixed_cost", "total_energy_cost", "total_time_cost", "total_parking_cost"] as const;
const DURATIONS = new Set(["total_time", "total_parking_time", "charging time"]);

/** A decimal number as a whole number of millionths, rounded half away from zero. */
function millionths(value: unknown): bigint {
  const text = String(value).trim();
  const match = /^(-?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) throw new Error(`not a number: ${text}`);
  const [, sign, whole = "", fraction = "", exponent = "0"] = match;
  const places = fraction.length - Number(exponent);
  let n = BigInt(`${whole}${fraction}` || "0") * MILLION;
  if (places > 0) n = rounded(n, 10n ** BigInt(places));
  else if (places < 0) n *= 10n ** BigInt(-places);
  return sign === "-" ? -n : n;
}

/** n divided by unit, rounded half away from zero; n is not negative. */
const rounded = (n: bigint, unit: bigint): bigint => (n * 2n + unit) / (2n * unit);

/** A number of millionths rounded to places, half away from zero, still in millionths. */
function toPlaces(n: bigint, places: number): bigint {
  const unit = 10n ** BigInt(6 - places);
  const abs = n < 0n ? -n : n;
  const out = rounded(abs, unit) * unit;
  return n < 0n ? -out : out;
}

function shown(n: bigint, field: string): string {
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  if (DURATIONS.has(field)) {
    const s = Number(abs) / 1000;
    const hh = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const ss = (s % 60).toFixed(s % 1 === 0 ? 0 : 3).padStart(2, "0");
    return `${sign}${hh}:${mm}:${ss}`;
  }
  const fraction = (abs % MILLION).toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${abs / MILLION}.${fraction.padEnd(2, "0")}`;
}

/** JSON with the lines that start with // left out, as TandemDrive writes its test data. */
function readJson(path: string): unknown {
  const lines = readFileSync(path, "utf8").split("\n");
  return JSON.parse(lines.filter((line) => !line.trimStart().startsWith("//")).join("\n"));
}

const note = (notes: string[], text: string) => {
  if (!notes.includes(text)) notes.push(text);
};

/** A date and time in UTC, as 2.2.1 writes it: TandemDrive's data also has offsets, such as +01:00. */
function utc(value: unknown, notes: string[]): DateTime {
  const text = String(value);
  if (!/[+-]\d\d:\d\d$/.test(text)) return DateTime.of(text);
  note(notes, "a date and time with an offset is written in UTC");
  return DateTime.of(new Date(Date.parse(text)).toISOString().replace(".000Z", "Z"));
}

/** A Tariff or a ChargingPeriod read as 2.2.1 reads it, or an error that lists its issues. */
function decoded(object: "Tariff" | "ChargingPeriod", value: unknown): v221.Tariff | v221.ChargingPeriod {
  const { value: read, issues } = v221.decode(object, JSON.stringify(value));
  if (issues.length > 0) throw new Error(`the ${object} is not valid: ${issues.map((i) => `${i.path || "it"} ${i.message}`).join("; ")}`);
  return read;
}

// The CDRs of test_data/v221/real_world.

/** TandemDrive's name of each total it checks of a CDR, by OCPI's name. */
const THEIRS: Record<string, string> = {
  total_time_cost: "total_charging_time_cost",
  total_parking_cost: "total_idle_time_cost",
  total_parking_time: "total_idle_time",
};

/** The totals TandemDrive checks of a CDR: those the expect file states, and otherwise the CDR's own. */
function cdrExpected(cdr: Json, stated: Json): Expected[] {
  const pick = (field: string): { value: unknown; stated: boolean } => {
    const theirs = THEIRS[field] ?? field;
    return theirs in stated ? { value: stated[theirs], stated: true } : { value: cdr[field], stated: false };
  };
  const out: Expected[] = [];
  for (const field of MONEY) {
    const money = (pick(field).value ?? {}) as Json;
    out.push({ field: `${field}.excl_vat`, value: millionths(money.excl_vat ?? 0), tolerance: 0n, places: 2 });
    if (money.incl_vat !== undefined && money.incl_vat !== null) {
      out.push({ field: `${field}.incl_vat`, value: millionths(money.incl_vat), tolerance: 0n, places: 2 });
    }
  }
  out.push({ field: "total_energy", value: millionths(pick("total_energy").value ?? 0), tolerance: 0n, places: 2 });
  for (const field of ["total_time", "total_parking_time"]) {
    const { value, stated: inFile } = pick(field);
    // Hours, compared in milliseconds.
    out.push({ field, value: (millionths(value ?? 0) * 3600n) / 1000n, tolerance: inFile ? 1000n : 10_000n });
  }
  return out;
}

function cdrCase(root: string, folder: string, file: string): Case {
  const name = `real_world/${folder}/${file.replace(/\.json$/, "")}`;
  const notes: string[] = [];
  const dir = join(root, "ocpi-tariffs/test_data/v221/real_world", folder);
  try {
    const cdr = readJson(join(dir, file)) as Json;
    const expectFile = join(dir, `output_price__${file}`);
    const stated = existsSync(expectFile) ? (((readJson(expectFile) as Json).cdr_price ?? {}) as Json) : {};
    const expected = cdrExpected(cdr, stated);
    const own = existsSync(join(dir, "tariff.json")) ? [readJson(join(dir, "tariff.json"))] : ((cdr.tariffs ?? []) as unknown[]);
    const tariffs = own.map((t) => decoded("Tariff", t) as v221.Tariff);
    const location = (cdr.cdr_location ?? cdr.location ?? {}) as Json;
    const timeZone = typeof location.time_zone === "string" ? location.time_zone : ZONES[String(location.country)];
    if (!timeZone) return { name, unreadable: `no time zone: the location has none, and none is known for ${location.country}`, expected, notes };
    const ids = new Set(tariffs.map((t) => t.id.toLowerCase()));
    const periods = ((cdr.charging_periods ?? []) as Json[]).map((p) => {
      const period: Json = { ...p, start_date_time: utc(p.start_date_time, notes) };
      // TandemDrive prices a CDR with one tariff, whatever its periods name.
      if (typeof p.tariff_id === "string" && !ids.has(p.tariff_id.toLowerCase())) {
        delete period.tariff_id;
        note(notes, "a tariff_id that names no tariff given is left out");
      }
      return decoded("ChargingPeriod", period) as v221.ChargingPeriod;
    });
    return { name, input: { tariffs, periods, end: utc(cdr.end_date_time, notes), timeZone }, expected, notes };
  } catch (err) {
    return { name, unreadable: (err as Error).message, expected: [], notes };
  }
}

// The test runs of test_data/popular.

interface Tolerant {
  value: unknown;
  tolerance?: unknown;
  tolerance_kwh?: unknown;
  tolerance_sec?: unknown;
}

/** H:MM:SS in milliseconds. */
function hms(text: string): bigint {
  const [h = 0, m = 0, s = 0] = text.split(":").map(Number);
  return BigInt(((h * 60 + m) * 60 + s) * 1000);
}

function runExpected(expect: Json): Expected[] {
  const of = (key: string) => expect[key] as Tolerant | null | undefined;
  const out: Expected[] = [];
  for (const [field, theirs] of [
    ["total_cost", "total_cost"],
    ["total_energy_cost", "total_energy_cost"],
    ["total_parking_cost", "total_idle_cost"],
  ] as const) {
    const e = of(theirs);
    const money = (e?.value ?? {}) as Json;
    const tolerance = millionths(e?.tolerance ?? 0);
    out.push({ field: `${field}.excl_vat`, value: millionths(money.excl_vat ?? 0), tolerance });
    if (money.incl_vat !== undefined && money.incl_vat !== null) out.push({ field: `${field}.incl_vat`, value: millionths(money.incl_vat), tolerance });
  }
  const energy = of("total_energy");
  out.push({ field: "total_energy", value: millionths(energy?.value ?? 0), tolerance: millionths(energy?.tolerance_kwh ?? 0) });
  for (const [field, theirs] of [
    ["charging time", "total_charging_time"],
    ["total_parking_time", "total_idle_time"],
  ] as const) {
    const e = of(theirs);
    out.push({ field, value: e ? hms(String(e.value)) : 0n, tolerance: BigInt(Number(e?.tolerance_sec ?? 0) * 1000) });
  }
  return out;
}

const at = (ms: number) => DateTime.of(new Date(ms).toISOString().replace(".000Z", "Z"));
const hoursOf = (ms: number) => Decimal.of((ms / 3_600_000).toFixed(9));
const dimension = (type: v221.CdrDimensionType, volume: unknown) => ({ type, volume: Decimal.of(String(volume)) });

const MINUTE_MS = 60_000;

/**
 * The moments inside a session where a price of the tariff can change: each
 * start_time and end_time, midnight when an element restricts dates or days,
 * each min_duration and max_duration after the start, and each min_kwh and
 * max_kwh while charging. calculateCost prices a period as things are at its
 * start, so a session is cut there into periods, as a CPO must. The local
 * clock is read once a minute: a time the clock skips splits where it jumps,
 * and a time that comes twice splits twice.
 */
function splits(tariff: v221.Tariff, s: { start: number; end: number; chargingEnd: number; kw: number; timeZone: string }): number[] {
  const clock = new Set<number>();
  const out: number[] = [];
  const minute = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
  for (const { restrictions: r } of tariff.elements) {
    if (!r || r.reservation) continue;
    if (r.start_time) clock.add(minute(r.start_time) % 1440);
    if (r.end_time) clock.add(minute(r.end_time) % 1440);
    if (r.start_date || r.end_date || (r.day_of_week && r.day_of_week.length > 0)) clock.add(0);
    for (const d of [r.min_duration, r.max_duration]) if (d !== undefined && d !== null) out.push(s.start + Number(d) * 1000);
    for (const k of [r.min_kwh, r.max_kwh]) {
      const t = s.start + Math.round((Number(String(k)) / s.kw) * 3_600_000);
      if (k !== undefined && k !== null && s.kw > 0 && t < s.chargingEnd) out.push(t);
    }
  }
  if (clock.size > 0) {
    const format = new Intl.DateTimeFormat("en-US", { timeZone: s.timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
    const local = (t: number) => {
      const p = Object.fromEntries(format.formatToParts(t).map((x) => [x.type, x.value]));
      return Number(p.hour) * 60 + Number(p.minute);
    };
    const first = Math.ceil(s.start / MINUTE_MS) * MINUTE_MS;
    let before = local(first - MINUTE_MS);
    // One step a minute, from the start to the end of the session.
    for (let t = first; t < s.end; t += MINUTE_MS) {
      const now = local(t);
      const ahead = (now - before + 1440) % 1440;
      // A jump forward splits if a time in the minutes it skips is one of the tariff's.
      const skipped = ahead > 1 && ahead < 720 && [...clock].some((m) => (m - before + 1440) % 1440 > 0 && (m - before + 1440) % 1440 <= ahead);
      if (t > s.start && (clock.has(now) || skipped)) out.push(t);
      before = now;
    }
  }
  return out;
}

function runCase(root: string, folder: string, file: string): Case {
  const name = `popular/${folder}/${file.replace(/\.json$/, "")}`;
  const dir = join(root, "ocpi-tariffs/test_data/popular", folder);
  try {
    const run = readJson(join(dir, file)) as { input: Json; expect: Json };
    const expected = runExpected(run.expect);
    const tariff = decoded("Tariff", readJson(join(dir, "tariff.json"))) as v221.Tariff;
    const { input } = run;
    const start = Date.parse(String(input.start_date_time).replace(" ", "T"));
    const end = Date.parse(String(input.end_date_time).replace(" ", "T"));
    const kw = Number(input.max_power_supply_kw);
    // Charging at full power until the energy asked for is delivered, or the session ends.
    const full = Math.round((Number(input.requested_kwh) / kw) * 3_600_000);
    const charging = Math.min(full, end - start);
    const energy = full <= end - start ? input.requested_kwh : ((kw * charging) / 3_600_000).toFixed(4);
    const id = CiString.of(tariff.id);
    const timeZone = String(input.timezone);
    // A new period wherever a price can change, as OCPI asks of a CPO and as TandemDrive's generator does.
    const bounds = splits(tariff, { start, end, chargingEnd: start + charging, kw, timeZone });
    const microKwh = Math.round(Number(energy) * 1_000_000);
    const delivered = (t: number) => (charging === 0 ? 0 : Math.round((microKwh * (Math.min(t, start + charging) - start)) / charging));
    const periods: v221.ChargingPeriod[] = [];
    const edges = [...new Set([start, ...bounds, start + charging, end])].filter((t) => t >= start && t <= end).sort((a, b) => a - b);
    for (let i = 0; i + 1 < edges.length; i++) {
      const from = edges[i] as number;
      const to = edges[i + 1] as number;
      if (to === from) continue;
      if (from < start + charging) {
        periods.push({
          start_date_time: at(from),
          dimensions: [
            dimension("ENERGY", ((delivered(to) - delivered(from)) / 1_000_000).toFixed(6)),
            { type: "TIME", volume: hoursOf(to - from) },
            dimension("MIN_CURRENT", input.max_current_supply_amp),
            dimension("MAX_CURRENT", input.max_current_supply_amp),
            dimension("MIN_POWER", input.max_power_supply_kw),
            dimension("MAX_POWER", input.max_power_supply_kw),
          ],
          tariff_id: id,
        });
      } else {
        periods.push({ start_date_time: at(from), dimensions: [{ type: "PARKING_TIME", volume: hoursOf(to - from) }], tariff_id: id });
      }
    }
    if (periods.length === 0) periods.push({ start_date_time: at(start), dimensions: [dimension("ENERGY", 0)], tariff_id: id });
    return { name, input: { tariffs: [tariff], periods, end: at(end), timeZone }, expected, notes: [], charging: BigInt(charging) };
  } catch (err) {
    return { name, unreadable: (err as Error).message, expected: [], notes: [] };
  }
}

// Comparing.

/** What calculateCost gave for each total a case can expect. */
function totalsOf(result: v221.CostResult, c: Case): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const field of MONEY) {
    const price = result.totals[field];
    out.set(`${field}.excl_vat`, millionths(price.excl_vat));
    out.set(`${field}.incl_vat`, millionths(price.incl_vat ?? price.excl_vat));
  }
  out.set("total_energy", millionths(result.totals.total_energy));
  out.set("total_time", (millionths(result.totals.total_time) * 3600n) / 1000n);
  out.set("total_parking_time", (millionths(result.totals.total_parking_time) * 3600n) / 1000n);
  if (c.charging !== undefined) out.set("charging time", c.charging);
  return out;
}

/** The cases of a checkout, in order, and the 2.2.1 CDRs whose totals TandemDrive does not check. */
function cases(root: string): { found: Case[]; skipped: number } {
  const data = join(root, "ocpi-tariffs/test_data");
  const found: Case[] = [];
  const realWorld = join(data, "v221/real_world");
  for (const folder of readdirSync(realWorld).sort()) {
    for (const file of readdirSync(join(realWorld, folder)).sort()) {
      if (/^cdr.*\.json$/.test(file)) found.push(cdrCase(root, folder, file));
    }
  }
  const popular = join(data, "popular");
  for (const folder of readdirSync(popular).sort()) {
    if (!existsSync(join(popular, folder, "tariff.json"))) continue;
    for (const file of readdirSync(join(popular, folder)).sort()) {
      if (/^test_run.*\.json$/.test(file)) found.push(runCase(root, folder, file));
    }
  }
  // The other CDRs, in fix/ and every_field_set/: TandemDrive only checks that fixing a tariff keeps their price, or that they read.
  const all = readdirSync(join(data, "v221"), { recursive: true, encoding: "utf8" });
  const skipped = all.filter((p) => !p.startsWith("real_world") && (/(^|\/)cdr[^/]*\.json$/.test(p) || /^fix\/cdr\/[^/]+\.json$/.test(p))).length;
  return { found, skipped };
}

export interface Outcome {
  name: string;
  state: "agrees" | "differs" | "unreadable";
  lines: string[];
}

/** Each case of the checkout, priced and compared. */
export function compare(root: string): { outcomes: Outcome[]; skipped: number } {
  const { found, skipped } = cases(root);
  const outcomes = found.map((c): Outcome => {
    if (!c.input) return { name: c.name, state: "unreadable", lines: [c.unreadable ?? "cannot be read"] };
    let result: v221.CostResult;
    try {
      result = v221.calculateCost(c.input);
    } catch (err) {
      return { name: c.name, state: "unreadable", lines: [`calculateCost throws: ${(err as Error).message}`] };
    }
    const got = totalsOf(result, c);
    const lines: string[] = [];
    for (const e of c.expected) {
      const ours = got.get(e.field);
      if (ours === undefined) continue;
      const [a, b] = e.places === undefined ? [ours, e.value] : [toPlaces(ours, e.places), toPlaces(e.value, e.places)];
      if ((a > b ? a - b : b - a) <= e.tolerance) continue;
      lines.push(`${e.field}: calculateCost ${shown(ours, e.field)}, TandemDrive ${shown(e.value, e.field)}`);
    }
    if (lines.length === 0) return { name: c.name, state: "agrees", lines: [] };
    const issues = result.issues.map((i) => `issue ${i.rule} at ${i.path}: ${i.message}`);
    return { name: c.name, state: "differs", lines: [...lines, ...c.notes, ...issues] };
  });
  return { outcomes, skipped };
}

const knownFor = (name: string): string | undefined => KNOWN[name] ?? KNOWN[name.slice(0, name.lastIndexOf("/"))];

if (process.argv[1] === import.meta.filename) {
  const [root] = process.argv.slice(2);
  if (!root) {
    console.error("usage: node scripts/compare-costs.ts <checkout of codeberg.org/tandemdrive/ocpi-tariffs>");
    process.exit(2);
  }
  const { outcomes, skipped } = compare(root);
  let failed = 0;
  for (const o of outcomes) {
    if (o.state === "agrees") continue;
    const known = knownFor(o.name);
    if (!known) failed++;
    console.log(`${o.name}: ${o.state === "differs" ? "differs" : "cannot be priced"}${known ? `, known: ${known}` : ""}`);
    for (const line of o.lines) console.log(`  ${line}`);
  }
  for (const key of Object.keys(KNOWN)) {
    if (!outcomes.some((o) => o.state !== "agrees" && (o.name === key || o.name.startsWith(`${key}/`)))) {
      failed++;
      console.log(`KNOWN lists ${key}, which agrees or is not in the checkout`);
    }
  }
  for (const [kind, prefix] of [
    ["CDRs", "real_world/"],
    ["Test runs", "popular/"],
  ] as const) {
    const mine = outcomes.filter((o) => o.name.startsWith(prefix));
    const count = (state: Outcome["state"]) => mine.filter((o) => o.state === state).length;
    console.log(`${kind}: ${mine.length}, of which ${count("agrees")} agree, ${count("differs")} differ and ${count("unreadable")} cannot be priced`);
  }
  console.log(`Not compared: ${skipped} other 2.2.1 CDRs, whose totals TandemDrive does not check, and test_data/v211, as ocpikit has no 2.1.1`);
  const differ = outcomes.filter((o) => o.state !== "agrees").length;
  console.log(`${COMPARED.repository} at ${COMPARED.commit.slice(0, 7)}: ${failed === 0 ? `all ${differ} differences known` : `${failed} not known`}`);
  process.exit(failed === 0 ? 0 : 1);
}
