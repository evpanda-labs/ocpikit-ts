# Calculate CDR costs

A CDR (charge detail record) states what a charging session cost: the CPO calculates it, and the eMSP can check it. You pass the tariffs, the charging periods and the location's time zone to [`calculateCost`](../reference/pricing.md#calculatecost), and it applies OCPI's rules for you, with local times and daylight saving, `step_size`, taxes and rounding, and returns the CDR's nine totals:

```ts
const { totals, issues } = ocpi.calculateCost({
  tariffs: cdr.tariffs ?? [],
  periods: cdr.charging_periods,
  end: cdr.end_date_time,
  timeZone: location.time_zone,
});
```

`totals` holds the nine total fields of a CDR, such as `total_cost`, in the version's own types, and `issues` what the calculation assumed. The calculation is the same in OCPI 2.2.1 and 2.3.0. `calculateCost` makes no requests and changes nothing: the same input always gives the same result.

The rest of this page shows its options, every step it takes, how it rounds, and what it assumes where OCPI does not say.

## What you do

- Keep a copy of each tariff with the session when it starts, and price the session with those copies. A CDR sends them in its `tariffs`.
- Report in each period the dimensions that the tariffs price, as [The options](#the-options) lists.
- Pass each location's own `time_zone`, not the time zone of your servers.
- Set `decimals` from the currency.
- Run [`checkTariff`](check-tariffs.md) on every tariff that you publish.
- Calculate the cost once, when the session ends, and store the result with the CDR.
- Log the [issues](#handle-issues-and-errors), and fix what causes them.

## The options

| Option | What to pass |
|---|---|
| `tariffs` | Every tariff that a period names in its `tariff_id`, in one currency, as it was while the session charged |
| `periods` | The session's charging periods, in order, with the dimensions below |
| `end` | When the last period ends: the CDR's `end_date_time`, or `DateTime.now()` for a running session |
| `timeZone` | The location's `time_zone`, such as `Asia/Kolkata` |
| `decimals` | Optional: the places for money, from 0 to 20, and 2 when left out |

Report in each period the dimensions that the tariffs price:

| Dimension | Report it when |
|---|---|
| ENERGY | Always: the energy charged in the period, in kWh |
| TIME | The vehicle charges: the hours of charging |
| PARKING_TIME | The vehicle is connected and no longer charges |
| RESERVATION_TIME | A reservation came before the session |
| MIN_CURRENT, MAX_CURRENT | An element has `min_current` or `max_current` |
| MIN_POWER, MAX_POWER | An element has `min_power` or `max_power` |

The times, dates and days in a tariff are local to the charger, so `calculateCost` reads the start of each period in `timeZone`, with its daylight saving. See [Clock changes](#clock-changes).

> **Note:** An eMSP reads the time zone from the CPO's Location, as a CDR's location has none.

For `decimals`, use the minor units of the currency: 2 for EUR, USD and INR, 0 for JPY and KRW, and 3 for KWD and BHD.

## How the cost is calculated

The rules are the specification's where it is clear, and those of EVPanda's hub where it is not. [Assumptions](#assumptions) lists the places that the steps do not cover.

Each period is priced as things are at its start. OCPI requires the CPO to start a new period each time another price becomes active: "When an energy changes in price after 17:00. The CPO has to start a new Charging Period at 17:00." A period that runs past such a moment is priced at the price of its start, and `calculateCost` does not split it.

```text
  tariffs, periods, end, timeZone, decimals   (2.2.1 or 2.3.0 objects)
        │  read into one form: the same for both versions from here
        ▼
   1. Check the input ──── not valid ──▶ throws
   2. Pick the tariff of each period
   3. Read each period: energy, charging, parking and reservation time
   4. For each period and each dimension, find the element that prices it
   5. Cost each period: volume × price, and each FLAT once
   6. Apply step_size once for the session
   7. Add the taxes of each item
   8. Apply min_price and max_price, for each tariff
   9. Round each item once: every total is the sum of its items
        │  written as the version's Price
        ▼
  totals, issues
```

### 1. Check the input

The tariffs and the periods must be valid objects of the version, and the tariffs must have one currency. The periods are checked as [`checkChargingPeriods`](check-charging-periods.md) checks them: they must be in order, `end` must not come before the last period starts, each `tariff_id` must name a tariff, and no TIME, PARKING_TIME or reservation time can be below 0. Each number must have at most 1000 decimal places, so that it can be read exactly. Otherwise `calculateCost` throws an `OcpikitError` with the code `invalid_object`, as a tariff that breaks the schema would give a wrong price without a sign. A `timeZone` that `Intl` does not know, or wrong `decimals`, throws a `TypeError`. See [Errors](../reference/pricing.md#errors).

### 2. Pick the tariff

A period's `tariff_id` names its tariff, case-insensitively. A period without one, among periods that have one, is free, with the issue `no_tariff`: OCPI says that then "no Tariff is relevant". When no period has a `tariff_id`, one tariff prices them all.

### 3. Read each period

A period lasts until the next period starts, or until `end`, and its time runs in this order: reservation, charging, then parking. ENERGY, or ENERGY_IMPORT when there is no ENERGY, is the energy charged. TIME, PARKING_TIME and RESERVATION_TIME are hours. The current and the power are kept for the restrictions.

### 4. Find the element

Each dimension, on its own, is priced by the first element that has a component of it and whose restrictions all hold at the start of the period. When none matches, the dimension is free for the period. In an element with two components of one dimension, only the first is used. Every minimum is inclusive and every maximum exclusive: `min_kwh` 10 holds at 10 kWh, and `max_kwh` 10 does not.

| Restriction | How it is read |
|---|---|
| `start_time`, `end_time` | The local time at the start of the period. An `end_time` before the `start_time` runs past midnight, and `00:00` as `end_time` is the end of the day |
| `start_date`, `end_date` | The local date at the start of the period |
| `day_of_week` | The local day at the start of the period |
| `min_kwh`, `max_kwh` | The energy charged before the period |
| `min_duration`, `max_duration` | The seconds from the start of charging to the start of the period |
| `min_current`, `max_current` | The period's MIN_CURRENT for a minimum and MAX_CURRENT for a maximum, or else its CURRENT |
| `min_power`, `max_power` | The same, with MIN_POWER, MAX_POWER and POWER |
| `reservation` | Applies only to reservation time, as the next table shows |
| `booking` | 2.3.0 only: never applies, as a booking's cost is not in charging periods |

Reservation time is priced only by the elements with a `reservation` restriction, and its own duration counts from the start of the reservation:

| The period has | Priced by |
|---|---|
| RESERVATION_TIME, with charging or parking after it | The `RESERVATION` elements |
| RESERVATION_TIME, with nothing after it | The `RESERVATION_EXPIRES` elements first, then the `RESERVATION` elements |
| RESERVATION_EXPIRES, 2.3.0 only | The same as an expired reservation |

### 5. Cost each period

Each dimension of a period costs its volume times the price, as one item. A FLAT is charged once for each tariff: for charging, in `total_fixed_cost`; for parking, from an element that prices only PARKING_TIME and FLAT, in `total_parking_cost`; and for a reservation, in `total_reservation_cost`.

### 6. step_size

OCPI applies `step_size` once for each session, to what was billed, and the extra goes on the last item. The energy is rounded up, in Wh, to the `step_size` of the last ENERGY item. Of TIME and PARKING_TIME, only the one billed last is rounded, in seconds, as OCPI's example of 21 minutes of charging and 7 of parking shows. A reservation's time is rounded on its own. A `step_size` of 0 does not round, and negative energy is not rounded.

### 7. Taxes

| `tax_included` | With `vat` | Without `vat` |
|---|---|---|
| NO, and every 2.2.1 tariff | The tax is added at the `vat` | 2.2.1: no tax. 2.3.0: no taxes are listed, as they are added later |
| YES, 2.3.0 only | The price before taxes is the price divided by 1 + vat / 100 | `before_taxes` holds the price with taxes, with the issue `taxes_unknown` |
| N/A, 2.3.0 only | No tax, with the issue `vat_not_applicable` for a `vat` other than 0 | No tax |

In 2.3.0, a Price lists its taxes, one entry for each rate. In 2.2.1, it has `excl_vat` and `incl_vat`.

### 8. Limits

For each tariff, the total of its items, reservation included, is raised to its `min_price` or lowered to its `max_price`, before and after taxes each on its own. The items stay as they are, and only `total_cost` changes, by the difference between the rounded limit and the rounded sum of the items. See [min_price and max_price](../reference/pricing.md#min_price-and-max_price).

## Rounding

All arithmetic is exact, with fractions and no floating point. A number is rounded only when it is written, half away from zero, and only once:

- **Items:** an item's amount before taxes and its amount after taxes are each worked out exactly from the price, then rounded to `decimals` places. Its tax is the difference, so the amount before taxes plus the tax is always the amount after taxes. With `tax_included` YES, the price is the amount after taxes, and the amount before taxes is worked out from it.
- **Totals:** each total is the sum of its rounded items, and `total_cost` the sum of the five other costs and of what the limits change, so every number on an invoice adds up.
- **Volumes:** energy to 3 places, whole Wh, and time to 4 places, written without zeros at the end: `0.75`, not `0.750`.

Rounding once gives the right cent where rounding in between does not. 1.020 kWh at 0.2345 per kWh, with 15% tax:

| Step | Rounded once | Rounded in between |
|---|---|---|
| Before taxes | 0.23919, so 0.24 | 0.239, to 3 places |
| After taxes | 0.2750685, so 0.28 | 0.239 × 1.15 = 0.27485, so 0.27 |
| Tax | 0.28 less 0.24: 0.04 | 0.03 |

Because each item is rounded, a total can be a cent away from the exact cost of the whole session, as [Rounding each item](#rounding-each-item) shows.

## Assumptions

Where OCPI does not say how to price, and the steps above do not say, `calculateCost` does as EVPanda's hub does:

| Where OCPI is not clear | What `calculateCost` does |
|---|---|
| `min_current` and `max_current` | A minimum must hold for the whole period, and so must a maximum |
| A period that does not report the current or power | The element that restricts it does not apply, with the issue `current_unknown` or `power_unknown` |
| An empty `day_of_week` | Every day, as OCPI reads an empty list as a missing field |
| `start_time` equal to `end_time` | The whole day |
| A period without TIME | Its charging time is its length, less its parking and reservation time, with the issue `time_derived` |
| TIME and PARKING_TIME | Read to the whole second, so 0.6667 hours is 40 minutes |
| RESERVATION_OVERTIME, in 2.3.0 | Priced as charging or parking time, with the issue `reservation_overtime`. The reservation before it has not expired |
| A limit with only its amount before taxes | Moves the amount after taxes at the session's own rate, or at the tariff's one rate when the session cost nothing |
| Several tariffs, and no `tariff_id` | The first tariff valid when the session starts, or the first tariff if none is valid, with the issue `tariff_assumed` |
| A period outside its tariff's dates | Still priced by that tariff, with the issue `tariff_not_valid` |

## Clock changes

A period's start is a moment in UTC, and a moment in UTC has one local time, also on a day the clock changes. `calculateCost` reads that local time once for each period, and needs no other rule for daylight saving. In Amsterdam, a tariff of 0.40 for each kWh from 08:00 to 20:00, and 0.25 at other times, prices a night of charging like this:

| Period starts, UTC | Local time | Price |
|---|---|---|
| 27 March 2027, 18:00 | 19:00 | 0.40 |
| 27 March 2027, 19:00 | 20:00 | 0.25 |
| 28 March 2027, 01:00, as the clock moves forward | 03:00 | 0.25 |
| 28 March 2027, 06:00 | 08:00 | 0.40 |

The two cases that are special on a clock change follow from this:

- **The clock moves forward:** no period starts in the hour that is skipped, so a `start_time` of `02:30` applies from the first period that starts after the change.
- **The clock moves back:** the hour from 02:00 to 03:00 occurs twice, so a period that starts in either of them is in a restriction from `02:00` to `03:00`. OCPI cannot say "only the first 02:30", as its tariffs have times of day and not moments.

The time zone is not in a CDR: its `cdr_location` has none, in 2.2.1 and in 2.3.0. Take it from the Location, whose `time_zone` OCPI requires.

## Examples

### A price change and parking

This tariff charges 18 INR for each kWh, 24 INR between 18:00 and 22:00, and 60 INR for each hour of parking, billed per 5 minutes, each with 18% GST:

```json
{
  "country_code": "IN",
  "party_id": "ACM",
  "id": "AC-22",
  "currency": "INR",
  "elements": [
    { "price_components": [{ "type": "ENERGY", "price": 24, "vat": 18, "step_size": 1 }], "restrictions": { "start_time": "18:00", "end_time": "22:00" } },
    { "price_components": [{ "type": "ENERGY", "price": 18, "vat": 18, "step_size": 1 }] },
    { "price_components": [{ "type": "PARKING_TIME", "price": 60, "vat": 18, "step_size": 300 }] }
  ],
  "last_updated": "2026-12-01T00:00:00Z"
}
```

A driver charges 15 kWh from 17:30 to 18:30, India time, and stays 22 minutes more. The price changes at 18:00, so the CPO starts a new period there, and one more for the parking:

```ts
const periods: ocpi.ChargingPeriod[] = [
  {
    start_date_time: DateTime.of("2026-12-30T12:00:00Z"),
    dimensions: [
      { type: "ENERGY", volume: Decimal.of("7.5") },
      { type: "TIME", volume: Decimal.of("0.5") },
    ],
    tariff_id: CiString.of("AC-22"),
  },
  {
    start_date_time: DateTime.of("2026-12-30T12:30:00Z"),
    dimensions: [
      { type: "ENERGY", volume: Decimal.of("7.5") },
      { type: "TIME", volume: Decimal.of("0.5") },
    ],
    tariff_id: CiString.of("AC-22"),
  },
  {
    start_date_time: DateTime.of("2026-12-30T13:00:00Z"),
    dimensions: [{ type: "PARKING_TIME", volume: Decimal.of("0.3667") }],
    tariff_id: CiString.of("AC-22"),
  },
];
const end = DateTime.of("2026-12-30T13:22:00Z");
const { totals } = ocpi.calculateCost({ tariffs: [tariff], periods, end, timeZone: "Asia/Kolkata" });

for (const name of ["total_energy_cost", "total_parking_cost", "total_cost"] as const) {
  console.log(name, JSON.stringify(totals[name]));
}
```

```text
total_energy_cost {"excl_vat":315.00,"incl_vat":371.70}
total_parking_cost {"excl_vat":25.00,"incl_vat":29.50}
total_cost {"excl_vat":340.00,"incl_vat":401.20}
```

The first period starts at 17:30, so its 7.5 kWh cost 18 INR each, 135.00. The second starts at 18:00, so its 7.5 kWh cost 24 INR each, 180.00. Had the CPO sent one period from 17:30, all 15 kWh would cost 18 INR each. The parking is billed per 5 minutes, so its 22 minutes are billed as 25, at 60 INR an hour. The total after taxes, 401.20, is the sum of the energy and the parking, so an invoice can list them as its lines.

### Rounding each item

The specification's complex tariff (`tariff_4`, id 14) charges a start fee of 2.50 at 15% VAT, time at 20% and parking at 10%. On a Monday, a driver charges 25 kWh in 2.75 hours at 16 A, and parks for 42 minutes:

```ts
const periods: ocpi.ChargingPeriod[] = [
  {
    start_date_time: DateTime.of("2026-10-26T08:30:00Z"),
    dimensions: [
      { type: "ENERGY", volume: Decimal.of("25") },
      { type: "TIME", volume: Decimal.of("2.75") },
      { type: "MAX_CURRENT", volume: Decimal.of("16") },
    ],
  },
  { start_date_time: DateTime.of("2026-10-26T11:15:00Z"), dimensions: [{ type: "PARKING_TIME", volume: Decimal.of("0.7") }] },
];
const end = DateTime.of("2026-10-26T11:57:00Z");
for (const decimals of [2, 4]) {
  const { totals } = ocpi.calculateCost({ tariffs: [tariff], periods, end, timeZone: "Europe/Amsterdam", decimals });
  console.log(decimals, JSON.stringify(totals.total_cost));
  for (const name of ["total_fixed_cost", "total_time_cost", "total_parking_cost"] as const) {
    console.log(" ", name, JSON.stringify(totals[name]));
  }
}
```

```text
2 {"excl_vat":9.00,"incl_vat":10.31}
  total_fixed_cost {"excl_vat":2.50,"incl_vat":2.88}
  total_time_cost {"excl_vat":2.75,"incl_vat":3.30}
  total_parking_cost {"excl_vat":3.75,"incl_vat":4.13}
4 {"excl_vat":9.0000,"incl_vat":10.3000}
  total_fixed_cost {"excl_vat":2.5000,"incl_vat":2.8750}
  total_time_cost {"excl_vat":2.7500,"incl_vat":3.3000}
  total_parking_cost {"excl_vat":3.7500,"incl_vat":4.1250}
```

The start fee after taxes is 2.875, and the parking 4.125: each rounds up to the next cent. The total, 10.31, is the sum of the three costs, so the invoice adds up. The specification gives the exact cost, 10.30.

## Use it in production

### Check the input before you price it

Check the tariffs and the periods first, to find their problems before you rely on a price:

```ts
const issues = [
  ...ocpi.checkTariff(tariff),
  ...ocpi.checkChargingPeriods(session.charging_periods ?? [], { end: session.end_date_time }),
];
if (issues.length > 0) log.warn("the cost may be wrong", { issues });
```

[`checkTariff`](check-tariffs.md) finds the problems in a tariff, and [`checkChargingPeriods`](check-charging-periods.md) those in a list of periods: periods out of order or starting together, a dimension type twice in one period, a negative duration, a minimum above its maximum, and more time than a period lasts. Pass `end` when you have it, so that the last period has a length too. `calculateCost` runs the same checks, and throws only for the problems that make a price impossible.

### Price a CDR as a CPO

Calculate the cost when the session ends, and copy the totals into the CDR:

```ts
const periods = session.charging_periods ?? [];
const end = session.end_date_time ?? DateTime.now();
const { totals } = ocpi.calculateCost({ tariffs: [tariff], periods, end, timeZone: location.time_zone });

const priced: ocpi.CDR = {
  // ... the CDR's id, start, token and location
  end_date_time: end,
  currency: tariff.currency,
  tariffs: [tariff],
  charging_periods: periods,
  ...totals,
};
await db.cdrs.save(priced);
```

`...totals` sets the CDR's nine total fields, and its other fields stay yours. Build the invoice from the same totals, and do not round them again. To send the CDR, see [Send a CDR](send-requests.md#send-a-cdr).

### Check a CDR as an eMSP

A CDR carries its tariffs and its charging periods, so you can calculate its cost again:

```ts
const site: ocpi.Location = await db.locations.get(cdr.cdr_location.id);
const { totals } = ocpi.calculateCost({
  tariffs: cdr.tariffs ?? [],
  periods: cdr.charging_periods,
  end: cdr.end_date_time,
  timeZone: site.time_zone,
});

const ours = totals.total_cost.incl_vat ?? totals.total_cost.excl_vat;
const theirs = cdr.total_cost.incl_vat ?? cdr.total_cost.excl_vat;
if (Math.abs(ours.toNumber() - theirs.toNumber()) > 0.05) {
  log.warn("CDR total differs", { id: cdr.id, ours, theirs });
}
```

A CPO that rounds in another way can differ by up to half a cent for each price it charges, so this check accepts 0.05 at 2 places. Choose the difference that you accept. When the totals differ by more, compare the five costs one by one, such as `total_energy_cost`, to find the part that differs.

> **Note:** In a credit CDR, `credit` is `true`, and only `total_cost` holds the negative amounts of the original CDR. `calculateCost` prices the session, so compare the credit CDR's `total_cost` with the negative of yours.

### Show the cost of a running session

A Session has a `total_cost` too, which the driver sees while charging. Calculate it from the periods so far, with the current time as `end`:

```ts
const periods = session.charging_periods ?? [];
if (periods.length > 0) {
  const { totals } = ocpi.calculateCost({ tariffs: [tariff], periods, end: DateTime.now(), timeZone: location.time_zone });
  await db.sessions.save({ ...session, total_cost: totals.total_cost, last_updated: DateTime.now() });
}
```

> **Note:** A session with no charging periods yet has no cost: `calculateCost` throws for an empty list.

### Handle issues and errors

An issue says what `calculateCost` assumed, and the cost is still calculated. An error means that the input cannot be priced:

```ts
try {
  const { totals, issues } = ocpi.calculateCost({ tariffs: cdr.tariffs ?? [], periods: cdr.charging_periods, end: cdr.end_date_time, timeZone: location.time_zone });
  for (const issue of issues) log.warn("CDR priced with an assumption", { id: cdr.id, issue });
  await db.cdrs.saveCost(cdr.id, totals);
} catch (err) {
  if (!(err instanceof OcpikitError) || err.code !== "invalid_object") throw err;
  log.error("cannot price CDR", { id: cdr.id, issues: err.issues });
}
```

A charger that reports only the energy, for an hour, gives a period without TIME, and this issue:

```json
{"path":"periods[0].dimensions","rule":"time_derived","message":"has no TIME, so TIME is taken as 1: its length less its parking and reservation time"}
```

A period whose `tariff_id` is `AC-7`, which no tariff has, throws, and `err.issues` is:

```json
[{"path":"periods[0].tariff_id","rule":"unknown_tariff","message":"matches the id of no tariff in tariffs","value":"AC-7"}]
```

Every issue is listed in [Issues](../reference/pricing.md#issues). Fix the periods that cause them.

## Checked against the specification

[The tests](https://github.com/evpanda-labs/ocpikit-ts/blob/master/test/pricing.test.ts) price every example of the Tariffs and CDRs modules, in both versions, from the specification's own tariff files. They also check, over many generated sessions, that every total is the sum of its items and that both versions agree. Three of the specification's figures are wrong, and the tests give the right ones:

| Example | The specification | `calculateCost` |
|---|---|---|
| The complex tariff, on a Saturday | 12.28 before taxes, as it bills 1.9 hours at 1.20, not at the tariff's 1.25 | 12.375 |
| step_size when parking becomes free, in the 2.2.1 PDF | 0.80 | 0.73, as the later text says |
| The energy of the alternative URL tariff, in 2.3.0 | 5.11, without the tariff's step of 100 Wh | 5.13 |

## Compared with ocpi-tariffs

[A script](https://github.com/evpanda-labs/ocpikit-ts/blob/master/scripts/compare-costs.ts) also prices the OCPI 2.2.1 test data of [ocpi-tariffs](https://codeberg.org/tandemdrive/ocpi-tariffs), TandemDrive's cost calculator in Rust, at commit `65c9daa`. The data has 15 CDRs with their totals, and 100 generated sessions with the totals expected, each within a tolerance, mostly 0.10. The script starts a new period in each session wherever a price can change, as a CPO must and as TandemDrive's generator does. 10 of the CDRs agree to the cent, and 92 of the sessions agree within their tolerance. The others differ for these reasons:

| Cases | ocpi-tariffs | `calculateCost` |
|---|---|---|
| 2 CDRs with a period that has no TIME | Bills no TIME for the period | Bills the rest of the period as TIME, as [Assumptions](#assumptions) says |
| 1 CDR with two energy items | Rounds the exact total, 1.8370, to 1.84 | Rounds each item, so the total is 1.60 plus 0.23, as [Rounding](#rounding) says |
| 2 Credit CDRs | Negates `total_cost`, as OCPI says for a Credit CDR | Prices the session. Negate `total_cost` yourself for a Credit CDR |
| 8 sessions, on 5 tariffs | Prices them, with warnings | Throws, as `SESSION_TIME` and a `max_price` written as a number are not valid 2.2.1 |

## Reference

- [Cost calculation](../reference/pricing.md): the input, the result, every issue and error, and the differences between the versions
- [Check a tariff](check-tariffs.md): find the problems in a tariff before you publish it
- [Check charging periods](check-charging-periods.md): find the problems in a list of charging periods before you price it
- [Send a CDR](send-requests.md#send-a-cdr): send the CDR to the eMSP of its token
