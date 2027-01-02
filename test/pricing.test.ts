// calculateCost, against the specification: every example the Tariffs and
// CDRs modules price, in the scenario their text describes, then the rules
// that the examples leave open, as docs/reference/pricing.md decides them.
// The example tariffs are the specification's files, unchanged
// (test/pricing/SOURCE.md). Every case runs in OCPI 2.2.1 and 2.3.0, which
// must give the same numbers.
//
// Times are written in UTC. Amsterdam, the time zone of every case, is UTC+2
// until 25 October 2026 at 03:00 and UTC+1 after it. 20 October 2026 is a
// Tuesday.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { CiString, DateTime, Decimal, type Issue, OcpikitError, v221, v230 } from "../src/index.ts";
import { costDetailIn } from "../src/pricing/cost.ts";
import { Fraction, RANGE } from "../src/pricing/fraction.ts";
import type { CostDetailOf } from "../src/pricing/types.ts";

type Version = "2.2.1" | "2.3.0";
type Tariff = v221.Tariff | v230.Tariff;
type Price = v221.Price | v230.Price;
/** calculateCost's result with its items and limits, which the tests check it by. */
type Result = CostDetailOf<Price>;

const VERSIONS: readonly Version[] = ["2.2.1", "2.3.0"];
const ZONE = "Europe/Amsterdam";
const HERE = join(import.meta.dirname, "pricing");

/** A moment, minutes after a UTC time. */
function at(utc: string, minutes = 0): DateTime {
  return DateTime.of(new Date(Date.parse(utc) + minutes * 60_000).toISOString().replace(".000Z", "Z"));
}

/** A charging period: its start, its dimensions by type, and its tariff_id. */
function period(start: DateTime, dimensions: Record<string, number | string>, tariffId?: string): v230.ChargingPeriod {
  return {
    start_date_time: start,
    dimensions: Object.entries(dimensions).map(([type, volume]) => ({ type: type as v230.CdrDimensionType, volume: Decimal.of(String(volume)) })),
    ...(tariffId === undefined ? {} : { tariff_id: CiString.of(tariffId) }),
  };
}

/** One of the specification's example tariffs, read as the version reads it. */
function example(version: Version, name: string): Tariff {
  const json = readFileSync(join(HERE, version, `${name}.json`), "utf8");
  const { value, issues } = version === "2.2.1" ? v221.decode("Tariff", json) : v230.decode("Tariff", json);
  assert.deepEqual(issues, [], `${version} ${name}`);
  return value;
}

/** A tariff of the test's own: its elements, in either version. In 2.3.0 its prices are without taxes unless extra says otherwise. */
function tariff(version: Version, elements: unknown[], extra: Record<string, unknown> = {}): Tariff {
  const own = { country_code: "NL", party_id: "TNM", id: "T1", currency: "EUR", elements, last_updated: "2026-10-01T00:00:00Z" };
  const json = JSON.stringify(version === "2.2.1" ? { ...own, ...extra } : { ...own, tax_included: "NO", ...extra });
  const { value, issues } = version === "2.2.1" ? v221.decode("Tariff", json) : v230.decode("Tariff", json);
  assert.deepEqual(issues, [], json);
  return value;
}

/** min_price or max_price, as the version names its fields. */
function limit(version: Version, before: number, after?: number): Record<string, number> {
  const [b, a] = version === "2.2.1" ? ["excl_vat", "incl_vat"] : ["before_taxes", "after_taxes"];
  return after === undefined ? { [b]: before } : { [b]: before, [a]: after };
}

interface Input {
  tariffs: Tariff[];
  periods: v230.ChargingPeriod[];
  end: DateTime;
  decimals?: number;
  timeZone?: string;
}

/** The issues of the invalid_object that a calculation throws. */
function thrown(calculate: () => unknown): Issue[] {
  try {
    calculate();
  } catch (e) {
    if (e instanceof OcpikitError && e.code === "invalid_object") return e.issues;
    throw e;
  }
  assert.fail("did not throw");
}

/** The calculation of calculateCost, with the items and limits it leaves out of its result. */
function cost(version: Version, { tariffs, periods, end, decimals, timeZone = ZONE }: Input): Result {
  return costDetailIn<Price>(version, { tariffs, periods, end, timeZone, decimals });
}

/** A decimal number's text as a whole number of units of 10 to the minus places. */
function scaled(n: string, places: number): bigint {
  const [whole = "0", fraction = ""] = n.replace("-", "").split(".");
  const value = BigInt(whole + fraction.padEnd(places, "0"));
  return n.startsWith("-") ? -value : value;
}

const placesOf = (...numbers: string[]): number => Math.max(0, ...numbers.map((n) => n.split(".")[1]?.length ?? 0));

/** The exact sum of decimal numbers, as text. */
function add(...numbers: string[]): string {
  const places = placesOf(...numbers);
  const total = numbers.reduce((sum, n) => sum + scaled(n, places), 0n);
  const digits = (total < 0n ? -total : total).toString().padStart(places + 1, "0");
  const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
  return total < 0n ? `-${text}` : text;
}

/** A Price before and after taxes, in either version. In 2.3.0, after is before_taxes plus the taxes it lists. */
function amounts(price: Price): { before: string; after: string } {
  if ("excl_vat" in price) return { before: String(price.excl_vat), after: String(price.incl_vat ?? price.excl_vat) };
  return { before: String(price.before_taxes), after: add(String(price.before_taxes), ...(price.taxes ?? []).map((t) => String(t.amount))) };
}

/** Whether two decimal texts are the same number: "5.5" and "5.50" are. */
const same = (a: string, b: string): boolean => scaled(a, placesOf(a, b)) === scaled(b, placesOf(a, b));

function assertTotal(result: Result, before: string, after: string, what: string): void {
  const total = amounts(result.totals.total_cost);
  assert.ok(same(total.before, before) && same(total.after, after), `${what}: ${total.before} / ${total.after}, expected ${before} / ${after}`);
}

/** The rules every result keeps: each total is the sum of its items, and total_cost of all items and limits. */
function assertAddsUp(result: Result, what: string): void {
  const parts = ["total_fixed_cost", "total_energy_cost", "total_time_cost", "total_parking_cost", "total_reservation_cost"] as const;
  for (const name of parts) {
    const items = result.items.filter((i) => i.partOf === name).map((i) => amounts(i.cost));
    const total = amounts(result.totals[name]);
    assert.ok(same(total.before, add("0", ...items.map((i) => i.before))), `${what}: ${name} before taxes is not the sum of its items`);
    assert.ok(same(total.after, add("0", ...items.map((i) => i.after))), `${what}: ${name} after taxes is not the sum of its items`);
  }
  const all = [...result.items.map((i) => amounts(i.cost)), ...result.limits.map((l) => amounts(l.cost))];
  const total = amounts(result.totals.total_cost);
  assert.ok(same(total.before, add("0", ...all.map((a) => a.before))), `${what}: total_cost before taxes is not the sum of its items and limits`);
  assert.ok(same(total.after, add("0", ...all.map((a) => a.after))), `${what}: total_cost after taxes is not the sum of its items and limits`);
}

/** A case of the specification: what it says the session costs. */
interface Case {
  name: string;
  tariff: (version: Version) => Tariff;
  periods: v230.ChargingPeriod[];
  end: DateTime;
  /** The specification's figures, before and after taxes, which money to 4 places gives exactly. */
  exact: [string, string];
  /** The same at the default 2 places, where rounding each item once gives another cent. */
  cents?: [string, string];
  /** 2.3.0 only. */
  only230?: boolean;
}

const T0 = "2026-10-20T08:00:00Z"; // Tuesday 10:00 in Amsterdam
const MONDAY = "2026-10-26T08:30:00Z"; // 09:30 in Amsterdam
const SATURDAY = "2026-10-24T11:30:00Z"; // 13:30 in Amsterdam
/** A Tuesday in Amsterdam, at a local time HH:MM, in October 2026 (UTC+2). */
const local = (clock: string, minutes = 0) => at(`2026-10-20T${String(Number(clock.slice(0, 2)) - 2).padStart(2, "0")}:${clock.slice(3)}:00Z`, minutes);

const charged = (kwh: number | string): Pick<Case, "periods" | "end"> => ({ periods: [period(at(T0), { ENERGY: kwh, TIME: 1 })], end: at(T0, 60) });
const file = (name: string) => (version: Version) => example(version, name);

const SPEC: Case[] = [
  { name: "0.25 per kWh (tariff 16)", tariff: file("tariff_8_simple_025kwh"), ...charged(20), exact: ["5.00", "5.50"] },
  { name: "0.25 per kWh and a start fee (tariff 17)", tariff: file("tariff_9_025kwh_start"), ...charged(20), exact: ["5.50", "6.10"] },
  { name: "a minimum price, above it", tariff: file("tariff_12_025kwh_min_price"), ...charged(20), exact: ["5.00", "5.50"] },
  { name: "a minimum price, below it", tariff: file("tariff_12_025kwh_min_price"), ...charged(1), exact: ["0.50", "0.55"] },
  {
    name: "a start fee, energy and parking billed per 15 minutes",
    tariff: file("tariff_10_025kwh_parking_start"),
    periods: [period(at(T0), { ENERGY: 20, TIME: 1 }), period(at(T0, 60), { PARKING_TIME: 0.6667 })],
    end: at(T0, 100),
    exact: ["7.00", "7.90"],
  },
  { name: "a maximum price, above it", tariff: file("tariff_6_025kwh_start_max_price"), ...charged(50), exact: ["10.00", "11.00"] },
  { name: "a maximum price, below it", tariff: file("tariff_6_025kwh_start_max_price"), ...charged(30), exact: ["8.00", "8.85"] },
  {
    name: "2 per hour",
    tariff: file("tariff_1_simple_2hour"),
    periods: [period(at(T0), { ENERGY: 10, TIME: 2.5 })],
    end: at(T0, 150),
    exact: ["5.00", "5.50"],
  },
  {
    name: "North American, taxes added later",
    tariff: file("tariff_19_simple_north_american_exclusive"),
    periods: [period(at(T0), { ENERGY: 10, TIME: 2.5 })],
    end: at(T0, 150),
    exact: ["5.00", "5.00"],
    only230: true,
  },
  {
    name: "North American, taxes included",
    tariff: file("tariff_20_simple_north_american_inclusive"),
    periods: [period(at(T0), { ENERGY: 10, TIME: 2.5 })],
    end: at(T0, 150),
    exact: ["5.25", "5.25"],
    only230: true,
  },
  {
    name: "3 per hour and 5 per hour parking",
    tariff: file("tariff_13_simple_3hour_5parking"),
    periods: [period(at(T0), { ENERGY: 30, TIME: 2.5 }), period(at(T0, 150), { PARKING_TIME: 0.7 })],
    end: at(T0, 192),
    exact: ["11.25", "12.75"],
  },
  {
    name: "ad hoc, 1.90 per hour at 5.2%",
    tariff: file("tariff_2_alt_text"),
    periods: [period(at(T0), { ENERGY: 10, TIME: 2.5 })],
    end: at(T0, 150),
    exact: ["4.75", "4.997"],
    cents: ["4.75", "5.00"],
  },
  // 2.2.1 says 5.13 for the energy; 2.3.0's table says 5.11, without the step of 100 Wh that its own tariff has.
  {
    name: "energy in steps of 100 Wh",
    tariff: file("tariff_3_alt_url"),
    periods: [period(at(T0), { ENERGY: 20.45, TIME: 1 })],
    end: at(T0, 60),
    exact: ["5.625", "6.2375"],
    cents: ["5.63", "6.24"],
  },
  {
    name: "the complex tariff, Monday morning at 16 A",
    tariff: file("tariff_4_complex"),
    periods: [period(at(MONDAY), { ENERGY: 25, TIME: 2.75, MAX_CURRENT: 16 }), period(at(MONDAY, 165), { PARKING_TIME: 0.7 })],
    end: at(MONDAY, 207),
    exact: ["9.00", "10.30"],
    cents: ["9.00", "10.31"],
  },
  // The released text says 12.28 and 13.861: it bills 1.9 hours at 1.20, not at the tariff's 1.25. Fixed on the specification's branch 2.3.0/core, commit 8315f9d.
  {
    name: "the complex tariff, Saturday afternoon at 43 A",
    tariff: file("tariff_4_complex"),
    periods: [period(at(SATURDAY), { ENERGY: 40, TIME: 1.9, MIN_CURRENT: 43 }), period(at(SATURDAY, 114), { PARKING_TIME: 1.1833333 })],
    end: at(SATURDAY, 185),
    exact: ["12.375", "13.975"],
    cents: ["12.38", "13.98"],
  },
  { name: "free of charge", tariff: file("tariff_5_free_of_charge"), ...charged(20), exact: ["0", "0"] },
  {
    name: "a reservation at 5 per hour",
    tariff: file("tariff_15_reservation_5_euro_per_hour"),
    periods: [period(at(T0), { RESERVATION_TIME: 0.25 }), period(at(T0, 15), { ENERGY: 20, TIME: 1 })],
    end: at(T0, 75),
    exact: ["6.75", "7.60"],
  },
  {
    name: "a reservation with a fee, billed per 5 minutes",
    tariff: file("tariff_16_reservation_2_euro_fee_5_euro_per_hour"),
    periods: [period(at(T0), { RESERVATION_TIME: 0.2166667 }), period(at(T0, 13), { ENERGY: 20, TIME: 1 })],
    end: at(T0, 73),
    exact: ["8.75", "10.00"],
  },
  {
    name: "a reservation with an expiry fee, used",
    tariff: file("tariff_17_reservation_with_expire_fee"),
    periods: [period(at(T0), { RESERVATION_TIME: 0.3666667 }), period(at(T0, 22), { ENERGY: 20, TIME: 1 })],
    end: at(T0, 82),
    exact: ["6.50", "7.30"],
  },
  {
    name: "a reservation with an expiry fee, expired",
    tariff: file("tariff_17_reservation_with_expire_fee"),
    periods: [period(at(T0), { RESERVATION_TIME: 1 })],
    end: at(T0, 60),
    exact: ["6.00", "7.20"],
  },
  {
    name: "a reservation with a price on expiry, used",
    tariff: file("tariff_18_reservation_with_expire_time"),
    periods: [period(at(T0), { RESERVATION_TIME: 0.3666667 }), period(at(T0, 22), { ENERGY: 20, TIME: 1 })],
    end: at(T0, 82),
    exact: ["7.00", "7.90"],
  },
  {
    name: "a reservation with a price on expiry, expired",
    tariff: file("tariff_18_reservation_with_expire_time"),
    periods: [period(at(T0), { RESERVATION_TIME: 1.5 })],
    end: at(T0, 90),
    exact: ["9.00", "10.80"],
  },
  {
    name: "step_size when the element changes, 1",
    tariff: file("tariff_14_step_size"),
    periods: [period(local("16:55"), { TIME: 0.0833333 }), period(local("17:00"), { TIME: 0.0833333 }), period(local("17:05"), { PARKING_TIME: 0.0333333 })],
    end: local("17:07"),
    exact: ["0.55", "0.55"],
  },
  {
    name: "step_size when the element changes, 2",
    tariff: file("tariff_14_step_size"),
    periods: [period(local("16:35"), { TIME: 0.4166667 }), period(local("17:00"), { TIME: 0.1666667 })],
    end: local("17:10"),
    exact: ["1.30", "1.30"],
  },
  // The 2.2.1 PDF says 0.60 for the parking and 0.80 in all; the bugfix branches correct it to 0.25 and 0.73.
  {
    name: "step_size when parking becomes free",
    tariff: file("tariff_14_step_size"),
    periods: [period(local("19:40"), { TIME: 0.2 }), period(local("19:52"), { PARKING_TIME: 0.1333333 }), period(local("20:00"), { PARKING_TIME: 0.2 })],
    end: local("20:12"),
    exact: ["0.73", "0.73"],
  },
  {
    name: "max_power",
    tariff: file("tariffrestriction_example_max_power"),
    periods: [
      period(at(T0), { ENERGY: 1, MIN_POWER: 6, MAX_POWER: 6 }),
      period(at(T0, 10), { ENERGY: 40, MIN_POWER: 48, MAX_POWER: 48 }),
      period(at(T0, 60), { ENERGY: 0.5, MIN_POWER: 4, MAX_POWER: 4 }),
    ],
    end: at(T0, 70),
    exact: ["20.30", "24.36"],
  },
  {
    name: "max_duration",
    tariff: file("tariffrestriction_example_max_duration"),
    periods: [period(at(T0), { ENERGY: 5 }), period(at(T0, 30), { ENERGY: 1.2 })],
    end: at(T0, 40),
    exact: ["0.30", "0.36"],
  },
];

describe("calculateCost: the specification's examples", () => {
  for (const c of SPEC) {
    test(c.name, () => {
      for (const version of VERSIONS) {
        if (c.only230 && version === "2.2.1") continue;
        const input = { tariffs: [c.tariff(version)], periods: c.periods, end: c.end };
        const exact = cost(version, { ...input, decimals: 4 });
        assertTotal(exact, ...c.exact, `${version} to 4 places`);
        assertAddsUp(exact, `${version} to 4 places`);
        const cents = cost(version, input);
        assertTotal(cents, ...(c.cents ?? c.exact), `${version} to 2 places`);
        assertAddsUp(cents, `${version} to 2 places`);
      }
    });
  }

  test("the 2.3.0 example of a CDR, with its own totals", () => {
    for (const version of VERSIONS) {
      const json = JSON.parse(readFileSync(join(HERE, version, "cdr_example.json"), "utf8")) as { tariffs: Record<string, unknown>[] };
      // Its tariff has no tax_included, which 2.3.0 requires (test/pricing/SOURCE.md).
      if (version === "2.3.0") json.tariffs = json.tariffs.map((t) => ({ ...t, tax_included: "NO" }));
      const { value: cdr, issues } = version === "2.2.1" ? v221.decode("CDR", JSON.stringify(json)) : v230.decode("CDR", JSON.stringify(json));
      assert.deepEqual(issues, []);
      const result = cost(version, { tariffs: cdr.tariffs ?? [], periods: cdr.charging_periods as v230.ChargingPeriod[], end: cdr.end_date_time });
      assertTotal(result, "4.00", "4.40", version);
      const own = amounts(cdr.total_cost);
      assertTotal(result, own.before, own.after, `${version}, the CDR's own total_cost`);
      // 1.973 hours is 7102.8 seconds, read as 7103, which step_size 300 bills as 2 hours.
      assert.equal(result.items[0]?.stepUp?.toString(), "0.0269");
    }
  });

  test("the tariff_10 example, item by item", () => {
    const tariffs = [example("2.3.0", "tariff_10_025kwh_parking_start") as v230.Tariff];
    const periods = [period(at(T0), { ENERGY: 20, TIME: 1 }), period(at(T0, 60), { PARKING_TIME: 0.6667 })];
    const result = cost("2.3.0", { tariffs, periods, end: at(T0, 100) });
    assert.equal(
      JSON.stringify(result.totals),
      JSON.stringify({
        total_cost: {
          before_taxes: Decimal.of("7.00"),
          taxes: [
            { name: "VAT", percentage: Decimal.of("20.0"), amount: Decimal.of("0.40") },
            { name: "VAT", percentage: Decimal.of("10.0"), amount: Decimal.of("0.50") },
          ],
        },
        total_fixed_cost: { before_taxes: Decimal.of("0.50"), taxes: [{ name: "VAT", percentage: Decimal.of("20.0"), amount: Decimal.of("0.10") }] },
        total_energy: Decimal.of("20"),
        total_energy_cost: { before_taxes: Decimal.of("5.00"), taxes: [{ name: "VAT", percentage: Decimal.of("10.0"), amount: Decimal.of("0.50") }] },
        total_time: Decimal.of("1.6667"),
        total_time_cost: { before_taxes: Decimal.of("0.00") },
        total_parking_time: Decimal.of("0.6667"),
        total_parking_cost: { before_taxes: Decimal.of("1.50"), taxes: [{ name: "VAT", percentage: Decimal.of("20.0"), amount: Decimal.of("0.30") }] },
        total_reservation_cost: { before_taxes: Decimal.of("0.00") },
      }),
    );
    const parking = result.items[2];
    assert.deepEqual(
      result.items.map((i) => [i.periodIndex, i.start, i.end, i.type, i.volume.toString(), i.stepUp?.toString(), i.partOf]),
      [
        [0, "2026-10-20T08:00:00Z", "2026-10-20T09:00:00Z", "FLAT", "1", undefined, "total_fixed_cost"],
        [0, "2026-10-20T08:00:00Z", "2026-10-20T09:00:00Z", "ENERGY", "20", undefined, "total_energy_cost"],
        [1, "2026-10-20T09:00:00Z", "2026-10-20T09:40:00Z", "PARKING_TIME", "0.6667", "0.0833", "total_parking_cost"],
      ],
    );
    assert.deepEqual([parking?.tariffId, parking?.elementIndex, parking?.componentIndex], ["18", 0, 2]);
    assert.deepEqual(result.limits, []);
    assert.deepEqual(result.issues, []);
    const old = v221.calculateCost({
      tariffs: [example("2.2.1", "tariff_10_025kwh_parking_start") as v221.Tariff],
      periods: periods as v221.ChargingPeriod[],
      end: at(T0, 100),
      timeZone: ZONE,
    });
    assert.equal(JSON.stringify(old.totals.total_cost), '{"excl_vat":7.00,"incl_vat":7.90}');
  });

  test("calculateCost returns the totals and the issues of the same calculation, and nothing else", () => {
    const tariffs = [example("2.3.0", "tariff_10_025kwh_parking_start") as v230.Tariff];
    // No TIME, so the result has an issue: time_derived.
    const periods = [period(at(T0), { ENERGY: 20 }), period(at(T0, 60), { PARKING_TIME: 0.6667 })];
    const input = { tariffs, periods, end: at(T0, 100), timeZone: ZONE };
    const detail = cost("2.3.0", input);
    const result = v230.calculateCost(input);
    assert.deepEqual(Object.keys(result), ["totals", "issues"]);
    assert.deepEqual(
      result.issues.map((i) => [i.path, i.rule]),
      [["periods[0].dimensions", "time_derived"]],
    );
    assert.equal(JSON.stringify(result), JSON.stringify({ totals: detail.totals, issues: detail.issues }));
    const old = v221.calculateCost({
      ...input,
      tariffs: [example("2.2.1", "tariff_10_025kwh_parking_start") as v221.Tariff],
      periods: periods as v221.ChargingPeriod[],
    });
    assert.deepEqual(Object.keys(old), ["totals", "issues"]);
  });

  test("the North American examples: taxes not listed, and not known", () => {
    const periods = [period(at(T0), { TIME: 2.5 })];
    const without = v230.calculateCost({
      tariffs: [example("2.3.0", "tariff_19_simple_north_american_exclusive") as v230.Tariff],
      periods,
      end: at(T0, 150),
      timeZone: ZONE,
    });
    assert.equal(JSON.stringify(without.totals.total_cost), '{"before_taxes":5.00}');
    assert.deepEqual(without.issues, []);
    const included = v230.calculateCost({
      tariffs: [example("2.3.0", "tariff_20_simple_north_american_inclusive") as v230.Tariff],
      periods,
      end: at(T0, 150),
      timeZone: ZONE,
    });
    assert.equal(JSON.stringify(included.totals.total_cost), '{"before_taxes":5.25}');
    assert.deepEqual(
      included.issues.map((i) => [i.path, i.rule]),
      [["tariffs[0].elements[0].price_components[0].vat", "taxes_unknown"]],
    );
  });

  test("the step_size rules of the CDRs module", () => {
    for (const version of VERSIONS) {
      const per5 = tariff(version, [
        {
          price_components: [
            { type: "TIME", price: 1, step_size: 300 },
            { type: "PARKING_TIME", price: 1, step_size: 300 },
          ],
        },
      ]);
      // "After 21 minutes of charging, the EV is full but remains connected for 7 more minutes": 21 minutes of charging, 10 of parking.
      const full = cost(version, {
        tariffs: [per5],
        periods: [period(at(T0), { TIME: 0.35 }), period(at(T0, 21), { PARKING_TIME: 0.1166667 })],
        end: at(T0, 28),
      });
      assert.deepEqual(
        full.items.map((i) => [i.type, i.volume.toString(), i.stepUp?.toString()]),
        [
          ["TIME", "0.35", undefined],
          ["PARKING_TIME", "0.1167", "0.05"],
        ],
      );
      // 6 minutes at 5 per hour before 17:00 and 22 at 7 after: 28 minutes, rounded up to 30, so 24 minutes after 17:00.
      const byTime = tariff(version, [
        { price_components: [{ type: "TIME", price: 7, step_size: 600 }], restrictions: { start_time: "17:00" } },
        { price_components: [{ type: "TIME", price: 5, step_size: 600 }] },
      ]);
      const time = cost(version, {
        tariffs: [byTime],
        periods: [period(local("16:54"), { TIME: 0.1 }), period(local("17:00"), { TIME: 0.3666667 })],
        end: local("17:22"),
      });
      assertTotal(time, "3.30", "3.30", `${version}: 6 and 22 minutes`);
      assert.equal(time.items[1]?.stepUp?.toString(), "0.0333");
      // 4.3 kWh at 0.20 before 17:00 and 1.1 at 0.27 after: 5.4 kWh, rounded up to 5.5, so 1.2 kWh after 17:00.
      const byEnergy = tariff(version, [
        { price_components: [{ type: "ENERGY", price: 0.27, step_size: 500 }], restrictions: { start_time: "17:00" } },
        { price_components: [{ type: "ENERGY", price: 0.2, step_size: 500 }] },
      ]);
      const energy = cost(version, {
        tariffs: [byEnergy],
        periods: [period(local("16:00"), { ENERGY: 4.3, TIME: 1 }), period(local("17:00"), { ENERGY: 1.1, TIME: 0.5 })],
        end: local("17:30"),
        decimals: 4,
      });
      assertTotal(energy, "1.184", "1.184", `${version}: 4.3 and 1.1 kWh`);
      // 21 minutes charging at 1 per hour, 16 parking at 2, both per 10 minutes: only the parking is rounded, to 20 minutes.
      const both = tariff(version, [
        {
          price_components: [
            { type: "TIME", price: 1, step_size: 600 },
            { type: "PARKING_TIME", price: 2, step_size: 600 },
          ],
        },
      ]);
      const parked = cost(version, {
        tariffs: [both],
        periods: [period(at(T0), { TIME: 0.35 }), period(at(T0, 21), { PARKING_TIME: 0.2666667 })],
        end: at(T0, 37),
        decimals: 4,
      });
      assertTotal(parked, "1.0167", "1.0167", `${version}: 21 and 16 minutes`);
    }
  });
});

describe("calculateCost: where OCPI does not say how to price", () => {
  test("step_size rounds even a step of 1, and counts the session's total", () => {
    for (const version of VERSIONS) {
      const small = [period(at(T0), { ENERGY: 0.1152, TIME: 0.1 })];
      const byStep = (step: number) => tariff(version, [{ price_components: [{ type: "ENERGY", price: 0.25, step_size: step }] }]);
      // "If someone charges their EV with 115.2 Wh, then they are billed for 116 Wh."
      assertTotal(cost(version, { tariffs: [byStep(1)], periods: small, end: at(T0, 6), decimals: 4 }), "0.029", "0.029", "step 1");
      assertTotal(cost(version, { tariffs: [byStep(25)], periods: small, end: at(T0, 6), decimals: 4 }), "0.0313", "0.0313", "step 25");
      assertTotal(cost(version, { tariffs: [byStep(500)], periods: small, end: at(T0, 6), decimals: 4 }), "0.125", "0.125", "step 500");
      assertTotal(cost(version, { tariffs: [byStep(0)], periods: small, end: at(T0, 6), decimals: 4 }), "0.0288", "0.0288", "step 0 does not round");
    }
  });

  test("a period is priced as things are at its start: a price that changes inside it applies from the next period", () => {
    for (const version of VERSIONS) {
      const byKwh = tariff(version, [
        { price_components: [{ type: "ENERGY", price: 0.3, step_size: 1 }], restrictions: { max_kwh: 10 } },
        { price_components: [{ type: "ENERGY", price: 0.2, step_size: 1 }] },
      ]);
      // One period: its 15 kWh at the price of its start, when none had been charged.
      assertTotal(cost(version, { tariffs: [byKwh], periods: [period(at(T0), { ENERGY: 15, TIME: 1 })], end: at(T0, 60) }), "4.50", "4.50", "one period");
      // The CPO starts a new period at 10 kWh, as OCPI asks.
      const kwh = cost(version, {
        tariffs: [byKwh],
        periods: [period(at(T0), { ENERGY: 10, TIME: 40 / 60 }), period(at(T0, 40), { ENERGY: 5, TIME: 20 / 60 })],
        end: at(T0, 60),
      });
      assertTotal(kwh, "4.00", "4.00", "at 10 kWh");
      assert.deepEqual(
        kwh.items.map((i) => [i.start, i.end, i.volume.toString(), i.elementIndex]),
        [
          ["2026-10-20T08:00:00Z", "2026-10-20T08:40:00Z", "10", 0],
          ["2026-10-20T08:40:00Z", "2026-10-20T09:00:00Z", "5", 1],
        ],
      );
      // The first 30 minutes are free: 4.8 kWh in them, and 1.6 kWh in the period after.
      const tariffs = [example(version, "tariffrestriction_example_max_duration")];
      assertTotal(cost(version, { tariffs, periods: [period(at(T0), { ENERGY: 6.4 })], end: at(T0, 40) }), "0.00", "0.00", "one period, free at its start");
      const byDuration = cost(version, {
        tariffs,
        periods: [period(at(T0), { ENERGY: 4.8 }), period(at(T0, 30), { ENERGY: 1.6 })],
        end: at(T0, 40),
      });
      assertTotal(byDuration, "0.40", "0.48", "at 30 minutes");
      const days = (list: string[]) => tariff(version, [{ price_components: [{ type: "TIME", price: 2, step_size: 1 }], restrictions: { day_of_week: list } }]);
      // 23:00 on Tuesday to 01:00 on Wednesday, in Amsterdam.
      const night = { periods: [period(at("2026-10-20T21:00:00Z"), { TIME: 2 })], end: at("2026-10-20T23:00:00Z") };
      const both = cost(version, { tariffs: [days(["TUESDAY", "WEDNESDAY"])], ...night });
      assertTotal(both, "4.00", "4.00", "past midnight, the same price");
      assert.equal(both.items.length, 1);
      assertTotal(cost(version, { tariffs: [days(["TUESDAY"])], ...night }), "4.00", "4.00", "past midnight in one period: Tuesday's price");
      const split = {
        periods: [period(at("2026-10-20T21:00:00Z"), { TIME: 1 }), period(at("2026-10-20T22:00:00Z"), { TIME: 1 })],
        end: at("2026-10-20T23:00:00Z"),
      };
      assertTotal(cost(version, { tariffs: [days(["TUESDAY"])], ...split }), "2.00", "2.00", "a new period at midnight, into a free day");
    }
  });

  test("taxes included, not applicable and added", () => {
    const periods = [period(at(T0), { ENERGY: 1, TIME: 1 })];
    const of = (taxIncluded: string, vat?: number) =>
      tariff(
        "2.3.0",
        [{ price_components: [{ type: "ENERGY", price: taxIncluded === "NO" ? 10 : 18, step_size: 1, ...(vat === undefined ? {} : { vat }) }] }],
        {
          tax_included: taxIncluded,
        },
      );
    assertTotal(cost("2.3.0", { tariffs: [of("YES", 18)], periods, end: at(T0, 60), decimals: 4 }), "15.2542", "18", "included");
    assertTotal(cost("2.3.0", { tariffs: [of("N/A")], periods, end: at(T0, 60) }), "18.00", "18.00", "not applicable");
    assertTotal(cost("2.3.0", { tariffs: [of("NO", 18)], periods, end: at(T0, 60) }), "10.00", "11.80", "added");
    const vatGiven = cost("2.3.0", { tariffs: [of("N/A", 21)], periods, end: at(T0, 60) });
    assertTotal(vatGiven, "18.00", "18.00", "not applicable, with a vat");
    assert.deepEqual(
      vatGiven.issues.map((i) => i.rule),
      ["vat_not_applicable"],
    );
  });

  test("a limit given only before taxes moves the amount after taxes at the session's own rate", () => {
    for (const version of VERSIONS) {
      const min = tariff(version, [{ price_components: [{ type: "ENERGY", price: 10, vat: 18, step_size: 1 }] }], { min_price: limit(version, 20) });
      const result = cost(version, { tariffs: [min], periods: [period(at(T0), { ENERGY: 1, TIME: 1 })], end: at(T0, 60) });
      assertTotal(result, "20.00", "23.60", version);
      assertAddsUp(result, version);
      assert.deepEqual(
        result.limits.map((l) => [l.tariffId, l.type, amounts(l.cost).before, amounts(l.cost).after]),
        [["T1", "min_price", "10.00", "11.80"]],
      );
    }
  });

  test("a session that used nothing pays its start fee and its minimum", () => {
    for (const version of VERSIONS) {
      const nothing = [period(at(T0), { ENERGY: 0, TIME: 0 })];
      assertTotal(cost(version, { tariffs: [example(version, "tariff_9_025kwh_start")], periods: nothing, end: at(T0, 10) }), "0.50", "0.60", "start fee");
      const min = tariff(version, [{ price_components: [{ type: "ENERGY", price: 1, vat: 18, step_size: 1 }] }], { min_price: limit(version, 2) });
      assertTotal(cost(version, { tariffs: [min], periods: nothing, end: at(T0, 10) }), "2.00", "2.36", "minimum, at the tariff's rate");
    }
  });

  test("a FLAT is charged once for charging, once for parking and once for a reservation", () => {
    for (const version of VERSIONS) {
      const two = [period(at(T0), { ENERGY: 10, TIME: 1 }), period(at(T0, 60), { ENERGY: 10, TIME: 1 })];
      const bands = tariff(
        version,
        [
          {
            price_components: [
              { type: "FLAT", price: 1, step_size: 1 },
              { type: "ENERGY", price: 1, step_size: 1 },
            ],
            restrictions: { max_duration: 3600 },
          },
          {
            price_components: [
              { type: "FLAT", price: 5, step_size: 1 },
              { type: "ENERGY", price: 2, step_size: 1 },
            ],
          },
        ],
        version === "2.3.0" ? { tax_included: "N/A" } : {},
      );
      const banded = cost(version, { tariffs: [bands], periods: two, end: at(T0, 120) });
      assertTotal(banded, "31.00", "31.00", "a start fee in two bands");
      assert.equal(amounts(banded.totals.total_fixed_cost).before, "1.00");
      const parked = [period(at(T0), { ENERGY: 10, TIME: 1 }), period(at(T0, 60), { PARKING_TIME: 1 })];
      const parkingFee = tariff(version, [
        {
          price_components: [
            { type: "FLAT", price: 2, step_size: 1 },
            { type: "PARKING_TIME", price: 5, step_size: 1 },
          ],
          restrictions: { min_duration: 3600 },
        },
        {
          price_components: [
            { type: "FLAT", price: 0.5, step_size: 1 },
            { type: "ENERGY", price: 1, step_size: 1 },
          ],
        },
      ]);
      const fee = cost(version, { tariffs: [parkingFee], periods: parked, end: at(T0, 120) });
      assert.deepEqual(
        [amounts(fee.totals.total_fixed_cost).before, amounts(fee.totals.total_parking_cost).before, amounts(fee.totals.total_cost).before],
        ["0.50", "7.00", "17.50"],
      );
      const oneElement = tariff(version, [
        {
          price_components: [
            { type: "FLAT", price: 0.5, step_size: 1 },
            { type: "ENERGY", price: 1, step_size: 1 },
            { type: "PARKING_TIME", price: 5, step_size: 1 },
          ],
        },
      ]);
      const one = cost(version, { tariffs: [oneElement], periods: parked, end: at(T0, 120) });
      assert.deepEqual(
        [amounts(one.totals.total_fixed_cost).before, amounts(one.totals.total_parking_cost).before, amounts(one.totals.total_cost).before],
        ["0.50", "5.00", "15.50"],
      );
    }
  });
});

describe("calculateCost: which tariff prices a period", () => {
  test("a period without tariff_id among periods with one is free", () => {
    for (const version of VERSIONS) {
      const tariffs = [example(version, "tariff_8_simple_025kwh")];
      const result = cost(version, {
        tariffs,
        periods: [period(at(T0), { ENERGY: 20, TIME: 1 }, "16"), period(at(T0, 60), { ENERGY: 20, TIME: 1 })],
        end: at(T0, 120),
      });
      assertTotal(result, "5.00", "5.50", version);
      assert.deepEqual(
        result.issues.map((i) => [i.path, i.rule]),
        [["periods[1]", "no_tariff"]],
      );
    }
  });

  test("each period by its own tariff_id, with a FLAT for each tariff", () => {
    for (const version of VERSIONS) {
      const tariffs = [example(version, "tariff_9_025kwh_start"), example(version, "tariff_8_simple_025kwh")];
      const periods = [period(at(T0), { ENERGY: 10, TIME: 1 }, "17"), period(at(T0, 60), { ENERGY: 10, TIME: 1 }, "16")];
      const result = cost(version, { tariffs, periods, end: at(T0, 120) });
      assertTotal(result, "5.50", "6.10", version);
      assert.deepEqual(
        result.items.map((i) => [i.tariffId, i.type]),
        [
          ["17", "FLAT"],
          ["17", "ENERGY"],
          ["16", "ENERGY"],
        ],
      );
    }
  });

  test("without tariff_id, one tariff prices every period, and of several the first valid", () => {
    for (const version of VERSIONS) {
      // tariff_6 ended in 2019.
      const tariffs = [example(version, "tariff_6_025kwh_start_max_price"), example(version, "tariff_8_simple_025kwh")];
      const result = cost(version, { tariffs, ...charged(20) });
      assertTotal(result, "5.00", "5.50", version);
      assert.deepEqual(
        result.issues.map((i) => [i.path, i.rule]),
        [["periods", "tariff_assumed"]],
      );
      const ended = cost(version, { tariffs: [tariffs[0] as Tariff], ...charged(20) });
      assert.deepEqual(
        ended.issues.map((i) => [i.path, i.rule]),
        [["tariffs[0].end_date_time", "tariff_not_valid"]],
      );
    }
  });

  test("a tariff that ends during the session: the first period after its end is named", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [{ price_components: [{ type: "TIME", price: 2, step_size: 1 }] }], { end_date_time: at(T0, 30) });
      const periods = [period(at(T0), { TIME: 0.5 }), period(at(T0, 30), { TIME: 0.5 }), period(at(T0, 60), { TIME: 0.5 })];
      const result = cost(version, { tariffs: [t], periods, end: at(T0, 90) });
      assertTotal(result, "3.00", "3.00", version);
      assert.deepEqual(
        result.issues.map((i) => [i.path, i.rule, i.message]),
        [["tariffs[0].end_date_time", "tariff_not_valid", "is not after the start of periods[1]: the tariff prices it after it ends"]],
      );
      // And one that begins after the session's first period.
      const later = tariff(version, [{ price_components: [{ type: "TIME", price: 2, step_size: 1 }] }], { start_date_time: at(T0, 30) });
      assert.deepEqual(
        cost(version, { tariffs: [later], periods, end: at(T0, 90) }).issues.map((i) => [i.path, i.rule, i.message]),
        [["tariffs[0].start_date_time", "tariff_not_valid", "is after the start of periods[0]: the tariff prices it before it begins"]],
      );
    }
  });

  test("a tariff_id that is not in tariffs throws", () => {
    for (const version of VERSIONS) {
      const tariffs = [example(version, "tariff_8_simple_025kwh")];
      assert.throws(
        () => cost(version, { tariffs, periods: [period(at(T0), { ENERGY: 1 }, "99")], end: at(T0, 60) }),
        (e: unknown) => e instanceof OcpikitError && e.code === "invalid_object" && e.issues[0]?.path === "periods[0].tariff_id",
      );
    }
  });
});

describe("calculateCost: times, dates and days", () => {
  const byHour = (version: Version, restrictions: Record<string, unknown>) =>
    tariff(version, [
      { price_components: [{ type: "TIME", price: 1, step_size: 1 }], restrictions },
      { price_components: [{ type: "TIME", price: 0, step_size: 1 }] },
    ]);

  test("the clock going back: a period that starts at 02:30 twice is in 02:00 to 03:00 both times", () => {
    for (const version of VERSIONS) {
      // 25 October 2026: 03:00 summer time is 02:00 winter time, at 01:00 UTC. Hourly periods from 23:00 UTC start at 01:00, 02:00, 02:00 and 03:00 local.
      const tariffs = [byHour(version, { start_time: "02:00", end_time: "03:00" })];
      const hourly = ["2026-10-24T23:00:00Z", "2026-10-25T00:00:00Z", "2026-10-25T01:00:00Z", "2026-10-25T02:00:00Z"].map((t) => period(at(t), { TIME: 1 }));
      const result = cost(version, { tariffs, periods: hourly, end: at("2026-10-25T03:00:00Z") });
      assertTotal(result, "2.00", "2.00", version);
      assert.deepEqual(
        result.items.filter((i) => i.elementIndex === 0).map((i) => [i.start, i.end]),
        [
          ["2026-10-25T00:00:00Z", "2026-10-25T01:00:00Z"],
          ["2026-10-25T01:00:00Z", "2026-10-25T02:00:00Z"],
        ],
      );
      // One period for all four hours is priced at its start, 01:00.
      const whole = cost(version, { tariffs, periods: [period(at("2026-10-24T23:00:00Z"), { TIME: 4 })], end: at("2026-10-25T03:00:00Z") });
      assertTotal(whole, "0.00", "0.00", "one period");
    }
  });

  test("the clock going forward: no period starts between 02:00 and 03:00", () => {
    for (const version of VERSIONS) {
      // 29 March 2026: 02:00 winter time is 03:00 summer time, at 01:00 UTC. The two periods start at 01:00 and 03:00 local.
      const periods = [period(at("2026-03-29T00:00:00Z"), { TIME: 1 }), period(at("2026-03-29T01:00:00Z"), { TIME: 1 })];
      const end = at("2026-03-29T02:00:00Z");
      assertTotal(cost(version, { tariffs: [byHour(version, { start_time: "02:00", end_time: "03:00" })], periods, end }), "0.00", "0.00", "the skipped hour");
      assertTotal(cost(version, { tariffs: [byHour(version, { start_time: "01:00", end_time: "04:00" })], periods, end }), "2.00", "2.00", "around it");
      assertTotal(cost(version, { tariffs: [byHour(version, { start_time: "02:30" })], periods, end }), "1.00", "1.00", "from a time it skips");
    }
  });

  test("times of day: past midnight, 00:00 as the end, and the same start and end", () => {
    for (const version of VERSIONS) {
      // 21:00 and 22:00 local.
      const evening = { periods: [period(local("21:00"), { TIME: 1 }), period(local("22:00"), { TIME: 1 })], end: local("23:00") };
      assertTotal(cost(version, { tariffs: [byHour(version, { start_time: "22:00", end_time: "06:00" })], ...evening }), "1.00", "1.00", "22:00 to 06:00");
      // 23:00 and 00:00 local.
      const midnight = { periods: [period(local("23:00"), { TIME: 1 }), period(local("23:00", 60), { TIME: 1 })], end: local("23:00", 120) };
      assertTotal(cost(version, { tariffs: [byHour(version, { start_time: "18:00", end_time: "00:00" })], ...midnight }), "1.00", "1.00", "18:00 to 00:00");
      assertTotal(cost(version, { tariffs: [byHour(version, { start_time: "22:00", end_time: "06:00" })], ...midnight }), "2.00", "2.00", "past midnight");
      assertTotal(cost(version, { tariffs: [byHour(version, { start_time: "08:00", end_time: "08:00" })], ...evening }), "2.00", "2.00", "all day");
    }
  });

  test("each period is its own item, and one that no element prices costs nothing", () => {
    for (const version of VERSIONS) {
      const night = tariff(version, [
        { price_components: [{ type: "PARKING_TIME", price: 1, step_size: 1 }], restrictions: { start_time: "22:00", end_time: "07:00" } },
      ]);
      // Parked from 06:00 to 23:00, with new periods at 07:00 and 22:00: an hour at each end, free in between.
      const periods = [period(local("06:00"), { PARKING_TIME: 1 }), period(local("07:00"), { PARKING_TIME: 15 }), period(local("22:00"), { PARKING_TIME: 1 })];
      const result = cost(version, { tariffs: [night], periods, end: local("23:00") });
      assertTotal(result, "2.00", "2.00", version);
      assert.deepEqual(
        result.items.map((i) => [i.periodIndex, i.start, i.end, i.volume.toString()]),
        [
          [0, "2026-10-20T04:00:00Z", "2026-10-20T05:00:00Z", "1"],
          [2, "2026-10-20T20:00:00Z", "2026-10-20T21:00:00Z", "1"],
        ],
      );
    }
  });

  test("each bound: a start is in, an end is out", () => {
    for (const version of VERSIONS) {
      const hour = { periods: [period(local("10:00"), { ENERGY: 10, TIME: 1 })], end: local("11:00") };
      const priced = (restrictions: Record<string, unknown>) =>
        amounts(cost(version, { tariffs: [byHour(version, restrictions)], ...hour }).totals.total_cost).before;
      assert.equal(priced({ start_time: "10:00" }), "1.00");
      assert.equal(priced({ end_time: "10:00" }), "0.00");
      assert.equal(priced({ start_date: "2026-10-20" }), "1.00");
      assert.equal(priced({ end_date: "2026-10-20" }), "0.00");
      assert.equal(priced({ end_date: "2026-10-21" }), "1.00");
      assert.equal(priced({ min_kwh: 0 }), "1.00");
      assert.equal(priced({ max_kwh: 0 }), "0.00");
      assert.equal(priced({ min_duration: 0 }), "1.00");
      assert.equal(priced({ max_duration: 1800 }), "1.00");
      assert.equal(priced({ min_duration: 1800 }), "0.00");
      // With a new period at 30 minutes, it starts where max_duration ends and min_duration begins.
      const halves = { periods: [period(local("10:00"), { ENERGY: 5, TIME: 0.5 }), period(local("10:30"), { ENERGY: 5, TIME: 0.5 })], end: local("11:00") };
      const byHalves = (restrictions: Record<string, unknown>) =>
        amounts(cost(version, { tariffs: [byHour(version, restrictions)], ...halves }).totals.total_cost).before;
      assert.equal(byHalves({ max_duration: 1800 }), "0.50");
      assert.equal(byHalves({ min_duration: 1800 }), "0.50");
      assert.equal(byHalves({ min_kwh: 5 }), "0.50");
      assert.equal(byHalves({ max_kwh: 5 }), "0.50");
      assert.equal(priced({ day_of_week: ["TUESDAY"] }), "1.00");
      assert.equal(priced({ day_of_week: ["MONDAY"] }), "0.00");
      // An empty list is every day: "it might be null, [] or the field might be omitted".
      assert.equal(priced({ day_of_week: [] }), "1.00");
    }
  });
});

describe("calculateCost: current and power", () => {
  test("a minimum reads MIN_CURRENT, a maximum MAX_CURRENT; without them the element does not apply", () => {
    for (const version of VERSIONS) {
      const complex = example(version, "tariff_4_complex");
      const without = cost(version, { tariffs: [complex], periods: [period(at(MONDAY), { ENERGY: 25, TIME: 2.75 })], end: at(MONDAY, 165) });
      // Only the start fee: no element prices TIME without a current.
      assertTotal(without, "2.50", "2.88", version);
      assert.deepEqual(
        without.issues.map((i) => [i.path, i.rule]),
        [
          ["periods[0].dimensions", "current_unknown"],
          ["periods[0].dimensions", "current_unknown"],
        ],
      );
      // 32 A at its lowest is not below max_current 32: min_current 32 holds, at 2.00 per hour on a Monday.
      const high = cost(version, { tariffs: [complex], periods: [period(at(MONDAY), { TIME: 1, MIN_CURRENT: 32, MAX_CURRENT: 40 })], end: at(MONDAY, 60) });
      assertTotal(high, "4.50", "5.28", version);
    }
  });
});

describe("calculateCost: reservations", () => {
  test("2.3.0's RESERVATION_EXPIRES is an expired reservation", () => {
    const tariffs = [example("2.3.0", "tariff_17_reservation_with_expire_fee")];
    const result = cost("2.3.0", { tariffs, periods: [period(at(T0), { RESERVATION_EXPIRES: 1 })], end: at(T0, 60) });
    assertTotal(result, "6.00", "7.20", "expired");
    assert.ok(result.items.every((i) => i.partOf === "total_reservation_cost"));
  });

  test("2.3.0's RESERVATION_OVERTIME alone: the reservation was used, and the overtime is charging time", () => {
    const t = tariff("2.3.0", [
      { price_components: [{ type: "FLAT", price: 5, step_size: 0 }], restrictions: { reservation: "RESERVATION_EXPIRES" } },
      { price_components: [{ type: "TIME", price: 1, step_size: 1 }], restrictions: { reservation: "RESERVATION" } },
      { price_components: [{ type: "TIME", price: 2, step_size: 1 }] },
    ]);
    const periods = [period(at(T0), { RESERVATION_TIME: 0.5 }), period(at(T0, 30), { RESERVATION_OVERTIME: 0.5 })];
    const result = cost("2.3.0", { tariffs: [t], periods, end: at(T0, 60) });
    assertTotal(result, "1.50", "1.50", "overtime");
    assert.deepEqual(
      result.items.map((i) => [i.type, i.partOf, amounts(i.cost).before]),
      [
        ["TIME", "total_reservation_cost", "0.50"],
        ["TIME", "total_time_cost", "1.00"],
      ],
    );
    assert.deepEqual(
      result.issues.map((i) => [i.path, i.rule]),
      [
        ["periods[1].dimensions", "time_derived"],
        ["periods[1].dimensions[0]", "reservation_overtime"],
      ],
    );
  });

  test("2.3.0's RESERVATION_OVERTIME is priced as charging time, with an issue", () => {
    const tariffs = [example("2.3.0", "tariff_15_reservation_5_euro_per_hour")];
    const periods = [period(at(T0), { RESERVATION_TIME: 0.25 }), period(at(T0, 15), { ENERGY: 20, TIME: 1, RESERVATION_OVERTIME: 0.25 })];
    const result = cost("2.3.0", { tariffs, periods, end: at(T0, 75) });
    assertTotal(result, "6.75", "7.60", "overtime");
    assert.deepEqual(
      result.issues.map((i) => [i.path, i.rule]),
      [["periods[1].dimensions[2]", "reservation_overtime"]],
    );
  });
});

describe("calculateCost: money", () => {
  test("rounds each item once, after taxes, so 1.020 kWh at 0.2345 and 15% is 0.28", () => {
    for (const version of VERSIONS) {
      const tariffs = [tariff(version, [{ price_components: [{ type: "ENERGY", price: 0.2345, vat: 15, step_size: 1 }] }])];
      const result = cost(version, { tariffs, periods: [period(at(T0), { ENERGY: "1.020", TIME: 0.1 })], end: at(T0, 6) });
      assertTotal(result, "0.24", "0.28", version);
    }
  });

  test("decimals: 0, 2 and 4 places", () => {
    for (const version of VERSIONS) {
      const input = { tariffs: [example(version, "tariff_2_alt_text")], periods: [period(at(T0), { TIME: 2.5 })], end: at(T0, 150) };
      assert.equal(JSON.stringify(amounts(cost(version, { ...input, decimals: 0 }).totals.total_cost)), '{"before":"5","after":"5"}');
      assert.equal(JSON.stringify(amounts(cost(version, input).totals.total_cost)), '{"before":"4.75","after":"5.00"}');
      assert.equal(JSON.stringify(amounts(cost(version, { ...input, decimals: 4 }).totals.total_cost)), '{"before":"4.7500","after":"4.9970"}');
    }
  });

  test("negative energy is billed as it is, and not rounded", () => {
    for (const version of VERSIONS) {
      const tariffs = [tariff(version, [{ price_components: [{ type: "ENERGY", price: 0.25, step_size: 500 }] }])];
      assertTotal(cost(version, { tariffs, periods: [period(at(T0), { ENERGY: -5.1, TIME: 1 })], end: at(T0, 60), decimals: 4 }), "-1.275", "-1.275", version);
    }
  });

  test("very large numbers stay exact", () => {
    for (const version of VERSIONS) {
      const tariffs = [tariff(version, [{ price_components: [{ type: "ENERGY", price: 123456789.123456, vat: 21, step_size: 1 }] }])];
      const result = cost(version, { tariffs, periods: [period(at(T0), { ENERGY: 987654321, TIME: 1 })], end: at(T0, 60) });
      // 987654321 × 123456789.123456 = 121932631234567120.853376, and with 21%: 147538483793826216.23258496.
      assertTotal(result, "121932631234567120.85", "147538483793826216.23", version);
    }
  });

  test("2.2.1 without vat has no VAT; 2.3.0 lists no taxes", () => {
    const periods = [period(at(T0), { TIME: 1 })];
    const old = cost("2.2.1", { tariffs: [example("2.2.1", "tariff_14_step_size")], periods, end: at(T0, 60) });
    assert.equal(JSON.stringify(old.totals.total_cost), '{"excl_vat":1.20,"incl_vat":1.20}');
    const now = cost("2.3.0", { tariffs: [example("2.3.0", "tariff_14_step_size")], periods, end: at(T0, 60) });
    assert.equal(JSON.stringify(now.totals.total_cost), '{"before_taxes":1.20}');
  });
});

describe("calculateCost: periods", () => {
  test("a period without TIME is charging for its length, less parking and reservation", () => {
    for (const version of VERSIONS) {
      const tariffs = [example(version, "tariff_13_simple_3hour_5parking")];
      const result = cost(version, { tariffs, periods: [period(at(T0), { ENERGY: 10, PARKING_TIME: 0.5 })], end: at(T0, 90) });
      // 1 hour at 3.00 and 30 minutes of parking at 5.00.
      assertTotal(result, "5.50", "6.30", version);
      assert.deepEqual(
        result.issues.map((i) => [i.path, i.rule]),
        [["periods[0].dimensions", "time_derived"]],
      );
    }
  });

  test("a period of no length, and dimensions longer than their period", () => {
    for (const version of VERSIONS) {
      const tariffs = [example(version, "tariff_1_simple_2hour")];
      const zero = cost(version, { tariffs, periods: [period(at(T0), { TIME: 0 }), period(at(T0), { TIME: 1 })], end: at(T0, 60) });
      assertTotal(zero, "2.00", "2.20", "no length");
      const over = cost(version, { tariffs, periods: [period(at(T0), { TIME: 2 })], end: at(T0, 60) });
      assertTotal(over, "4.00", "4.40", "longer");
      assert.deepEqual(
        over.issues.map((i) => [i.path, i.rule]),
        [["periods[0].dimensions", "longer_than_period"]],
      );
    }
  });

  test("periods added in between, where no price changes, do not change the cost", () => {
    const random = seeded(7);
    for (const version of VERSIONS) {
      // Prices at which every amount is exact to 4 places, so that rounding each item cannot tell one item from two.
      const tariffs = [
        tariff(version, [
          {
            price_components: [
              { type: "TIME", price: 6, step_size: 300 },
              { type: "ENERGY", price: 0.3, step_size: 100 },
            ],
          },
        ]),
      ];
      for (let n = 0; n < 40; n++) {
        const from = local("15:00", Math.floor(random() * 300));
        const length = 2 + Math.floor(random() * 300);
        const split = 1 + Math.floor(random() * (length - 1));
        const kwh = Math.round(random() * 5000) / 100;
        const whole = cost(version, { tariffs, periods: [period(from, { ENERGY: kwh, TIME: length / 60 })], end: at(from, length), decimals: 4 });
        const share = Math.round((kwh * split * 100) / length) / 100;
        const parts = cost(version, {
          tariffs,
          periods: [
            period(from, { ENERGY: share, TIME: split / 60 }),
            period(at(from, split), { ENERGY: Math.round((kwh - share) * 100) / 100, TIME: (length - split) / 60 }),
          ],
          end: at(from, length),
          decimals: 4,
        });
        assert.deepEqual(amounts(whole.totals.total_cost), amounts(parts.totals.total_cost), `${length} ${split} ${kwh}`);
      }
    }
  });
});

describe("calculateCost: the input", () => {
  const tariffs = (version: Version) => [example(version, "tariff_8_simple_025kwh")];

  test("an object that is not valid throws invalid_object, with paths into the input", () => {
    for (const version of VERSIONS) {
      const wrong = { ...tariffs(version)[0], currency: "EURO" } as unknown as Tariff;
      assert.throws(
        () => cost(version, { tariffs: [wrong], ...charged(1) }),
        (e: unknown) => e instanceof OcpikitError && e.code === "invalid_object" && e.issues.some((i) => i.path === "tariffs[0].currency"),
      );
      assert.throws(
        () => cost(version, { tariffs: tariffs(version), periods: [period(at(T0), { ENERGY: 1 })], end: DateTime.of("tomorrow") }),
        (e: unknown) => e instanceof OcpikitError && e.issues[0]?.path === "end",
      );
    }
  });

  test("periods out of order, an end before them, no tariffs, two currencies", () => {
    for (const version of VERSIONS) {
      const throws = (input: Input, path: string, rule: string) =>
        assert.throws(
          () => cost(version, input),
          (e: unknown) => e instanceof OcpikitError && e.issues.some((i) => i.path === path && i.rule === rule),
          `${path} ${rule}`,
        );
      throws(
        { tariffs: tariffs(version), periods: [period(at(T0, 10), { ENERGY: 1 }), period(at(T0), { ENERGY: 1 })], end: at(T0, 60) },
        "periods[1].start_date_time",
        "out_of_order",
      );
      throws({ tariffs: tariffs(version), periods: [period(at(T0), { ENERGY: 1 })], end: at(T0, -1) }, "end", "end_before_start");
      throws({ tariffs: [], ...charged(1) }, "tariffs", "min_items");
      throws({ tariffs: tariffs(version), periods: [], end: at(T0) }, "periods", "min_items");
      const dollars = { ...example(version, "tariff_9_025kwh_start"), currency: "USD" } as unknown as Tariff;
      throws({ tariffs: [...tariffs(version), dollars], ...charged(1) }, "tariffs[1].currency", "other_currency");
    }
  });

  test("a negative time, parking time or reservation time throws; negative energy, current and power do not", () => {
    for (const version of VERSIONS) {
      const parking = [example(version, "tariff_13_simple_3hour_5parking")];
      const periods = [period(at(T0), { RESERVATION_TIME: -0.25 }), period(at(T0, 15), { ENERGY: 10, TIME: -1, PARKING_TIME: -0.5 })];
      assert.deepEqual(
        thrown(() => cost(version, { tariffs: parking, periods, end: at(T0, 60) })).map((i) => [i.path, i.rule, i.value]),
        [
          ["periods[0].dimensions[0].volume", "negative", -0.25],
          ["periods[1].dimensions[1].volume", "negative", -1],
          ["periods[1].dimensions[2].volume", "negative", -0.5],
        ],
      );
      // OCPI allows them when power flows to the grid.
      const back = cost(version, { tariffs: parking, periods: [period(at(T0), { ENERGY: -10, TIME: 1, CURRENT: -16, POWER: -11 })], end: at(T0, 60) });
      assertTotal(back, "3.00", "3.30", version);
    }
    const reserved = [period(at(T0), { RESERVATION_EXPIRES: -0.5, RESERVATION_OVERTIME: -0.5 })];
    assert.deepEqual(
      thrown(() => cost("2.3.0", { tariffs: tariffs("2.3.0"), periods: reserved, end: at(T0, 60) })).map((i) => [i.path, i.rule]),
      [
        ["periods[0].dimensions[0].volume", "negative"],
        ["periods[0].dimensions[1].volume", "negative"],
      ],
    );
  });

  test("a number with more than 1000 decimal places, or more than 1000 zeros at its end, throws out_of_range at once", () => {
    for (const version of VERSIONS) {
      // Ten characters of JSON, which validation reads as 0: exactly, a million digits.
      const tiny = [period(at(T0), { ENERGY: "2e-1000000", TIME: 1 })];
      assert.deepEqual(
        thrown(() => cost(version, { tariffs: tariffs(version), periods: tiny, end: at(T0, 60) })),
        [
          {
            path: "periods[0].dimensions[0].volume",
            rule: "out_of_range",
            message: "is out of range: it has more than 1000 decimal places, or ends in more than 1000 zeros",
          },
        ],
      );
      const priced = tariff(version, [{ price_components: [{ type: "ENERGY", price: Decimal.of(`0.25${"0".repeat(1000)}`), step_size: 1 }] }]);
      assert.deepEqual(
        thrown(() => cost(version, { tariffs: [priced], ...charged(1) })).map((i) => [i.path, i.rule]),
        [["tariffs[0].elements[0].price_components[0].price", "out_of_range"]],
      );
      // At the limit, it is read.
      const edge = cost(version, { tariffs: tariffs(version), periods: [period(at(T0), { ENERGY: "2.5e-999", TIME: 1 })], end: at(T0, 60) });
      assertTotal(edge, "0.00", "0.00", version);
      // A zero is read, whatever its exponent.
      const zero = cost(version, { tariffs: tariffs(version), periods: [period(at(T0), { ENERGY: "0e5000", TIME: 1 })], end: at(T0, 60) });
      assertTotal(zero, "0.00", "0.00", version);
    }
  });

  test("an unknown tariff_id and another currency: the value is in value, not in the message", () => {
    for (const version of VERSIONS) {
      const dollars = { ...example(version, "tariff_9_025kwh_start"), currency: "USD" } as unknown as Tariff;
      const periods = [period(at(T0), { ENERGY: 1 }, "AC-7")];
      assert.deepEqual(
        thrown(() => cost(version, { tariffs: [...tariffs(version), dollars], periods, end: at(T0, 60) })),
        [
          { path: "tariffs[1].currency", rule: "other_currency", message: "differs from the currency of tariffs[0]", value: "USD" },
          { path: "periods[0].tariff_id", rule: "unknown_tariff", message: "matches the id of no tariff in tariffs", value: "AC-7" },
        ],
      );
      // The validator's message for the same rule.
      assert.deepEqual(
        thrown(() => cost(version, { tariffs: [], ...charged(1) })),
        [{ path: "tariffs", rule: "min_items", message: "must have at least 1 in its list" }],
      );
    }
  });

  test("a time zone Intl does not know and decimals that are not a whole number throw a TypeError", () => {
    for (const version of VERSIONS) {
      assert.throws(() => cost(version, { tariffs: tariffs(version), ...charged(1), timeZone: "Europe/Nowhere" }), TypeError);
      assert.throws(() => cost(version, { tariffs: tariffs(version), ...charged(1), decimals: 1.5 }), TypeError);
      assert.throws(() => cost(version, { tariffs: tariffs(version), ...charged(1), decimals: -1 }), TypeError);
    }
  });

  test("input of the wrong type throws a TypeError that says what it must be", () => {
    for (const version of VERSIONS) {
      const calculate = (input: unknown) => (version === "2.2.1" ? v221.calculateCost(input as never) : v230.calculateCost(input as never));
      const good = { tariffs: tariffs(version), ...charged(1), timeZone: ZONE };
      assert.throws(() => calculate(null), { name: "TypeError", message: "calculateCost takes an object: { tariffs, periods, end, timeZone }" });
      assert.throws(() => calculate({ ...good, timeZone: 5 }), {
        name: "TypeError",
        message: "timeZone must be a time zone, such as Europe/Amsterdam: got number",
      });
      assert.throws(() => calculate({ ...good, tariffs: "T1" }), { name: "TypeError", message: "tariffs must be a list of Tariff objects: got string" });
      assert.throws(() => calculate({ ...good, periods: {} }), { name: "TypeError", message: "periods must be a list of ChargingPeriod objects: got object" });
    }
  });
});

describe("checkChargingPeriods", () => {
  const check = (version: Version, periods: unknown, options?: { end?: DateTime }): Issue[] =>
    version === "2.2.1"
      ? v221.checkChargingPeriods(periods as v221.ChargingPeriod[], options)
      : v230.checkChargingPeriods(periods as v230.ChargingPeriod[], options);
  const found = (issues: Issue[]) => issues.map((i) => [i.path, i.rule]);

  test("periods that fit together have no issues, with end or without", () => {
    for (const version of VERSIONS) {
      const periods = [period(at(T0), { ENERGY: 5, TIME: 0.5, MIN_CURRENT: 6, MAX_CURRENT: 16 }), period(at(T0, 30), { PARKING_TIME: 0.25 })];
      assert.deepEqual(check(version, periods), [], version);
      assert.deepEqual(check(version, periods, { end: at(T0, 45) }), [], version);
    }
  });

  test("what the periods say together: order, length, each type once, durations and bounds", () => {
    for (const version of VERSIONS) {
      const twice = period(at(T0, 20), { ENERGY: 1 });
      twice.dimensions.push({ type: "ENERGY", volume: Decimal.of("2") });
      const periods = [
        // 30 minutes long, with 45 minutes of TIME. A negative energy is allowed.
        period(at(T0), { TIME: 0.75, ENERGY: -2 }),
        period(at(T0, 30), { MIN_POWER: 11, MAX_POWER: 7 }),
        period(at(T0, 30), { PARKING_TIME: -0.5 }),
        twice,
      ];
      const issues = check(version, periods, { end: at(T0, 10) });
      assert.deepEqual(found(issues), [
        ["end", "end_before_start"],
        ["[0].dimensions", "longer_than_period"],
        ["[1].dimensions[0].volume", "min_above_max"],
        ["[2].start_date_time", "zero_length"],
        ["[2].dimensions[0].volume", "negative"],
        ["[3].start_date_time", "out_of_order"],
        ["[3].dimensions[1].type", "repeated_type"],
      ]);
      assert.equal(issues[1]?.message, "add up to 0.75 hours of reservation, charging and parking time, more than the 0.5 hours the period lasts");
      assert.equal(issues[4]?.value, -0.5);
    }
  });

  test("the last period has a length only when end is given", () => {
    for (const version of VERSIONS) {
      const periods = [period(at(T0), { TIME: 2 })];
      assert.deepEqual(check(version, periods), []);
      assert.deepEqual(found(check(version, periods, { end: at(T0, 60) })), [["[0].dimensions", "longer_than_period"]]);
    }
  });

  test("what is not a list of valid periods gives the schema's issues alone, and nothing throws", () => {
    for (const version of VERSIONS) {
      assert.deepEqual(found(check(version, "periods")), [["", "type"]]);
      assert.deepEqual(found(check(version, [])), [["", "min_items"]]);
      const issues = check(version, [period(at(T0), { TIME: 1 }), { start_date_time: "yesterday", dimensions: [] }], { end: "today" as DateTime });
      assert.ok(issues.length > 0);
      assert.ok(
        issues.every((i) => i.path.startsWith("[1].") || i.path === "end"),
        JSON.stringify(found(issues)),
      );
      assert.ok(issues.some((i) => i.path === "end"));
      assert.deepEqual(found(check(version, [period(at(T0), { ENERGY: "2e-1000000" })])), [["[0].dimensions[0].volume", "out_of_range"]]);
    }
  });

  test("calculateCost runs the same checks: what can still be priced is in its issues, the rest throws", () => {
    for (const version of VERSIONS) {
      const tariffs = [example(version, "tariff_1_simple_2hour")];
      const twice = period(at(T0, 30), { TIME: 0.25 });
      twice.dimensions.push({ type: "TIME", volume: Decimal.of("0.25") });
      const result = cost(version, { tariffs, periods: [period(at(T0), { TIME: 0 }), period(at(T0), { TIME: 0.5 }), twice], end: at(T0, 60) });
      assert.deepEqual(found(result.issues).slice(0, 2), [
        ["periods[1].start_date_time", "zero_length"],
        ["periods[2].dimensions[1].type", "repeated_type"],
      ]);
      const late = [period(at(T0, 30), { TIME: 0.5 }), period(at(T0), { TIME: 0.5 })];
      assert.deepEqual(found(thrown(() => cost(version, { tariffs, periods: late, end: at(T0, 60) }))), [["periods[1].start_date_time", "out_of_order"]]);
    }
  });
});

describe("exact numbers", () => {
  test("a fraction is reduced by Euclid's algorithm, which ends even in its slowest case, two neighbouring Fibonacci numbers of RANGE digits", () => {
    let [a, b] = [1n, 1n];
    while (b.toString().length < RANGE) [a, b] = [b, a + b];
    const started = performance.now();
    const reduced = Fraction.of(3n * b, 3n * a);
    assert.deepEqual([reduced.n, reduced.d], [b, a]);
    assert.ok(performance.now() - started < 1000);
  });
});

describe("calculateCost: rules that always hold", () => {
  const files = [
    "tariff_1_simple_2hour",
    "tariff_2_alt_text",
    "tariff_3_alt_url",
    "tariff_4_complex",
    "tariff_8_simple_025kwh",
    "tariff_9_025kwh_start",
    "tariff_10_025kwh_parking_start",
    "tariff_12_025kwh_min_price",
    "tariff_13_simple_3hour_5parking",
    "tariff_14_step_size",
    "tariff_15_reservation_5_euro_per_hour",
    "tariff_16_reservation_2_euro_fee_5_euro_per_hour",
    "tariff_17_reservation_with_expire_fee",
    "tariff_18_reservation_with_expire_time",
    "tariffrestriction_example_max_power",
    "tariffrestriction_example_max_duration",
  ];

  test("over many sessions: totals are sums of items, and both versions agree", () => {
    const random = seeded(2026);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
    for (let n = 0; n < 300; n++) {
      const name = pick(files);
      let minute = Math.floor(random() * 60 * 24 * 7);
      const periods: v230.ChargingPeriod[] = [];
      if (random() < 0.2) {
        const reserved = 1 + Math.floor(random() * 60);
        periods.push(period(at(T0, minute), { RESERVATION_TIME: (reserved / 60).toFixed(7) }));
        minute += reserved;
      }
      const count = 1 + Math.floor(random() * 4);
      for (let i = 0; i < count; i++) {
        const length = Math.floor(random() * 240);
        const parking = random() < 0.3;
        const dims: Record<string, string> = parking
          ? { PARKING_TIME: (length / 60).toFixed(7) }
          : {
              ENERGY: (random() * 50).toFixed(3),
              TIME: (length / 60).toFixed(7),
              MIN_CURRENT: String(Math.floor(random() * 64)),
              MAX_POWER: String(Math.floor(random() * 50)),
            };
        periods.push(period(at(T0, minute), dims));
        minute += length;
      }
      const decimals = pick([0, 2, 2, 3, 4]);
      const results = VERSIONS.map((version) => cost(version, { tariffs: [example(version, name)], periods, end: at(T0, minute), decimals }));
      const [old, now] = results as [Result, Result];
      const what = `${name}, session ${n}`;
      assertAddsUp(old, `2.2.1 ${what}`);
      assertAddsUp(now, `2.3.0 ${what}`);
      assert.deepEqual(amounts(old.totals.total_cost), amounts(now.totals.total_cost), what);
      assert.deepEqual(
        old.items.map((i) => [i.type, i.volume.toString(), i.stepUp?.toString(), amounts(i.cost)]),
        now.items.map((i) => [i.type, i.volume.toString(), i.stepUp?.toString(), amounts(i.cost)]),
        what,
      );
    }
  });

  test("the items' energy adds up to the periods'", () => {
    const random = seeded(11);
    for (let n = 0; n < 50; n++) {
      const periods = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => period(at(T0, i * 30), { ENERGY: (random() * 20).toFixed(3), TIME: 0.5 }));
      const result = cost("2.3.0", { tariffs: [example("2.3.0", "tariff_8_simple_025kwh")], periods, end: at(T0, periods.length * 30) });
      const items = add("0", ...result.items.map((i) => i.volume.toString()));
      assert.ok(same(items, result.totals.total_energy.toString()), `${items} and ${result.totals.total_energy}`);
    }
  });
});

/** A random number generator that gives the same numbers every run (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
