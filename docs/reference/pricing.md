# Cost calculation

This page describes `calculateCost`, which calculates the cost of a charging session from its charging periods and its tariffs: its input, its result, its issues and its errors. It returns the nine totals of a CDR (the charge detail record of a session) in the version's own types, calculated with exact numbers, and reads the times in the tariffs in the location's time zone, which you pass. How the cost is calculated, step by step, with its rounding and its assumptions, is in [Calculate CDR costs](../guides/costs.md).

## calculateCost

```ts
import type * as ocpi from "@evpanda/ocpikit/v221";

declare function calculateCost(input: ocpi.CostInput): ocpi.CostResult;
```

`calculateCost` takes the Tariff and ChargingPeriod objects of its version, and returns that version's Price. Both versions run the same calculation, described in [How the cost is calculated](../guides/costs.md#how-the-cost-is-calculated). The versions differ only in how the input is read and how the Price is written, as [Differences between the versions](#differences-between-the-versions) lists.

```ts
import * as ocpi from "@evpanda/ocpikit/v221";

const { totals, issues } = ocpi.calculateCost({
  tariffs: cdr.tariffs ?? [],
  periods: cdr.charging_periods,
  end: cdr.end_date_time,
  timeZone: "Europe/Amsterdam",
});
```

It returns a [`CostResult`](#costresult), and throws when the input is not valid, as [Errors](#errors) describes. It does not change its input, and it makes no requests.

### CostInput

| Field | Type | Default | Description |
|---|---|---|---|
| `tariffs` | Tariff list | Required | Every tariff that the periods name in `tariff_id`. All in one currency |
| `periods` | ChargingPeriod list | Required | The session's charging periods, in order. Each ends where the next starts, and is priced as things are at its start |
| `end` | `DateTime` | Required | When the last period ends: the CDR's `end_date_time`, or `DateTime.now()` for a running session |
| `timeZone` | `string` | Required | The location's `time_zone`, such as `Europe/Amsterdam`. Times, dates and days in the tariffs are read in it |
| `decimals` | `number` | `2` | Places for money, from 0 to 20: 0 for JPY, 3 for KWD |

## The result

### CostResult

| Field | Type | Description |
|---|---|---|
| `totals` | [`CdrTotals`](#cdrtotals) | The CDR's total fields, as OCPI names them |
| `issues` | `Issue` list | What was assumed, with the path into the input. See [Issues](#issues) |

### CdrTotals

All nine fields are always given, and 0 when nothing was charged. Their types are the version's own, so a CPO copies them into its CDR, and an eMSP compares them with the CDR's.

| Field | Type | What it holds |
|---|---|---|
| `total_cost` | Price | The five costs below, and any `min_price` or `max_price` |
| `total_fixed_cost` | Price | The FLAT components of charging: the start fees |
| `total_energy` | `Decimal`, kWh | ENERGY in the periods, or ENERGY_IMPORT for a period without ENERGY, to 3 places |
| `total_energy_cost` | Price | The ENERGY components |
| `total_time` | `Decimal`, hours | From the first period's start to `end`, reservation included, to 4 places |
| `total_time_cost` | Price | The TIME components, without a reservation's |
| `total_parking_time` | `Decimal`, hours | PARKING_TIME in the periods, to 4 places |
| `total_parking_cost` | Price | The PARKING_TIME components and the parking FLAT |
| `total_reservation_cost` | Price | The TIME and FLAT components of a reservation |

`total_cost` is the sum of the five other costs, before and after taxes, unless a tariff's `min_price` or `max_price` applied. So an invoice can list the five costs as its lines, and they add up. The CDR's other fields, such as `currency`, `credit` and the location, stay yours.

### min_price and max_price

A limit changes only `total_cost`: the five other costs stay as they are. The difference between `total_cost` and their sum is what the limit added, or removed for a `max_price`. On an invoice, it is a line of its own.

The specification's tariff with a minimum price (id 20) charges 0.25 per kWh and at least 0.50 before taxes. For 1 kWh, in 2.2.1, `total_energy_cost` is 0.25 before taxes and 0.28 after, and `total_cost` is 0.50 and 0.55. The minimum price added 0.25 and 0.27.

### An example

The specification's tariff with a start fee, energy and parking (id 18): 0.50 to start, 0.25 per kWh and 2.00 per hour of parking, billed per 15 minutes. The driver charges 20 kWh in an hour and stays 40 minutes more:

```ts
const result = ocpi.calculateCost({
  tariffs: [tariff],
  periods: [
    {
      start_date_time: DateTime.of("2026-10-20T08:00:00Z"),
      dimensions: [
        { type: "ENERGY", volume: Decimal.of("20") },
        { type: "TIME", volume: Decimal.of("1") },
      ],
    },
    { start_date_time: DateTime.of("2026-10-20T09:00:00Z"), dimensions: [{ type: "PARKING_TIME", volume: Decimal.of("0.6667") }] },
  ],
  end: DateTime.of("2026-10-20T09:40:00Z"),
  timeZone: "Europe/Amsterdam",
});
console.log(JSON.stringify(result, null, 2));
```

```json
{
  "totals": {
    "total_cost": {
      "excl_vat": 7.00,
      "incl_vat": 7.90
    },
    "total_fixed_cost": {
      "excl_vat": 0.50,
      "incl_vat": 0.60
    },
    "total_energy": 20,
    "total_energy_cost": {
      "excl_vat": 5.00,
      "incl_vat": 5.50
    },
    "total_time": 1.6667,
    "total_time_cost": {
      "excl_vat": 0.00,
      "incl_vat": 0.00
    },
    "total_parking_time": 0.6667,
    "total_parking_cost": {
      "excl_vat": 1.50,
      "incl_vat": 1.80
    },
    "total_reservation_cost": {
      "excl_vat": 0.00,
      "incl_vat": 0.00
    }
  },
  "issues": []
}
```

The 40 minutes of parking are billed as 45: 0.75 hours at 2.00 is 1.50. The same session in 2.3.0 lists its taxes by rate:

```json
{
  "before_taxes": 7.00,
  "taxes": [
    {
      "name": "VAT",
      "percentage": 20.0,
      "amount": 0.40
    },
    {
      "name": "VAT",
      "percentage": 10.0,
      "amount": 0.50
    }
  ]
}
```

## Issues

An issue says what `calculateCost` assumed, where the input did not say. Each is an [`Issue`](validation.md#issue), and the path is into the input. The cost is still calculated.

| Rule | Path | When |
|---|---|---|
| `no_tariff` | `periods[i]` | A period has no `tariff_id`, while other periods have one. It is free |
| `tariff_assumed` | `periods` | No period has a `tariff_id`, and there are several tariffs. The first tariff valid when the session starts prices them, or the first tariff if none is valid |
| `tariff_not_valid` | `tariffs[i].start_date_time` or `.end_date_time` | A tariff prices a period that starts before its start or at or after its end |
| `time_derived` | `periods[i].dimensions` | A period has no TIME. Its charging time is its length, less its parking and reservation time |
| `longer_than_period` | `periods[i].dimensions` | The period's times add up to more than its length |
| `zero_length` | `periods[i].start_date_time` | A period starts when the one before it starts, so that one lasts no time |
| `repeated_type` | `periods[i].dimensions[j].type` | A period reports a dimension type twice. The volumes are added up |
| `min_above_max` | `periods[i].dimensions[j].volume` | A period's MIN_CURRENT or MIN_POWER is above its MAX_CURRENT or MAX_POWER |
| `current_unknown` | `periods[i].dimensions` | An element restricts the current, and the period does not report it. The element does not apply |
| `power_unknown` | `periods[i].dimensions` | The same for the power |
| `reservation_overtime` | `periods[i].dimensions[j]` | 2.3.0 only: RESERVATION_OVERTIME is priced as charging or parking time |
| `vat_not_applicable` | `tariffs[i].elements[e].price_components[c].vat` | 2.3.0 only: a `vat` other than 0 is given while `tax_included` is N/A. No tax is added |
| `taxes_unknown` | `tariffs[i].elements[e].price_components[c].vat` | 2.3.0 only: no `vat` while `tax_included` is YES. `before_taxes` holds the price with taxes |

The issues of the complex tariff, for a period that reports no current:

```json
[
  {
    "path": "periods[0].dimensions",
    "rule": "current_unknown",
    "message": "has no MAX_CURRENT, so tariffs[0].elements[1], which has max_current, does not apply to it"
  },
  {
    "path": "periods[0].dimensions",
    "rule": "current_unknown",
    "message": "has no MIN_CURRENT, so tariffs[0].elements[2], which has min_current, does not apply to it"
  }
]
```

## Errors

These mistakes in your code throw a `TypeError`: a wrong `timeZone` or `decimals`, an input that is not an object, and `tariffs` or `periods` that is not a list. For example:

```text
TypeError: timeZone must be a time zone Intl knows, such as Europe/Amsterdam: got "Amsterdam"
TypeError: decimals must be a whole number from 0 to 20: got 2.5
```

An input that cannot be priced throws an `OcpikitError` with the code `invalid_object` and the issues in `err.issues`. First, each tariff, each period and `end` are validated as the version's Tariff, ChargingPeriod and DateTime, with each issue's path into the input, such as `tariffs[0].currency`. Then:

| Rule | Path | When |
|---|---|---|
| `min_items` | `tariffs` or `periods` | The list is empty |
| `out_of_range` | A number in `tariffs[i]`, or `periods[i].dimensions[j].volume` | It has more than 1000 decimal places, or ends in more than 1000 zeros, so it cannot be read exactly |
| `other_currency` | `tariffs[i].currency` | A tariff is in another currency than the first |
| `out_of_order` | `periods[i].start_date_time` | A period starts before the one before it |
| `negative` | `periods[i].dimensions[j].volume` | A TIME, PARKING_TIME or reservation time is below 0 |
| `unknown_tariff` | `periods[i].tariff_id` | No tariff in `tariffs` has this id |
| `end_before_start` | `end` | `end` is before the start of the last period |

`out_of_range` checks the numbers that `calculateCost` reads exactly: each volume, a component's `price` and `vat`, the amounts of `min_price` and `max_price`, and the restrictions `min_kwh`, `max_kwh`, `min_current`, `max_current`, `min_power` and `max_power`. Validation reads `2e-1000000` as 0, but its exact value has a million digits, and calculating with it would take too long.

A negative ENERGY, CURRENT or POWER, or a negative minimum or maximum of them, is not an issue: OCPI allows it when power flows to the grid.

The issues `other_currency`, `unknown_tariff` and `negative` hold the field's value in `value`, and no message holds it. For a period whose `tariff_id` is 99, which no tariff has, and an `end` before it, `err.message` is:

```text
calculateCost's input is not valid: end: is before the start of the last period; periods[0].tariff_id: matches the id of no tariff in tariffs
```

`err.issues` is:

```json
[
  {
    "path": "end",
    "rule": "end_before_start",
    "message": "is before the start of the last period"
  },
  {
    "path": "periods[0].tariff_id",
    "rule": "unknown_tariff",
    "message": "matches the id of no tariff in tariffs",
    "value": "99"
  }
]
```

## Differences between the versions

The calculation is the same for both versions. Only these differ:

| Difference | OCPI 2.2.1 | OCPI 2.3.0 |
|---|---|---|
| Prices | Always without tax | As `tax_included` says: YES, NO or N/A |
| A component without `vat` | No VAT, so the amount after taxes is the amount before | See [Taxes](../guides/costs.md#7-taxes) |
| A Price | `excl_vat` and `incl_vat` | `before_taxes`, and `taxes` with one entry for each rate |
| `min_price`, `max_price` | `excl_vat`, `incl_vat` | `before_taxes`, `after_taxes` |
| Bookings | Do not exist | An element with a `booking` restriction does not apply |
| Reservations | RESERVATION_TIME | Also RESERVATION_EXPIRES and RESERVATION_OVERTIME |
