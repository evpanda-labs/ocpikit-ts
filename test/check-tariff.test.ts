// checkTariff: the problems in a tariff that its schema cannot see, in OCPI
// 2.2.1 and 2.3.0. Every example tariff of the specification has none; each
// rule is found where it applies and nowhere else; and calculateCost never
// charges a component that checkTariff says is never used.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DateTime, Decimal, v221, v230 } from "../src/index.ts";
import { costDetailIn } from "../src/pricing/cost.ts";

type Version = "2.2.1" | "2.3.0";
type Tariff = v221.Tariff | v230.Tariff;

const VERSIONS: readonly Version[] = ["2.2.1", "2.3.0"];
const HERE = join(import.meta.dirname, "pricing");

const decode = (version: Version, json: string): Tariff => {
  const { value, issues } = version === "2.2.1" ? v221.decode("Tariff", json) : v230.decode("Tariff", json);
  assert.deepEqual(issues, [], json);
  return value;
};

/** A tariff of the test's own: its elements and other fields, in either version. */
function tariff(version: Version, elements: unknown[], extra: Record<string, unknown> = {}): Tariff {
  const own = { country_code: "NL", party_id: "TNM", id: "T1", currency: "EUR", elements, last_updated: "2026-10-01T00:00:00Z" };
  return decode(version, JSON.stringify(version === "2.2.1" ? { ...own, ...extra } : { tax_included: "NO", ...own, ...extra }));
}

const check = (version: Version, t: Tariff) => (version === "2.2.1" ? v221.checkTariff(t as v221.Tariff) : v230.checkTariff(t as v230.Tariff));

/** The path and rule of each issue. */
const found = (version: Version, t: Tariff) => check(version, t).map((i) => [i.path, i.rule]);

const energy = (price = 0.25, more: Record<string, unknown> = {}) => ({ type: "ENERGY", price, step_size: 1, ...more });
const time = (price = 2, more: Record<string, unknown> = {}) => ({ type: "TIME", price, step_size: 1, ...more });

describe("checkTariff: the specification's examples", () => {
  test("every example tariff has no problem", () => {
    for (const version of VERSIONS) {
      for (const file of readdirSync(join(HERE, version)).filter((f) => f.startsWith("tariff"))) {
        const t = decode(version, readFileSync(join(HERE, version, file), "utf8"));
        assert.deepEqual(check(version, t), [], `${version} ${file}`);
      }
    }
  });
});

describe("checkTariff: what the schema finds", () => {
  test("a tariff that is not valid gives the issues of validate, and nothing else", () => {
    for (const version of VERSIONS) {
      const wrong = { ...tariff(version, [{ price_components: [energy()] }]), currency: "EURO" } as unknown as Tariff;
      const issues = check(version, wrong);
      const validated = version === "2.2.1" ? v221.validate("Tariff", wrong) : v230.validate("Tariff", wrong);
      assert.deepEqual(issues, validated);
      assert.ok(issues.some((i) => i.path === "currency"));
    }
  });

  test("a number that cannot be read exactly is out of range, and checkTariff does not throw", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [{ price_components: [energy()] }]);
      // Valid, as validation reads both: 21, and 0.
      const vat = Decimal.of(`21.${"0".repeat(1001)}`);
      const wide = {
        ...t,
        elements: [{ price_components: [energy(0.25, { vat })], restrictions: { max_kwh: Decimal.of("1e-400000000") } }],
      } as unknown as Tariff;
      assert.deepEqual(version === "2.2.1" ? v221.validate("Tariff", wide) : v230.validate("Tariff", wide), []);
      assert.deepEqual(found(version, wide), [
        ["elements[0].price_components[0].vat", "out_of_range"],
        ["elements[0].restrictions.max_kwh", "out_of_range"],
      ]);
    }
  });
});

describe("checkTariff: a component that is never used", () => {
  test("an earlier element prices the dimension with no restrictions", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [{ price_components: [energy(0.25)] }, { price_components: [energy(0.3)], restrictions: { start_time: "18:00" } }]);
      assert.deepEqual(found(version, t), [["elements[1].price_components[0]", "never_used"]]);
      assert.equal(check(version, t)[0]?.message, "is never used: elements[0] prices ENERGY with no restrictions, and comes first");
    }
  });

  test("an earlier element prices the dimension with the same restrictions", () => {
    for (const version of VERSIONS) {
      const days = { day_of_week: ["MONDAY", "TUESDAY"], start_time: "08:00", end_time: "18:00" };
      const sameDays = { day_of_week: ["TUESDAY", "MONDAY", "MONDAY"], start_time: "08:00", end_time: "18:00" };
      const t = tariff(version, [
        { price_components: [time(2)], restrictions: days },
        { price_components: [time(3)], restrictions: sameDays },
        { price_components: [time(1)] },
      ]);
      assert.deepEqual(found(version, t), [["elements[1].price_components[0]", "never_used"]]);
    }
  });

  test("the second component of one dimension in one element", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [{ price_components: [energy(0.25), time(), energy(0.3)] }]);
      assert.deepEqual(found(version, t), [["elements[0].price_components[2]", "never_used"]]);
    }
  });

  test("not when the earlier element has other restrictions, another dimension, or prices other costs", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        { price_components: [energy(0.3)], restrictions: { start_time: "18:00", end_time: "22:00" } },
        { price_components: [time()] },
        { price_components: [energy(0.25)] },
        { price_components: [time(5)], restrictions: { reservation: "RESERVATION" } },
        { price_components: [time(6)], restrictions: { reservation: "RESERVATION_EXPIRES" } },
        { price_components: [{ type: "FLAT", price: 1, step_size: 0 }], restrictions: { reservation: "RESERVATION_EXPIRES" } },
      ]);
      assert.deepEqual(found(version, t), []);
    }
  });

  test("2.3.0: an element with a booking prices a booking, also with a reservation, and hides no reservation element", () => {
    const t = tariff("2.3.0", [
      { price_components: [time(5)], restrictions: { reservation: "RESERVATION", booking: "BOOKING" } },
      { price_components: [time(2)], restrictions: { reservation: "RESERVATION" } },
      { price_components: [time(1)] },
    ]);
    assert.deepEqual(found("2.3.0", t), []);
  });

  test("a time from 00:00 to 00:00, and the same start and end, are no restriction", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        { price_components: [energy(0.25)], restrictions: { start_time: "00:00", end_time: "00:00" } },
        { price_components: [energy(0.3)] },
      ]);
      assert.deepEqual(found(version, t), [["elements[1].price_components[0]", "never_used"]]);
    }
  });

  test("calculateCost never charges a component that is never used", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        { price_components: [energy(0.3), { type: "FLAT", price: 1, step_size: 1 }], restrictions: { day_of_week: ["SATURDAY", "SUNDAY"] } },
        { price_components: [energy(0.25), time(1), energy(0.5)] },
        { price_components: [energy(0.4)], restrictions: { start_time: "18:00" } },
        { price_components: [energy(0.35)], restrictions: { day_of_week: ["SUNDAY", "SATURDAY"] } },
        { price_components: [{ type: "FLAT", price: 2, step_size: 1 }, time(3)] },
      ]);
      const unused = new Set(check(version, t).map((i) => i.path));
      assert.deepEqual(
        [...unused],
        ["elements[1].price_components[2]", "elements[2].price_components[0]", "elements[3].price_components[0]", "elements[4].price_components[1]"],
      );
      for (let day = 0; day < 7; day++) {
        for (let hour = 0; hour < 24; hour += 3) {
          const start = DateTime.of(new Date(Date.UTC(2026, 9, 19 + day, hour)).toISOString().replace(".000Z", "Z"));
          const end = DateTime.of(new Date(Date.UTC(2026, 9, 19 + day, hour + 2)).toISOString().replace(".000Z", "Z"));
          const periods = [
            {
              start_date_time: start,
              dimensions: [
                { type: "ENERGY" as const, volume: Decimal.of("10") },
                { type: "TIME" as const, volume: Decimal.of("2") },
              ],
            },
          ];
          const input = { tariffs: [t], periods, end, timeZone: "Europe/Amsterdam" };
          // The items say which component charged each part: calculateCost leaves them out of its result.
          const result = costDetailIn<v221.Price | v230.Price>(version, input);
          for (const item of result.items) {
            const path = `elements[${item.elementIndex}].price_components[${item.componentIndex}]`;
            assert.ok(!unused.has(path), `${version}: ${start} charged ${path}`);
          }
        }
      }
    }
  });
});

describe("checkTariff: an element that is never active", () => {
  test("a minimum at or above its maximum", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        { price_components: [energy()], restrictions: { min_kwh: 10, max_kwh: 10 } },
        { price_components: [energy()], restrictions: { min_current: 32, max_current: 16 } },
        { price_components: [energy()], restrictions: { min_power: 50, max_power: 22 } },
        { price_components: [energy()], restrictions: { min_duration: 3600, max_duration: 1800 } },
        { price_components: [energy()], restrictions: { min_kwh: 0, max_kwh: 10, min_duration: 0, max_duration: 1 } },
        { price_components: [energy()] },
      ]);
      assert.deepEqual(found(version, t), [
        ["elements[0].restrictions.max_kwh", "never_active"],
        ["elements[1].restrictions.max_current", "never_active"],
        ["elements[2].restrictions.max_power", "never_active"],
        ["elements[3].restrictions.max_duration", "never_active"],
      ]);
    }
  });

  test("a maximum of energy or duration of 0 or less, reported once", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        { price_components: [energy()], restrictions: { max_kwh: 0 } },
        { price_components: [energy()], restrictions: { min_duration: 0, max_duration: 0 } },
        { price_components: [energy()] },
      ]);
      assert.deepEqual(found(version, t), [
        ["elements[0].restrictions.max_kwh", "never_active"],
        ["elements[1].restrictions.max_duration", "never_active"],
      ]);
    }
  });

  test("start_date equal to end_date", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        { price_components: [energy()], restrictions: { start_date: "2026-12-24", end_date: "2026-12-24" } },
        { price_components: [energy()] },
      ]);
      assert.deepEqual(found(version, t), [["elements[0].restrictions.end_date", "never_active"]]);
    }
  });

  test("a reservation element that needs energy, current or power", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        { price_components: [time(5)], restrictions: { reservation: "RESERVATION", min_kwh: 1, min_current: 6, min_power: 0 } },
        { price_components: [energy()] },
      ]);
      assert.deepEqual(found(version, t), [
        ["elements[0].restrictions.min_kwh", "never_active"],
        ["elements[0].restrictions.min_current", "never_active"],
      ]);
    }
  });
});

describe("checkTariff: restrictions that OCPI leaves open", () => {
  test("an empty day_of_week", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [{ price_components: [energy(0.3)], restrictions: { day_of_week: [] } }, { price_components: [energy()] }]);
      // calculateCost reads it as every day, so the next element is also never used.
      assert.deepEqual(found(version, t), [
        ["elements[0].restrictions.day_of_week", "ambiguous"],
        ["elements[1].price_components[0]", "never_used"],
      ]);
    }
  });

  test("start_time equal to end_time, except 00:00", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [{ price_components: [time()], restrictions: { start_time: "08:00", end_time: "08:00" } }]);
      assert.deepEqual(found(version, t), [["elements[0].restrictions.end_time", "ambiguous"]]);
      const day = tariff(version, [{ price_components: [time()], restrictions: { start_time: "00:00", end_time: "00:00" } }]);
      assert.deepEqual(found(version, day), []);
    }
  });
});

describe("checkTariff: the tariff, its limits and its taxes", () => {
  test("start_date_time equal to end_date_time", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [{ price_components: [energy()] }], { start_date_time: "2027-01-01T00:00:00Z", end_date_time: "2027-01-01T00:00:00Z" });
      assert.deepEqual(found(version, t), [["end_date_time", "never_valid"]]);
    }
  });

  test("a minimum price above the maximum, and a limit with a negative tax", () => {
    const [excl, incl] = ["excl_vat", "incl_vat"];
    const old = tariff("2.2.1", [{ price_components: [energy()] }], { min_price: { [excl]: 10, [incl]: 9 }, max_price: { [excl]: 5, [incl]: 6 } });
    assert.deepEqual(found("2.2.1", old), [
      ["min_price.incl_vat", "negative_tax"],
      ["min_price.excl_vat", "min_above_max"],
      ["min_price.incl_vat", "min_above_max"],
    ]);
    const now = tariff("2.3.0", [{ price_components: [energy()] }], { min_price: { before_taxes: 10 }, max_price: { before_taxes: 12, after_taxes: 11 } });
    assert.deepEqual(found("2.3.0", now), [["max_price.after_taxes", "negative_tax"]]);
  });

  test("a negative vat, and a step_size of 0 except on a FLAT", () => {
    for (const version of VERSIONS) {
      const t = tariff(version, [
        {
          price_components: [
            { type: "FLAT", price: 0, step_size: 0 },
            { type: "ENERGY", price: 0.25, vat: -5, step_size: 0 },
            { type: "PARKING_TIME", price: 2, step_size: -1 },
          ],
        },
      ]);
      assert.deepEqual(found(version, t), [
        ["elements[0].price_components[1].vat", "negative_tax"],
        ["elements[0].price_components[1].step_size", "step_size_not_positive"],
        ["elements[0].price_components[2].step_size", "step_size_not_positive"],
      ]);
    }
  });

  test("2.3.0: a vat while tax_included is N/A", () => {
    const t = tariff("2.3.0", [{ price_components: [energy(0.25, { vat: 21 }), time(2, { vat: 0 })] }], { tax_included: "N/A" });
    assert.deepEqual(found("2.3.0", t), [["elements[0].price_components[0].vat", "vat_not_applicable"]]);
  });

  test("what OCPI allows is not reported: no fallback, a negative price, tax_included YES without vat", () => {
    const t = tariff("2.3.0", [{ price_components: [energy(-0.1)], restrictions: { start_time: "18:00", end_time: "22:00" } }], { tax_included: "YES" });
    assert.deepEqual(found("2.3.0", t), []);
  });
});
