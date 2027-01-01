// checkTariff: the problems in a tariff that its schema cannot see. A tariff
// can pass validation and still never charge what it seems to: an element
// that is never active, a component that an earlier element always hides, a
// negative tax. Each check finds what cannot be true, or a part of the tariff
// that is never used, as calculateCost reads it. What OCPI allows and is only
// unusual is not reported: an issue has no severity.

import type { Issue } from "../core/validator.ts";
import type { VersionNumber } from "../core/versions.ts";
import { validatorFor } from "../core/versions.ts";
import { type AnyPrice, type AnyRestrictions, type AnyTariff, ms, number, optional, outOfRange, restrictionsIn } from "./cost.ts";

type Add = (path: string, rule: string, message: string) => void;

/** The pairs of bounds: a minimum is inclusive, a maximum exclusive. */
const BOUNDS = [
  ["min_kwh", "max_kwh"],
  ["min_current", "max_current"],
  ["min_power", "max_power"],
  ["min_duration", "max_duration"],
] as const;

/** What starts at 0 in a session, so a maximum of 0 or less never holds. */
const FROM_ZERO = [
  ["max_kwh", "energy"],
  ["max_duration", "the duration"],
] as const;

/** What reservation time never has. */
const NOT_IN_A_RESERVATION = [
  ["min_kwh", "energy"],
  ["min_current", "current"],
  ["min_power", "power"],
] as const;

/** The issues of validate, then the numbers out of range, and when there are none, the problems that the schema cannot see. */
export function checkTariffIn(version: VersionNumber, tariff: unknown): Issue[] {
  const invalid = validatorFor(version).validate("Tariff", tariff);
  if (invalid.length > 0) return invalid;
  const t = tariff as AnyTariff;
  // The checks below read the numbers exactly, as calculateCost does: one out of range cannot be read.
  const unreadable = outOfRange(t, "");
  if (unreadable.length > 0) return unreadable;
  const issues: Issue[] = [];
  const add: Add = (path, rule, message) => issues.push({ path, rule, message });

  // "The time when this tariff becomes inactive": the end is not included.
  if (t.start_date_time !== undefined && t.end_date_time !== undefined && ms(t.end_date_time) === ms(t.start_date_time)) {
    add("end_date_time", "never_valid", "is start_date_time, and the end is exclusive: the tariff is never valid");
  }
  limits(version, t, add);

  // The elements before this one: what each prices, for which costs, and when.
  const before: { group: string; conditions: string; types: Set<string> }[] = [];
  t.elements.forEach((element, i) => {
    const r = element.restrictions;
    if (r) restrictions(r, `elements[${i}].restrictions`, add);
    // Reservation time is priced only by elements of its own kind, and a booking only by its own.
    // An element with a booking is a booking element, also with a reservation: calculateCost never applies it.
    const group = r?.booking !== undefined ? `booking ${r.booking}` : (r?.reservation ?? "");
    const conditions = conditionsOf(r);

    element.price_components.forEach((c, k) => {
      const path = `elements[${i}].price_components[${k}]`;
      const vat = optional(c.vat);
      if (vat && vat.sign() < 0) add(`${path}.vat`, "negative_tax", "is below 0: a negative tax rate");
      if (vat && vat.sign() !== 0 && version === "2.3.0" && t.tax_included === "N/A") {
        add(`${path}.vat`, "vat_not_applicable", "is given while tax_included is N/A: no tax is added");
      }
      // A FLAT is charged once, so its step_size means nothing: the specification's free tariff gives it 0.
      if (c.type !== "FLAT" && c.step_size <= 0) {
        add(`${path}.step_size`, "step_size_not_positive", `is not above 0: OCPI bills ${c.type} in blocks of step_size, so it must be 1 or more`);
      }

      // "Only one Price Component per dimension can be active": the first in its element.
      if (element.price_components.findIndex((other) => other.type === c.type) < k) {
        add(path, "never_used", `is never used: it is the second ${c.type} component of its element, and only the first is used`);
        return;
      }
      // The first element whose restrictions hold prices a dimension, so an earlier one with the same restrictions, or none, hides this one.
      const hiding = before.findIndex((e) => e.group === group && e.types.has(c.type) && (e.conditions === "" || e.conditions === conditions));
      const earlier = before[hiding];
      if (earlier) {
        const how = earlier.conditions === "" ? "with no restrictions" : "with the same restrictions";
        add(path, "never_used", `is never used: elements[${hiding}] prices ${c.type} ${how}, and comes first`);
      }
    });
    before.push({ group, conditions, types: new Set(element.price_components.map((c) => c.type)) });
  });
  return issues;
}

/** min_price and max_price: each with a tax of 0 or more, and the minimum not above the maximum. */
function limits(version: VersionNumber, t: AnyTariff, add: Add): void {
  const [excl, incl] = version === "2.2.1" ? (["excl_vat", "incl_vat"] as const) : (["before_taxes", "after_taxes"] as const);
  for (const name of ["min_price", "max_price"] as const) {
    const limit: AnyPrice | undefined = t[name];
    const net = optional(limit?.[excl]);
    const gross = optional(limit?.[incl]);
    if (net && gross && gross.compare(net) < 0) add(`${name}.${incl}`, "negative_tax", `is below ${name}.${excl}: a negative tax`);
  }
  for (const field of [excl, incl]) {
    const min = optional(t.min_price?.[field]);
    const max = optional(t.max_price?.[field]);
    if (min && max && min.compare(max) > 0) add(`min_price.${field}`, "min_above_max", `is above max_price.${field}: no price can be both`);
  }
}

/** The restrictions of one element: those that never hold, and those that OCPI leaves open. */
function restrictions(r: AnyRestrictions, at: string, add: Add): void {
  const reported = new Set<string>();
  for (const [field, what] of FROM_ZERO) {
    const max = r[field];
    if (max !== undefined && number(max).sign() <= 0) {
      add(`${at}.${field}`, "never_active", `is 0 or less, and ${what} starts at 0: the element is never active`);
      reported.add(field);
    }
  }
  for (const [minField, maxField] of BOUNDS) {
    const min = r[minField];
    const max = r[maxField];
    if (min === undefined || max === undefined || reported.has(maxField)) continue;
    if (number(min).compare(number(max)) >= 0) {
      add(`${at}.${maxField}`, "never_active", `is not above ${minField}, and the maximum is exclusive: the element is never active`);
    }
  }
  // "Tariff is valid until this day (excluding this day)."
  if (r.start_date !== undefined && r.start_date === r.end_date) {
    add(`${at}.end_date`, "never_active", "is start_date, and end_date is exclusive: the element is never active");
  }
  if (r.reservation !== undefined) {
    for (const [field, what] of NOT_IN_A_RESERVATION) {
      const min = r[field];
      if (min !== undefined && number(min).sign() > 0) {
        add(`${at}.${field}`, "never_active", `is above 0, and reservation time uses no ${what}: the element is never active`);
      }
    }
  }
  if (r.day_of_week !== undefined && r.day_of_week.length === 0) {
    add(
      `${at}.day_of_week`,
      "ambiguous",
      "is empty: OCPI reads an empty list as a missing field, so every day, while EVRF's guidelines read it as no day. Leave it out, or list the days",
    );
  }
  // "To stop at end of the day use: 00:00", so 00:00 to 00:00 is the whole day. Any other time twice is not defined.
  if (r.start_time !== undefined && r.start_time === r.end_time && r.start_time !== "00:00") {
    add(
      `${at}.end_time`,
      "ambiguous",
      "is start_time, which OCPI does not define: calculateCost reads it as the whole day, and other systems may not. Leave both out for the whole day",
    );
  }
}

/** An element's restrictions as calculateCost reads them (restrictionsIn), without its reservation or booking: empty when they always hold. */
function conditionsOf(restrictions: AnyRestrictions | undefined): string {
  const r = restrictionsIn(restrictions);
  if (!r) return "";
  const parts: string[] = [];
  const from = r.startTime ?? 0;
  const to = r.endTime ?? 1440;
  // The same start and end is the whole day, as is 00:00 to 00:00.
  if (from !== to && !(from === 0 && to === 1440)) parts.push(`time ${from} ${to}`);
  if (r.startDate !== undefined) parts.push(`from ${r.startDate}`);
  if (r.endDate !== undefined) parts.push(`until ${r.endDate}`);
  const bounds = { minKwh: r.minKwh, maxKwh: r.maxKwh, minCurrent: r.minCurrent, maxCurrent: r.maxCurrent, minPower: r.minPower, maxPower: r.maxPower };
  for (const [name, value] of Object.entries(bounds)) if (value) parts.push(`${name} ${value.n}/${value.d}`);
  if (r.minDuration !== undefined) parts.push(`minDuration ${r.minDuration}`);
  if (r.maxDuration !== undefined) parts.push(`maxDuration ${r.maxDuration}`);
  if (r.dayOfWeek) parts.push(`days ${[...new Set(r.dayOfWeek)].sort().join(" ")}`);
  return parts.join(", ");
}
