// calculateCost for one OCPI version: check the input (step 1), read the
// version's objects into the engine's form, and write the result as the
// version's own Price. These are the only steps that know the version; the
// calculation between them is engine.ts, the same for every version.

import { DateTime, Decimal } from "../core/types.ts";
import type { Issue } from "../core/validator.ts";
import { FIELD_RULES } from "../core/validator.ts";
import type { VersionNumber } from "../core/versions.ts";
import { validatorFor } from "../core/versions.ts";
import { invalidObject } from "../shared/types.ts";
import type { CalculationIn, CalculationOut, ComponentIn, Dimension, ElementIn, LimitIn, Money, PeriodIn, RestrictionsIn, TariffIn } from "./engine.ts";
import { afterTaxes, calculate, ENERGY_PLACES, hours, SECOND_MS, TIME_PLACES, toMs } from "./engine.ts";
import { Fraction, RANGE } from "./fraction.ts";
import type { CdrTotalsOf, CostDetailOf, CostInputOf, CostResultOf } from "./types.ts";
import { Zone } from "./zone.ts";

/** What the reading needs of a tariff, in either version. */
export interface AnyTariff {
  id: string;
  currency: string;
  tax_included?: "YES" | "NO" | "N/A" | undefined;
  min_price?: AnyPrice | undefined;
  max_price?: AnyPrice | undefined;
  start_date_time?: string | undefined;
  end_date_time?: string | undefined;
  elements: {
    price_components: { type: Dimension; price: Decimal | number; vat?: Decimal | number | undefined; step_size: number }[];
    restrictions?: AnyRestrictions | undefined;
  }[];
}

/** 2.2.1's Price and 2.3.0's PriceLimit. */
export interface AnyPrice {
  excl_vat?: Decimal | number | undefined;
  incl_vat?: Decimal | number | undefined;
  before_taxes?: Decimal | number | undefined;
  after_taxes?: Decimal | number | undefined;
}

export interface AnyRestrictions {
  start_time?: string | undefined;
  end_time?: string | undefined;
  start_date?: string | undefined;
  end_date?: string | undefined;
  min_kwh?: Decimal | number | undefined;
  max_kwh?: Decimal | number | undefined;
  min_current?: Decimal | number | undefined;
  max_current?: Decimal | number | undefined;
  min_power?: Decimal | number | undefined;
  max_power?: Decimal | number | undefined;
  min_duration?: number | undefined;
  max_duration?: number | undefined;
  day_of_week?: string[] | undefined;
  reservation?: "RESERVATION" | "RESERVATION_EXPIRES" | undefined;
  booking?: string | undefined;
}

interface AnyPeriod {
  start_date_time: string;
  tariff_id?: string | undefined;
  dimensions: { type: string; volume: Decimal | number }[];
}

export const number = (value: Decimal | number): Fraction => Fraction.parse(String(value));
export const optional = (value: Decimal | number | undefined): Fraction | undefined => (value === undefined ? undefined : number(value));
export const ms = (value: string): number => DateTime.toDate(value).getTime();

/** HH:MM as minutes since midnight. */
const minutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Whether a number can be read exactly: Fraction.parse refuses one with too many decimal places, or too many zeros at its end. */
function inRange(value: Decimal | number): boolean {
  try {
    number(value);
    return true;
  } catch {
    return false;
  }
}

/** The restrictions that are numbers read exactly. */
const RESTRICTION_NUMBERS = ["min_kwh", "max_kwh", "min_current", "max_current", "min_power", "max_power"] as const;

/** A number that cannot be read exactly. The message says what it has, and not its value. */
const rangeIssue = (path: string): Issue => ({
  path,
  rule: "out_of_range",
  message: `is out of range: it has more than ${RANGE} decimal places, or ends in more than ${RANGE} zeros`,
});

/** An issue for each number of a tariff that calculateCost and checkTariff read, and that is out of range. at is the tariff's path. */
export function outOfRange(tariff: AnyTariff, at: string): Issue[] {
  const numbers: [string, Decimal | number | undefined][] = [];
  for (const name of ["min_price", "max_price"] as const) {
    for (const field of ["excl_vat", "incl_vat", "before_taxes", "after_taxes"] as const) numbers.push([`${name}.${field}`, tariff[name]?.[field]]);
  }
  tariff.elements.forEach((element, i) => {
    element.price_components.forEach((c, k) => {
      numbers.push([`elements[${i}].price_components[${k}].price`, c.price], [`elements[${i}].price_components[${k}].vat`, c.vat]);
    });
    for (const field of RESTRICTION_NUMBERS) numbers.push([`elements[${i}].restrictions.${field}`, element.restrictions?.[field]]);
  });
  return numbers.filter(([, value]) => value !== undefined && !inRange(value)).map(([path]) => rangeIssue(at ? `${at}.${path}` : path));
}

/** The dimensions that are durations, which cannot be negative. Energy, current and power can: power can flow to the grid. */
const DURATIONS = new Set(["TIME", "PARKING_TIME", "RESERVATION_TIME", "RESERVATION_EXPIRES", "RESERVATION_OVERTIME"]);

/** The durations that fill a period's length: reservation, charging and parking. Overtime after a reservation is charging, reported as TIME. */
const FILLING = ["RESERVATION_TIME", "RESERVATION_EXPIRES", "TIME", "PARKING_TIME"];

/** The lowest and the highest value of the same thing in a period. */
const BOUNDS = [
  ["MIN_CURRENT", "MAX_CURRENT"],
  ["MIN_POWER", "MAX_POWER"],
] as const;

/**
 * checkChargingPeriods in one version: the issues of each period by its
 * schema, and when there are none, what the periods say together. Each period
 * ends when the next starts, and the last when end says, if it is given. Paths
 * start at the list: [1].start_date_time. It never throws.
 */
export function checkPeriodsIn(version: VersionNumber, periods: unknown, options?: { end?: unknown }): Issue[] {
  if (!Array.isArray(periods)) return [{ path: "", rule: "type", message: "must be a list" }];
  // The validator's message for the same rule.
  if (periods.length === 0) return [{ path: "", rule: "min_items", message: "must have at least 1 in its list" }];
  const validator = validatorFor(version);
  const issues: Issue[] = [];
  periods.forEach((period, i) => {
    for (const issue of validator.validate("ChargingPeriod", period)) issues.push({ ...issue, path: issue.path ? `[${i}].${issue.path}` : `[${i}]` });
  });
  const end = options?.end;
  if (end !== undefined) for (const issue of validator.validate("DateTime", end)) issues.push({ ...issue, path: "end" });
  if (issues.length > 0) return issues;

  const read = periods as AnyPeriod[];
  const lastStart = read.at(-1)?.start_date_time;
  if (end !== undefined && lastStart !== undefined && ms(end as string) < ms(lastStart)) {
    issues.push({ path: "end", rule: "end_before_start", message: "is before the start of the last period" });
  }
  read.forEach((period, i) => {
    const start = ms(period.start_date_time);
    const before = read[i - 1];
    if (before && start < ms(before.start_date_time)) {
      issues.push({ path: `[${i}].start_date_time`, rule: "out_of_order", message: "is before the start of the period before it" });
    } else if (before && start === ms(before.start_date_time)) {
      issues.push({ path: `[${i}].start_date_time`, rule: "zero_length", message: "is the start of the period before it too: that period lasts no time" });
    }

    // Each type once, every volume read exactly, and no negative duration.
    const first = new Map<string, number>();
    const sums = new Map<string, Fraction>();
    let readable = true;
    period.dimensions.forEach((d, j) => {
      const at = `[${i}].dimensions[${j}]`;
      const earlier = first.get(d.type);
      if (earlier === undefined) first.set(d.type, j);
      else issues.push({ path: `${at}.type`, rule: "repeated_type", message: `is the type of dimensions[${earlier}] too: a period reports each type once` });
      if (!inRange(d.volume)) {
        issues.push(rangeIssue(`${at}.volume`));
        readable = false;
        return;
      }
      const volume = number(d.volume);
      if (DURATIONS.has(d.type) && volume.sign() < 0) {
        const value = typeof d.volume === "number" ? d.volume : d.volume.toNumber();
        issues.push({ path: `${at}.volume`, rule: "negative", message: "is below 0: a duration cannot be negative", value });
      }
      sums.set(d.type, (sums.get(d.type) ?? Fraction.ZERO).plus(volume));
    });
    if (!readable) return;

    for (const [low, high] of BOUNDS) {
      const min = sums.get(low);
      const max = sums.get(high);
      if (min && max && min.compare(max) > 0) {
        issues.push({
          path: `[${i}].dimensions[${first.get(low)}].volume`,
          rule: "min_above_max",
          message: `is above the ${high} of the period: no value can be both`,
        });
      }
    }

    // The period's times fit in its length, to the second. The last period has a length only with end.
    const next = read[i + 1]?.start_date_time ?? (end as string | undefined);
    const length = next === undefined ? undefined : Fraction.of(ms(next) - start);
    if (length === undefined || length.sign() < 0) return;
    const used = FILLING.reduce((sum, type) => sum.plus(toMs(sums.get(type) ?? Fraction.ZERO)), Fraction.ZERO);
    if (used.minus(length).compare(SECOND_MS) > 0) {
      const what = `${hours(used).toShort(TIME_PLACES)} hours of reservation, charging and parking time`;
      issues.push({
        path: `[${i}].dimensions`,
        rule: "longer_than_period",
        message: `add up to ${what}, more than the ${hours(length).toShort(TIME_PLACES)} hours the period lasts`,
      });
    }
  });
  return issues;
}

/** What periods may say and still be priced: calculateCost lists these issues in its result, and prices the periods as they are. */
const PRICED_ANYWAY = new Set(["zero_length", "repeated_type", "min_above_max", "longer_than_period"]);

/** Step 1: the options first, then the objects, then what they say together. Throws when the input cannot be priced. */
function checked(version: VersionNumber, input: CostInputOf<unknown, unknown>): { zone: Zone; decimals: number; noted: Issue[] } {
  if (typeof input !== "object" || input === null) throw new TypeError("calculateCost takes an object: { tariffs, periods, end, timeZone }");
  const { tariffs, periods, end, timeZone, decimals = 2 } = input;
  if (typeof timeZone !== "string") throw new TypeError(`timeZone must be a time zone, such as Europe/Amsterdam: got ${typeof timeZone}`);
  let zone: Zone;
  try {
    zone = new Zone(timeZone);
  } catch {
    throw new TypeError(`timeZone must be a time zone Intl knows, such as Europe/Amsterdam: got ${JSON.stringify(timeZone)}`);
  }
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 20) {
    throw new TypeError(`decimals must be a whole number from 0 to 20: got ${JSON.stringify(decimals)}`);
  }
  if (!Array.isArray(tariffs)) throw new TypeError(`tariffs must be a list of Tariff objects: got ${typeof tariffs}`);
  if (!Array.isArray(periods)) throw new TypeError(`periods must be a list of ChargingPeriod objects: got ${typeof periods}`);

  const validator = validatorFor(version);
  const issues: Issue[] = [];
  const at = (path: string, found: Issue[]) => {
    for (const issue of found) issues.push({ ...issue, path: issue.path ? `${path}.${issue.path}` : path });
  };
  tariffs.forEach((tariff, i) => {
    at(`tariffs[${i}]`, validator.validate("Tariff", tariff));
  });
  at("end", validator.validate("DateTime", end));
  // The periods are checked as checkChargingPeriods checks them, with end when it is valid. Its paths start at the list.
  const found = checkPeriodsIn(version, periods, issues.some((issue) => issue.path === "end") ? {} : { end });
  const inInput = found.map((issue) => (issue.path === "end" ? issue : { ...issue, path: `periods${issue.path}` }));
  const noted = inInput.filter((issue) => PRICED_ANYWAY.has(issue.rule));
  // What the tariffs say with the periods needs both to be read; otherwise every issue of the periods comes with the tariffs'.
  const unreadable = issues.length > 0 || found.some((issue) => (FIELD_RULES as readonly string[]).includes(issue.rule));
  issues.push(...inInput.filter((issue) => !PRICED_ANYWAY.has(issue.rule)));
  if (unreadable) throw invalidObject("calculateCost's input", issues);

  const valid = tariffs as AnyTariff[];
  const read = periods as AnyPeriod[];
  // The validator's message for the same rule.
  if (valid.length === 0) issues.push({ path: "tariffs", rule: "min_items", message: "must have at least 1 in its list" });
  const currency = valid[0]?.currency;
  valid.forEach((tariff, i) => {
    issues.push(...outOfRange(tariff, `tariffs[${i}]`));
    if (tariff.currency.toUpperCase() !== currency?.toUpperCase()) {
      issues.push({ path: `tariffs[${i}].currency`, rule: "other_currency", message: "differs from the currency of tariffs[0]", value: tariff.currency });
    }
  });
  read.forEach((period, i) => {
    const id = period.tariff_id?.toLowerCase();
    if (id !== undefined && !valid.some((t) => t.id.toLowerCase() === id)) {
      issues.push({ path: `periods[${i}].tariff_id`, rule: "unknown_tariff", message: "matches the id of no tariff in tariffs", value: period.tariff_id });
    }
  });
  if (issues.length > 0) throw invalidObject("calculateCost's input", issues);
  return { zone, decimals, noted };
}

function limitIn(price: AnyPrice | undefined): LimitIn | undefined {
  if (!price) return undefined;
  // Required in both versions: 2.2.1's excl_vat and 2.3.0's before_taxes.
  const before = (price.before_taxes ?? price.excl_vat) as Decimal | number;
  return { before: number(before), after: optional(price.after_taxes ?? price.incl_vat) };
}

/** An element's restrictions as the calculation reads them. checkTariff reads them the same way. */
export function restrictionsIn(r: AnyRestrictions | undefined): RestrictionsIn | undefined {
  if (!r) return undefined;
  return {
    startTime: r.start_time === undefined ? undefined : minutes(r.start_time),
    // "To stop at end of the day use: 00:00."
    endTime: r.end_time === undefined ? undefined : minutes(r.end_time) || 1440,
    startDate: r.start_date,
    endDate: r.end_date,
    minKwh: optional(r.min_kwh),
    maxKwh: optional(r.max_kwh),
    minCurrent: optional(r.min_current),
    maxCurrent: optional(r.max_current),
    minPower: optional(r.min_power),
    maxPower: optional(r.max_power),
    minDuration: r.min_duration,
    maxDuration: r.max_duration,
    // An empty list is every day, as OCPI reads an empty list: "it might be null, [] or the field might be omitted".
    dayOfWeek: r.day_of_week?.length ? r.day_of_week : undefined,
    reservation: r.reservation,
    booking: r.booking !== undefined,
  };
}

function tariffIn(version: VersionNumber, tariff: AnyTariff, index: number): TariffIn {
  const elements = tariff.elements.map(
    (element): ElementIn => ({
      components: element.price_components.map(
        (c): ComponentIn => ({
          type: c.type,
          price: number(c.price),
          vat: optional(c.vat),
          vatText: c.vat === undefined ? undefined : typeof c.vat === "number" ? Decimal.of(c.vat) : c.vat,
          stepSize: c.step_size,
        }),
      ),
      restrictions: restrictionsIn(element.restrictions),
    }),
  );
  return {
    index,
    id: tariff.id,
    currency: tariff.currency,
    // Required in 2.3.0.
    taxIncluded: version === "2.2.1" ? "NO" : (tariff.tax_included as "YES" | "NO" | "N/A"),
    validFrom: tariff.start_date_time === undefined ? undefined : ms(tariff.start_date_time),
    validUntil: tariff.end_date_time === undefined ? undefined : ms(tariff.end_date_time),
    minPrice: limitIn(tariff.min_price),
    maxPrice: limitIn(tariff.max_price),
    elements,
  };
}

const periodIn = (period: AnyPeriod): PeriodIn => ({
  start: ms(period.start_date_time),
  tariffId: period.tariff_id,
  dimensions: period.dimensions.map((d) => ({ type: d.type, volume: number(d.volume) })),
});

/** A moment as OCPI writes it: UTC, with milliseconds only when it has them. */
function dateTime(at: number): DateTime {
  return DateTime.of(new Date(Math.floor(at)).toISOString().replace(".000Z", "Z"));
}

/** Money as the version's Price: 2.2.1's excl_vat and incl_vat, or 2.3.0's before_taxes and taxes. */
function price(version: VersionNumber, money: Money, places: number): unknown {
  const fixed = (f: Fraction) => Decimal.of(f.toFixed(places));
  if (version === "2.2.1") {
    return money.afterKnown ? { excl_vat: fixed(money.before), incl_vat: fixed(afterTaxes(money)) } : { excl_vat: fixed(money.before) };
  }
  if (money.taxes.length === 0) return { before_taxes: fixed(money.before) };
  return {
    before_taxes: fixed(money.before),
    taxes: money.taxes.map((tax) =>
      tax.rateText === undefined ? { name: "VAT", amount: fixed(tax.amount) } : { name: "VAT", percentage: tax.rateText, amount: fixed(tax.amount) },
    ),
  };
}

/** The CDR's totals, as the version writes them. */
function totalsOf<Price>(version: VersionNumber, out: CalculationOut, places: number): CdrTotalsOf<Price> {
  const write = (money: Money) => price(version, money, places) as Price;
  const { money } = out.totals;
  return {
    total_cost: write(money.total_cost),
    total_fixed_cost: write(money.total_fixed_cost),
    total_energy: Decimal.of(out.totals.energy.toShort(ENERGY_PLACES)),
    total_energy_cost: write(money.total_energy_cost),
    total_time: Decimal.of(out.totals.time.toShort(TIME_PLACES)),
    total_time_cost: write(money.total_time_cost),
    total_parking_time: Decimal.of(out.totals.parkingTime.toShort(TIME_PLACES)),
    total_parking_cost: write(money.total_parking_cost),
    total_reservation_cost: write(money.total_reservation_cost),
  };
}

/** Steps 1 to 10: check the input, then calculate. The issues are the input's first, then the calculation's. */
function priced(version: VersionNumber, input: CostInputOf<unknown, unknown>): { out: CalculationOut; decimals: number; issues: Issue[] } {
  const { zone, decimals, noted } = checked(version, input);
  const calculation: CalculationIn = {
    tariffs: (input.tariffs as AnyTariff[]).map((tariff, i) => tariffIn(version, tariff, i)),
    periods: (input.periods as AnyPeriod[]).map(periodIn),
    end: ms(input.end),
    zone,
    decimals,
    noVatMeansNone: version === "2.2.1",
  };
  const out = calculate(calculation);
  return { out, decimals, issues: [...noted, ...out.issues] };
}

/** calculateCost in one version: what the input's charging periods cost under its tariffs. */
export function calculateCostIn<Price>(version: VersionNumber, input: CostInputOf<unknown, unknown>): CostResultOf<Price> {
  const { out, decimals, issues } = priced(version, input);
  return { totals: totalsOf<Price>(version, out, decimals), issues };
}

/** calculateCostIn with every item and limit: the same calculation. Not exported from the package: the tests read it. */
export function costDetailIn<Price>(version: VersionNumber, input: CostInputOf<unknown, unknown>): CostDetailOf<Price> {
  const { out, decimals, issues } = priced(version, input);
  const write = (money: Money) => price(version, money, decimals) as Price;
  return {
    totals: totalsOf<Price>(version, out, decimals),
    items: out.items.map((item) => {
      // The engine has rounded the volumes to these places: this only writes them.
      const places = item.type === "ENERGY" ? ENERGY_PLACES : TIME_PLACES;
      return {
        periodIndex: item.periodIndex,
        start: dateTime(item.start),
        end: dateTime(item.end),
        tariffId: item.tariff.id,
        elementIndex: item.elementIndex,
        componentIndex: item.componentIndex,
        type: item.type,
        volume: Decimal.of(item.volume.toShort(places)),
        ...(item.stepUp ? { stepUp: Decimal.of(item.stepUp.toShort(places)) } : {}),
        partOf: item.partOf,
        cost: write(item.money),
      };
    }),
    limits: out.limits.map((limit) => ({ tariffId: limit.tariff.id, type: limit.type, cost: write(limit.money) })),
    issues,
  };
}
