# Charging period checks

This page describes `checkChargingPeriods`, which finds the problems in a list of charging periods, and lists every rule. A charging period is a part of a session: its start, and its dimensions, such as energy, time and parking. After it validates each period, `checkChargingPeriods` finds what no single period shows, such as periods out of order or more time than a period lasts. For an introduction, see [Check charging periods](../guides/check-charging-periods.md).

## checkChargingPeriods

```ts
import type { DateTime, Issue } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";

declare function checkChargingPeriods(periods: ocpi.ChargingPeriod[], options?: { end?: DateTime | undefined }): Issue[];
```

`checkChargingPeriods` takes a list of ChargingPeriod objects of its version, such as the `charging_periods` of a CDR or a Session, and returns a list of [`Issue`](validation.md#issue). It never throws. It is the same in both versions.

```ts
import * as ocpi from "@evpanda/ocpikit/v221";

const issues = ocpi.checkChargingPeriods(cdr.charging_periods, { end: cdr.end_date_time });
```

1. When `periods` is not a list, or is empty, it returns one issue, `type` or `min_items`, with the path `""`.
2. When `validate("ChargingPeriod", period)` finds issues in any period, or `end` is not a DateTime, it returns them, and nothing else.
3. Otherwise, it returns the problems in [Rules](#rules). An empty list means that it found none.

A path starts at the list: `[1].start_date_time` is in the second period. In `calculateCost`, the same issue has the path `periods[1].start_date_time`.

## end

Each period ends when the next one starts, as OCPI says. `end` is optional: it is when the last period ends, such as the CDR's `end_date_time`. Without it, the last period has no length, so `end_before_start` and `longer_than_period` do not check it.

## Rules

| Rule | Path | When |
|---|---|---|
| `out_of_order` | `[i].start_date_time` | A period starts before the one before it |
| `zero_length` | `[i].start_date_time` | A period starts when the one before it starts, so that one lasts no time |
| `end_before_start` | `end` | `end` is before the start of the last period |
| `repeated_type` | `[i].dimensions[j].type` | A period reports a dimension type twice |
| `negative` | `[i].dimensions[j].volume` | A TIME, PARKING_TIME or reservation time is below 0. The issue holds the volume in `value` |
| `min_above_max` | `[i].dimensions[j].volume` | MIN_CURRENT is above MAX_CURRENT, or MIN_POWER is above MAX_POWER |
| `longer_than_period` | `[i].dimensions` | The period's reservation, charging and parking time add up to more than its length, by more than a second |
| `out_of_range` | `[i].dimensions[j].volume` | The volume has more than 1000 decimal places, or ends in more than 1000 zeros, so it cannot be read exactly |

For a period of 30 minutes with 45 minutes of TIME, followed by a negative PARKING_TIME, with an `end` 30 minutes after the second period starts:

```json
[
  {
    "path": "[0].dimensions",
    "rule": "longer_than_period",
    "message": "add up to 0.75 hours of reservation, charging and parking time, more than the 0.5 hours the period lasts"
  },
  {
    "path": "[1].dimensions[0].volume",
    "rule": "negative",
    "message": "is below 0: a duration cannot be negative",
    "value": -0.25
  }
]
```

## In calculateCost

`calculateCost` runs the same checks on its `periods`, with its `end`. It throws an `OcpikitError` with the code `invalid_object` for the problems that make a price impossible. It lists the others as issues of its result, and prices the periods as they are:

| Rule | In `calculateCost` |
|---|---|
| `type` | Throws a `TypeError`: `periods` that is not a list is a mistake in your code |
| `min_items`, the issues of `validate`, `out_of_order`, `end_before_start`, `negative`, `out_of_range` | Throws |
| `zero_length` | An issue of the result |
| `repeated_type` | An issue of the result. The volumes are added up |
| `min_above_max`, `longer_than_period` | An issue of the result |

See [Errors](pricing.md#errors) and [Issues](pricing.md#issues) in Cost calculation.

## What is not reported

| What | Why it is not reported |
|---|---|
| A negative ENERGY, CURRENT or POWER, or a negative minimum or maximum of them | OCPI allows it when power flows to the grid |
| CURRENT, POWER, ENERGY_IMPORT, ENERGY_EXPORT or STATE_OF_CHARGE | A Session may report them. `validate("CDR")` reports them in a CDR, as [`session_only`](validation.md#logic-rules) |
| A `tariff_id` that names no tariff | It needs the tariffs. `calculateCost` checks it |
| Periods that do not add up to the CDR's `total_energy`, `total_time` or `total_parking_time`, or start before the CDR | It needs the whole CDR |
| More ENERGY than MAX_POWER allows in the period's length | Meters round, so it would report periods that are right |
