// The cost calculation, written once for every OCPI version: src/pricing/cost.ts
// reads a version's tariffs and charging periods into the form below, and
// writes the result as that version's Price. docs/reference/pricing.md
// describes each step; the rule is the specification's where it is clear, and
// that of EVPanda's hub where it is not, so both give the same price.
//
// Every number is exact (Fraction). A volume is read to the whole second, as
// step_size counts it, and money is rounded once per item, at the end.

import type { Decimal } from "../core/types.ts";
import type { Issue } from "../core/validator.ts";
import { Fraction } from "./fraction.ts";
import type { CostPart } from "./types.ts";
import type { LocalTime, Zone } from "./zone.ts";

export type Dimension = "FLAT" | "ENERGY" | "TIME" | "PARKING_TIME";

/** A tariff, as the calculation reads it. */
export interface TariffIn {
  /** Its position in the input's tariffs. */
  index: number;
  id: string;
  currency: string;
  /** 2.2.1 prices never include taxes: NO. */
  taxIncluded: "YES" | "NO" | "N/A";
  /** start_date_time and end_date_time, in milliseconds. */
  validFrom?: number | undefined;
  validUntil?: number | undefined;
  minPrice?: LimitIn | undefined;
  maxPrice?: LimitIn | undefined;
  elements: ElementIn[];
}

/** min_price or max_price: before and after taxes. */
export interface LimitIn {
  before: Fraction;
  after?: Fraction | undefined;
}

export interface ElementIn {
  components: ComponentIn[];
  restrictions?: RestrictionsIn | undefined;
}

export interface ComponentIn {
  type: Dimension;
  price: Fraction;
  vat?: Fraction | undefined;
  /** The vat as the tariff writes it, for the taxes of a 2.3.0 Price. */
  vatText?: Decimal | undefined;
  stepSize: number;
}

export interface RestrictionsIn {
  /** Minutes since midnight. An end_time of 00:00 is 1440, the end of the day. */
  startTime?: number | undefined;
  endTime?: number | undefined;
  /** YYYY-MM-DD. */
  startDate?: string | undefined;
  endDate?: string | undefined;
  minKwh?: Fraction | undefined;
  maxKwh?: Fraction | undefined;
  minCurrent?: Fraction | undefined;
  maxCurrent?: Fraction | undefined;
  minPower?: Fraction | undefined;
  maxPower?: Fraction | undefined;
  /** Seconds. */
  minDuration?: number | undefined;
  maxDuration?: number | undefined;
  /** Left out when empty: every day. */
  dayOfWeek?: readonly string[] | undefined;
  reservation?: "RESERVATION" | "RESERVATION_EXPIRES" | undefined;
  /** 2.3.0's booking restriction: the element prices a booking, which is not in charging periods. */
  booking: boolean;
}

export interface PeriodIn {
  /** start_date_time, in milliseconds. */
  start: number;
  tariffId?: string | undefined;
  dimensions: { type: string; volume: Fraction }[];
}

export interface CalculationIn {
  tariffs: TariffIn[];
  periods: PeriodIn[];
  /** When the last period ends, in milliseconds. */
  end: number;
  zone: Zone;
  /** The decimal places of money. */
  decimals: number;
  /** 2.2.1: a price component without vat has no VAT. In 2.3.0 its taxes are added later. */
  noVatMeansNone: boolean;
}

/** An amount of money: before taxes, and the taxes by rate. After taxes is the sum of both. */
export interface Money {
  before: Fraction;
  taxes: Tax[];
  /** False when before holds a price with taxes whose taxes are not known (2.3.0, tax_included YES without vat). */
  beforeKnown: boolean;
  /** False when taxes are added later (2.3.0, tax_included NO without vat). */
  afterKnown: boolean;
}

export interface Tax {
  rate?: Fraction | undefined;
  rateText?: Decimal | undefined;
  amount: Fraction;
}

export interface ItemOut {
  periodIndex: number;
  /** Milliseconds. */
  start: number;
  end: number;
  tariff: TariffIn;
  elementIndex: number;
  componentIndex: number;
  type: Dimension;
  /** Rounded: kWh to 3 places, hours to 4. */
  volume: Fraction;
  stepUp?: Fraction | undefined;
  partOf: CostPart;
  money: Money;
}

export interface LimitOut {
  tariff: TariffIn;
  type: "min_price" | "max_price";
  money: Money;
}

export interface CalculationOut {
  items: ItemOut[];
  limits: LimitOut[];
  totals: {
    money: Record<"total_cost" | CostPart, Money>;
    energy: Fraction;
    time: Fraction;
    parkingTime: Fraction;
  };
  issues: Issue[];
}

const HOUR_MS = Fraction.of(3_600_000);
export const SECOND_MS = Fraction.of(1000);
const HUNDRED = Fraction.of(100);
/** The places of an energy volume, in kWh, and of a time, in hours. */
export const ENERGY_PLACES = 3;
export const TIME_PLACES = 4;
/** The dimensions that say a period was used for more than a reservation: overtime is priced as charging or parking time. */
const USED = new Set(["ENERGY", "ENERGY_IMPORT", "TIME", "PARKING_TIME", "RESERVATION_OVERTIME"]);

/** What the calculation found it had to assume, each once. */
class Issues {
  readonly list: Issue[] = [];
  readonly #seen = new Set<string>();

  add(path: string, rule: string, message: string): void {
    const key = `${path}\u0000${rule}\u0000${message}`;
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.list.push({ path, rule, message });
  }
}

type Kind = "charging" | "parking" | "reservation";

/** A period's minimum, average and maximum current or power. */
interface Measure {
  min?: Fraction | undefined;
  avg?: Fraction | undefined;
  max?: Fraction | undefined;
}

/** The current and the power of parking and of a reservation: known, and 0. */
const IDLE: Measure = { min: Fraction.ZERO, avg: Fraction.ZERO, max: Fraction.ZERO };

/** A part of a charging period used for one thing: reservation, charging or parking. */
interface Piece {
  period: number;
  kind: Kind;
  tariff: TariffIn | undefined;
  /** A reservation that ended without charging. */
  expired: boolean;
  /** Milliseconds. */
  start: Fraction;
  length: Fraction;
  kwh: Fraction;
  current: Measure;
  power: Measure;
  /** The energy used before the piece, in kWh. */
  kwhBefore: Fraction;
  /** Seconds since charging, or the reservation, began. */
  since: Fraction;
}

/** An item while it is worked out. */
interface Item {
  period: number;
  start: Fraction;
  end: Fraction;
  tariff: TariffIn;
  element: number;
  component: number;
  price: ComponentIn;
  type: Dimension;
  reservation: boolean;
  partOf: CostPart;
  used: Fraction;
  stepUp: Fraction;
}

/** The moments where a tariff's restrictions change. */
interface Changes {
  /** Minutes of the day. */
  clock: number[];
  /** Seconds since charging began. */
  durations: number[];
  /** Energy used, in kWh. */
  kwh: Fraction[];
}

export const hours = (ms: Fraction): Fraction => ms.over(HOUR_MS);

/** OCPI's hours, read to the whole second, as milliseconds: 0.6667 hours is 40 minutes. */
export const toMs = (h: Fraction): Fraction => h.times(Fraction.of(3600)).round(0).times(SECOND_MS);

const validAt = (tariff: TariffIn, ms: number): boolean =>
  (tariff.validFrom === undefined || ms >= tariff.validFrom) && (tariff.validUntil === undefined || ms < tariff.validUntil);

/** Prices the periods. The input has been checked: see cost.ts. */
export function calculate(input: CalculationIn): CalculationOut {
  const issues = new Issues();
  const tariffOf = periodTariffs(input, issues);
  const pieces = cut(placed(read(input, tariffOf, issues)), input.zone);
  const items = priced(pieces, input.zone, issues);
  stepUp(items);
  const out = items.map((item): ItemOut => {
    const places = item.type === "ENERGY" ? ENERGY_PLACES : TIME_PLACES;
    const volume = item.used.round(places);
    const billed = item.used.plus(item.stepUp).round(places);
    return {
      periodIndex: item.period,
      start: item.start.toNumber(),
      end: item.end.toNumber(),
      tariff: item.tariff,
      elementIndex: item.element,
      componentIndex: item.component,
      type: item.type,
      volume,
      stepUp: billed.equals(volume) ? undefined : billed.minus(volume),
      partOf: item.partOf,
      money: itemMoney(item, input, issues),
    };
  });
  const limits = applyLimits(input, tariffOf, out);
  const money = {
    total_cost: sum([...out.map((i) => i.money), ...limits.map((l) => l.money)]),
    total_fixed_cost: part(out, "total_fixed_cost"),
    total_energy_cost: part(out, "total_energy_cost"),
    total_time_cost: part(out, "total_time_cost"),
    total_parking_cost: part(out, "total_parking_cost"),
    total_reservation_cost: part(out, "total_reservation_cost"),
  };
  let energy = Fraction.ZERO;
  let parkingTime = Fraction.ZERO;
  for (const period of input.periods) {
    const of = (type: string) => period.dimensions.filter((d) => d.type === type);
    const charged = of("ENERGY").length > 0 ? of("ENERGY") : of("ENERGY_IMPORT");
    for (const d of charged) energy = energy.plus(d.volume);
    for (const d of of("PARKING_TIME")) parkingTime = parkingTime.plus(d.volume);
  }
  const first = input.periods[0]?.start ?? input.end;
  return {
    items: out,
    limits,
    totals: {
      money,
      energy: energy.round(ENERGY_PLACES),
      time: hours(Fraction.of(input.end - first)).round(TIME_PLACES),
      parkingTime: parkingTime.round(TIME_PLACES),
    },
    issues: issues.list,
  };
}

// Step 2: the tariff of each period.

function periodTariffs(input: CalculationIn, issues: Issues): (TariffIn | undefined)[] {
  const { tariffs, periods } = input;
  let tariffOf: (TariffIn | undefined)[];
  if (periods.some((p) => p.tariffId !== undefined)) {
    tariffOf = periods.map((period, i) => {
      if (period.tariffId === undefined) {
        issues.add(`periods[${i}]`, "no_tariff", "has no tariff_id while other periods have one, so no tariff is relevant to it and it costs nothing");
        return undefined;
      }
      const id = period.tariffId.toLowerCase();
      return tariffs.find((t) => t.id.toLowerCase() === id);
    });
  } else {
    // The input has at least one tariff.
    let chosen = tariffs[0] as TariffIn;
    if (tariffs.length > 1) {
      const start = periods[0]?.start ?? input.end;
      const valid = tariffs.find((t) => validAt(t, start));
      chosen = valid ?? chosen;
      const why = valid ? "the first tariff valid when they start" : "the first tariff, as none is valid when they start";
      issues.add("periods", "tariff_assumed", `have no tariff_id, so tariffs[${chosen.index}] prices them: ${why}`);
    }
    tariffOf = periods.map(() => chosen);
  }
  // The periods are in order: the first that a tariff prices too early, and the first it prices too late.
  const early = new Set<TariffIn>();
  const late = new Set<TariffIn>();
  periods.forEach(({ start }, i) => {
    const tariff = tariffOf[i];
    if (!tariff) return;
    if (tariff.validFrom !== undefined && start < tariff.validFrom && !early.has(tariff)) {
      early.add(tariff);
      issues.add(`tariffs[${tariff.index}].start_date_time`, "tariff_not_valid", `is after the start of periods[${i}]: the tariff prices it before it begins`);
    }
    if (tariff.validUntil !== undefined && start >= tariff.validUntil && !late.has(tariff)) {
      late.add(tariff);
      issues.add(`tariffs[${tariff.index}].end_date_time`, "tariff_not_valid", `is not after the start of periods[${i}]: the tariff prices it after it ends`);
    }
  });
  return tariffOf;
}

// Step 3: read each period into reservation, charging and parking, in that order.

function read(input: CalculationIn, tariffOf: (TariffIn | undefined)[], issues: Issues): Piece[] {
  const { periods, end } = input;
  // usedFrom[i]: whether period i or one after it was used for more than a reservation.
  const usedFrom = periods.map((period) => period.dimensions.some((d) => USED.has(d.type) && d.volume.sign() !== 0));
  for (let i = usedFrom.length - 2; i >= 0; i--) usedFrom[i] ||= usedFrom[i + 1] === true;
  const pieces: Piece[] = [];
  periods.forEach((period, i) => {
    const start = Fraction.of(period.start);
    const length = Fraction.of((periods[i + 1]?.start ?? end) - period.start);
    const dims = new Map<string, Fraction>();
    for (const d of period.dimensions) dims.set(d.type, (dims.get(d.type) ?? Fraction.ZERO).plus(d.volume));
    const ms = (type: string) => toMs(dims.get(type) ?? Fraction.ZERO);
    const reserved = ms("RESERVATION_TIME").plus(ms("RESERVATION_EXPIRES"));
    const parking = ms("PARKING_TIME");
    let charging = ms("TIME");
    if (!dims.has("TIME") && usedFrom[0]) {
      const rest = length.minus(reserved).minus(parking);
      charging = rest.sign() > 0 ? rest : Fraction.ZERO;
      if (charging.sign() > 0) {
        const left = hours(charging).toShort(TIME_PLACES);
        issues.add(`periods[${i}].dimensions`, "time_derived", `has no TIME, so TIME is taken as ${left}: its length less its parking and reservation time`);
      }
    }
    const overtime = period.dimensions.findIndex((d) => d.type === "RESERVATION_OVERTIME");
    if (overtime >= 0) {
      issues.add(
        `periods[${i}].dimensions[${overtime}]`,
        "reservation_overtime",
        "is priced as charging or parking time: no tariff restriction prices the overtime of a reservation",
      );
    }
    const energy = dims.get("ENERGY") ?? dims.get("ENERGY_IMPORT") ?? Fraction.ZERO;
    let at = start;
    const next = (kind: Kind, ms: Fraction): Piece => {
      const piece: Piece = {
        period: i,
        kind,
        tariff: tariffOf[i],
        expired: false,
        start: at,
        length: ms,
        kwh: Fraction.ZERO,
        current: IDLE,
        power: IDLE,
        kwhBefore: Fraction.ZERO,
        since: Fraction.ZERO,
      };
      at = at.plus(ms);
      pieces.push(piece);
      return piece;
    };
    if (reserved.sign() > 0) {
      // Expired: RESERVATION_EXPIRES says so, or nothing was used after the reservation.
      next("reservation", reserved).expired = (dims.get("RESERVATION_EXPIRES")?.sign() ?? 0) !== 0 || !usedFrom[i];
    }
    // A period that used nothing still makes a charging piece, of no length: its start fee and min_price apply.
    if (charging.sign() > 0 || energy.sign() !== 0 || (reserved.sign() === 0 && parking.sign() === 0)) {
      const piece = next("charging", charging);
      piece.kwh = energy;
      piece.current = { min: dims.get("MIN_CURRENT"), avg: dims.get("CURRENT"), max: dims.get("MAX_CURRENT") };
      piece.power = { min: dims.get("MIN_POWER"), avg: dims.get("POWER"), max: dims.get("MAX_POWER") };
    }
    if (parking.sign() > 0) next("parking", parking);
  });
  return pieces;
}

/** Each piece with the energy used before it, and the seconds since charging (or the reservation) began. */
function placed(pieces: Piece[]): Piece[] {
  const charging = pieces.find((p) => p.kind !== "reservation")?.start ?? Fraction.ZERO;
  const reservation = pieces.find((p) => p.kind === "reservation")?.start ?? Fraction.ZERO;
  let kwh = Fraction.ZERO;
  return pieces.map((piece) => {
    const base = piece.kind === "reservation" ? reservation : charging;
    const kwhBefore = piece.kind === "reservation" ? Fraction.ZERO : kwh;
    if (piece.kind !== "reservation") kwh = kwh.plus(piece.kwh);
    return { ...piece, kwhBefore, since: piece.start.minus(base).over(SECOND_MS) };
  });
}

// Step 4: cut each piece where a restriction of its tariff changes.

function changesOf(tariff: TariffIn): Changes {
  const clock = new Set<number>();
  const durations = new Set<number>();
  const kwh: Fraction[] = [];
  for (const { restrictions: r } of tariff.elements) {
    if (!r) continue;
    if (r.startTime !== undefined) clock.add(r.startTime);
    if (r.endTime !== undefined) clock.add(r.endTime % 1440);
    // A date or a day changes at midnight.
    if (r.startDate !== undefined || r.endDate !== undefined || r.dayOfWeek !== undefined) clock.add(0);
    if (r.minDuration !== undefined) durations.add(r.minDuration);
    if (r.maxDuration !== undefined) durations.add(r.maxDuration);
    for (const k of [r.minKwh, r.maxKwh]) if (k && !kwh.some((x) => x.equals(k))) kwh.push(k);
  }
  return { clock: [...clock], durations: [...durations], kwh };
}

function cut(pieces: Piece[], zone: Zone): Piece[] {
  const known = new Map<TariffIn, Changes>();
  return pieces.flatMap((piece) => {
    const { tariff } = piece;
    if (!tariff) return [piece];
    const changes = known.get(tariff) ?? changesOf(tariff);
    known.set(tariff, changes);
    // Where to cut, as shares of the piece: those inside it.
    const at: Fraction[] = [];
    const add = (f: Fraction) => {
      if (f.sign() > 0 && f.compare(Fraction.ONE) < 0) at.push(f);
    };
    if (piece.length.sign() > 0) {
      const end = piece.start.plus(piece.length);
      if (changes.clock.length > 0) {
        for (const ms of zone.changes(Math.floor(piece.start.toNumber()), Math.ceil(end.toNumber()), changes.clock)) {
          add(Fraction.of(ms).minus(piece.start).over(piece.length));
        }
      }
      for (const seconds of changes.durations) add(Fraction.of(seconds).minus(piece.since).times(SECOND_MS).over(piece.length));
    }
    if (piece.kind === "charging" && piece.kwh.sign() > 0) {
      for (const kwh of changes.kwh) add(kwh.minus(piece.kwhBefore).over(piece.kwh));
    }
    if (at.length === 0) return [piece];
    at.sort((a, b) => a.compare(b));
    // Each once: two restrictions can change at the same moment.
    const once = at.filter((f, i) => i === 0 || !f.equals(at[i - 1] as Fraction));
    const bounds = [Fraction.ZERO, ...once, Fraction.ONE];
    return bounds.slice(1).map((high, i): Piece => {
      const low = bounds[i] ?? Fraction.ZERO;
      const share = high.minus(low);
      return {
        ...piece,
        start: piece.start.plus(piece.length.times(low)),
        length: piece.length.times(share),
        kwh: piece.kwh.times(share),
        kwhBefore: piece.kwhBefore.plus(piece.kwh.times(low)),
        since: piece.since.plus(piece.length.times(low).over(SECOND_MS)),
      };
    });
  });
}

// Steps 5 and 6: the element of each dimension, and its cost.

interface Found {
  element: number;
  component: number;
  price: ComponentIn;
}

/** Where the piece is priced: its tariff, and the local time at its start. */
interface At {
  tariff: TariffIn;
  local: LocalTime;
}

/** The first element with a component of the dimension whose restrictions all hold at the start of the piece. */
function find(piece: Piece, at: At, type: Dimension, issues: Issues): Found | undefined {
  const wants: (string | undefined)[] = piece.kind !== "reservation" ? [undefined] : piece.expired ? ["RESERVATION_EXPIRES", "RESERVATION"] : ["RESERVATION"];
  for (const want of wants) {
    for (const [element, { components, restrictions }] of at.tariff.elements.entries()) {
      if (restrictions?.reservation !== want) continue;
      const component = components.findIndex((c) => c.type === type);
      const price = components[component];
      if (price && holds(restrictions, element, piece, at, issues)) return { element, component, price };
    }
  }
  return undefined;
}

function holds(r: RestrictionsIn | undefined, element: number, piece: Piece, { tariff, local }: At, issues: Issues): boolean {
  if (!r) return true;
  if (r.booking) return false;
  if (r.startTime !== undefined || r.endTime !== undefined) {
    const from = r.startTime ?? 0;
    const to = r.endTime ?? 1440;
    const m = local.minute;
    // Past midnight when end_time is before start_time; all day when they are the same.
    if (from < to ? m < from || m >= to : from > to && m < from && m >= to) return false;
  }
  if (r.startDate !== undefined && local.date < r.startDate) return false;
  if (r.endDate !== undefined && local.date >= r.endDate) return false;
  if (r.dayOfWeek !== undefined && !r.dayOfWeek.includes(local.weekday)) return false;
  if (r.minKwh && piece.kwhBefore.compare(r.minKwh) < 0) return false;
  if (r.maxKwh && piece.kwhBefore.compare(r.maxKwh) >= 0) return false;
  if (r.minDuration !== undefined && piece.since.compare(Fraction.of(r.minDuration)) < 0) return false;
  if (r.maxDuration !== undefined && piece.since.compare(Fraction.of(r.maxDuration)) >= 0) return false;
  const measures: [Fraction | undefined, Measure, boolean, string, string][] = [
    [r.minCurrent, piece.current, true, "min_current", "CURRENT"],
    [r.maxCurrent, piece.current, false, "max_current", "CURRENT"],
    [r.minPower, piece.power, true, "min_power", "POWER"],
    [r.maxPower, piece.power, false, "max_power", "POWER"],
  ];
  for (const [limit, measure, atLeast, field, dimension] of measures) {
    if (!limit) continue;
    const ok = reaches(measure, limit, atLeast);
    if (ok === undefined) {
      const given = `${atLeast ? "MIN" : "MAX"}_${dimension}`;
      const rule = field.endsWith("current") ? "current_unknown" : "power_unknown";
      issues.add(
        `periods[${piece.period}].dimensions`,
        rule,
        `has no ${given}, so tariffs[${tariff.index}].elements[${element}], which has ${field}, does not apply to it`,
      );
      return false;
    }
    if (!ok) return false;
  }
  return true;
}

/**
 * Whether a period's current or power is at least limit (atLeast) or below it,
 * for the whole period: a minimum reads MIN_, a maximum MAX_, then the average.
 * Undefined when the period does not say.
 */
function reaches(m: Measure, limit: Fraction, atLeast: boolean): boolean | undefined {
  if (atLeast) {
    const value = m.min ?? m.avg;
    if (value) return value.compare(limit) >= 0;
    return m.max && m.max.compare(limit) < 0 ? false : undefined;
  }
  const value = m.max ?? m.avg;
  if (value) return value.compare(limit) < 0;
  return m.min && m.min.compare(limit) >= 0 ? false : undefined;
}

/** The element prices parking alone: its FLAT is a fixed price of parking. */
function parkingAlone(element: ElementIn | undefined): boolean {
  const has = (type: Dimension) => element?.components.some((c) => c.type === type) ?? false;
  return has("PARKING_TIME") && !has("ENERGY") && !has("TIME");
}

/**
 * For each tariff, its charging and parking together, and its reservation:
 * whether the FLAT of charging and that of parking are charged, each once, and
 * the last item of each dimension, which a later piece at the same price adds to.
 */
interface Group {
  flatCharging: boolean;
  flatParking: boolean;
  last: Map<Dimension, Item>;
}

function priced(pieces: Piece[], zone: Zone, issues: Issues): Item[] {
  const items: Item[] = [];
  const groups = new Map<string, Group>();
  for (const piece of pieces) {
    const { tariff } = piece;
    if (!tariff) continue;
    const reservation = piece.kind === "reservation";
    const key = `${tariff.index} ${reservation}`;
    const group = groups.get(key) ?? { flatCharging: false, flatParking: false, last: new Map<Dimension, Item>() };
    groups.set(key, group);
    const at: At = { tariff, local: zone.local(piece.start.toNumber()) };
    const end = piece.start.plus(piece.length);
    const item = (found: Found, type: Dimension, partOf: CostPart, used: Fraction): Item => ({
      period: piece.period,
      start: piece.start,
      end,
      tariff,
      element: found.element,
      component: found.component,
      price: found.price,
      type,
      reservation,
      partOf,
      used,
      stepUp: Fraction.ZERO,
    });
    const flat = find(piece, at, "FLAT", issues);
    if (flat) {
      const parking = !reservation && parkingAlone(tariff.elements[flat.element]);
      const charged = parking ? group.flatParking : group.flatCharging;
      if (!charged) {
        items.push(item(flat, "FLAT", reservation ? "total_reservation_cost" : parking ? "total_parking_cost" : "total_fixed_cost", Fraction.ONE));
        if (parking) group.flatParking = true;
        else group.flatCharging = true;
      }
    }
    const bill = (type: Dimension, volume: Fraction, partOf: CostPart) => {
      const found = find(piece, at, type, issues);
      // A piece that no element prices ends the item before it: the next one starts a new item.
      if (!found) {
        group.last.delete(type);
        return;
      }
      if (volume.sign() === 0) return;
      const last = group.last.get(type);
      // The same price, in the same period and without a gap: one item.
      if (last && last.period === piece.period && last.element === found.element && last.component === found.component) {
        last.used = last.used.plus(volume);
        last.end = end;
        return;
      }
      const added = item(found, type, partOf, volume);
      items.push(added);
      group.last.set(type, added);
    };
    const time = hours(piece.length);
    if (piece.kind === "charging") {
      bill("ENERGY", piece.kwh, "total_energy_cost");
      bill("TIME", time, "total_time_cost");
    } else if (piece.kind === "parking") {
      bill("PARKING_TIME", time, "total_parking_cost");
    } else {
      bill("TIME", time, "total_reservation_cost");
    }
  }
  return items;
}

// Step 7: step_size, once for the session's energy, once for its time, and once for the reservation's time.

function stepUp(items: Item[]): void {
  const lasts = new Map<string, Item>();
  for (const item of items) {
    if (item.type !== "FLAT") lasts.set(`${item.reservation} ${item.type === "ENERGY"}`, item);
  }
  for (const last of lasts.values()) {
    // Energy steps in Wh, time in seconds. With parking billed last, only parking is rounded.
    const unit = Fraction.of(last.type === "ENERGY" ? 1000 : 3600);
    let total = Fraction.ZERO;
    for (const item of items) if (item.reservation === last.reservation && item.type === last.type) total = total.plus(item.used);
    const units = total.times(unit);
    const step = Fraction.of(last.price.stepSize);
    if (step.sign() <= 0 || units.sign() <= 0) continue;
    const extra = Fraction.of(units.over(step).ceil()).times(step).minus(units);
    if (extra.sign() > 0) last.stepUp = extra.over(unit);
  }
}

// Steps 8 and 10: the taxes of each item, each amount rounded once.

function itemMoney(item: Item, input: CalculationIn, issues: Issues): Money {
  const places = input.decimals;
  const amount = item.used.plus(item.stepUp).times(item.price.price);
  const { vat, vatText } = item.price;
  const path = `tariffs[${item.tariff.index}].elements[${item.element}].price_components[${item.component}].vat`;
  const factor = vat ? Fraction.ONE.plus(vat.over(HUNDRED)) : undefined;
  switch (item.tariff.taxIncluded) {
    case "N/A":
      if (vat && vat.sign() !== 0) issues.add(path, "vat_not_applicable", "is given while tax_included is N/A: no tax is added");
      return { before: amount.round(places), taxes: [], beforeKnown: true, afterKnown: true };
    case "YES": {
      if (!factor || factor.sign() <= 0) {
        issues.add(path, "taxes_unknown", "is not given while tax_included is YES: before_taxes holds the price with taxes, whose taxes are not known");
        return { before: amount.round(places), taxes: [], beforeKnown: false, afterKnown: true };
      }
      const after = amount.round(places);
      const before = amount.over(factor).round(places);
      return { before, taxes: [{ rate: vat, rateText: vatText, amount: after.minus(before) }], beforeKnown: true, afterKnown: true };
    }
    case "NO": {
      if (!factor) return { before: amount.round(places), taxes: [], beforeKnown: true, afterKnown: input.noVatMeansNone };
      const before = amount.round(places);
      const after = amount.times(factor).round(places);
      return { before, taxes: [{ rate: vat, rateText: vatText, amount: after.minus(before) }], beforeKnown: true, afterKnown: true };
    }
  }
}

// Step 9: each tariff's min_price, then its max_price.

/** The VAT rate of every price component of the tariff, when there is one. */
function singleRate(tariff: TariffIn, noVatMeansNone: boolean): { rate: Fraction; text?: Decimal | undefined } | undefined {
  if (tariff.taxIncluded === "N/A") return { rate: Fraction.ZERO };
  let found: { rate: Fraction; text?: Decimal | undefined } | undefined;
  for (const { components } of tariff.elements) {
    for (const c of components) {
      const rate = c.vat ?? (noVatMeansNone && tariff.taxIncluded === "NO" ? Fraction.ZERO : undefined);
      if (!rate || (found && !found.rate.equals(rate))) return undefined;
      found ??= { rate, text: c.vatText };
    }
  }
  return found;
}

function applyLimits(input: CalculationIn, tariffOf: (TariffIn | undefined)[], items: ItemOut[]): LimitOut[] {
  const places = input.decimals;
  const limits: LimitOut[] = [];
  // Each tariff a period uses, also one that charged nothing: its min_price applies.
  const tariffs = [...new Set(tariffOf)].filter((t) => t !== undefined);
  for (const tariff of tariffs) {
    const mine = items.filter((i) => i.tariff === tariff).map((i) => i.money);
    const total = sum(mine);
    let before = total.before;
    let after = total.afterKnown ? afterTaxes(total) : undefined;
    const rate = singleRate(tariff, input.noVatMeansNone);
    for (const [type, limit] of [
      ["min_price", tariff.minPrice],
      ["max_price", tariff.maxPrice],
    ] as const) {
      if (!limit) continue;
      const beyond = (x: Fraction, l: Fraction) => (type === "min_price" ? x.compare(l) < 0 : x.compare(l) > 0);
      const limitBefore = limit.before.round(places);
      const limitAfter = limit.after?.round(places);
      let nextBefore = before;
      let nextAfter = after;
      if (total.beforeKnown && beyond(before, limitBefore)) {
        nextBefore = limitBefore;
        // A limit without an amount after taxes moves that amount as far, at the session's own rate of tax.
        if (limitAfter === undefined && after !== undefined) {
          if (before.sign() !== 0) nextAfter = after.times(limitBefore).over(before).round(places);
          else if (rate) nextAfter = limitBefore.times(Fraction.ONE.plus(rate.rate.over(HUNDRED))).round(places);
          else nextAfter = undefined;
        }
      }
      if (limitAfter !== undefined && nextAfter !== undefined && beyond(nextAfter, limitAfter)) nextAfter = limitAfter;
      const moved = nextBefore.minus(before);
      const sameAfter = nextAfter === undefined ? after === undefined : after !== undefined && nextAfter.equals(after);
      if (moved.sign() === 0 && sameAfter) continue;
      const taxes: Tax[] = [];
      if (nextAfter !== undefined && after !== undefined) {
        const tax = nextAfter.minus(after).minus(moved);
        if (tax.sign() !== 0) taxes.push({ rate: rate?.rate, rateText: rate?.text, amount: tax });
      }
      limits.push({ tariff, type, money: { before: moved, taxes, beforeKnown: true, afterKnown: nextAfter !== undefined } });
      before = nextBefore;
      after = nextAfter;
    }
  }
  return limits;
}

// Totals.

export function afterTaxes(money: Money): Fraction {
  return money.taxes.reduce((total, tax) => total.plus(tax.amount), money.before);
}

const rateKey = (tax: Tax): string => (tax.rate ? `${tax.rate.n}/${tax.rate.d}` : "");

/** The sum of amounts of money, with the taxes of one rate together, in the order they first appear. */
function sum(moneys: Money[]): Money {
  const taxes = new Map<string, Tax>();
  let before = Fraction.ZERO;
  for (const money of moneys) {
    before = before.plus(money.before);
    for (const tax of money.taxes) {
      const key = rateKey(tax);
      const known = taxes.get(key);
      taxes.set(key, known ? { ...known, amount: known.amount.plus(tax.amount) } : tax);
    }
  }
  return {
    before,
    taxes: [...taxes.values()],
    beforeKnown: moneys.every((m) => m.beforeKnown),
    afterKnown: moneys.every((m) => m.afterKnown),
  };
}

const part = (items: ItemOut[], name: CostPart): Money => sum(items.filter((i) => i.partOf === name).map((i) => i.money));
