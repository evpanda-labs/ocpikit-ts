# Tariff checks

This page describes `checkTariff`, which finds the problems in a tariff that its schema cannot see, and lists every rule. It finds components that are never used, elements that never apply, a minimum price above the maximum, a negative tax, and restrictions that systems read in different ways, so you can correct a tariff before you publish it. For an introduction, see [Check a tariff](../guides/check-tariffs.md).

## checkTariff

```ts
import type { Issue } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";

declare function checkTariff(tariff: ocpi.Tariff): Issue[];
```

`checkTariff` takes a Tariff of its version, and returns a list of [`Issue`](validation.md#issue), each with a path into the tariff. It never throws. It is the same in both versions, except for `vat_not_applicable`, which only 2.3.0 has.

1. When `validate("Tariff", tariff)` finds issues, `checkTariff` returns them, and nothing else.
2. Otherwise, when a number that `calculateCost` reads is out of range, `checkTariff` returns an issue `out_of_range` for each, and nothing else.
3. Otherwise, it returns the other problems in [Rules](#rules). An empty list means that it found none.

`checkTariff` reads a tariff as [`calculateCost`](../guides/costs.md#how-the-cost-is-calculated) does. The server never runs it, and a partner's tariff with these problems is still accepted.

## Rules

| Rule | Path | When |
|---|---|---|
| `never_used` | `elements[i].price_components[k]` | An earlier element prices the same dimension with no restrictions |
| `never_used` | `elements[i].price_components[k]` | An earlier element prices the same dimension with the same restrictions |
| `never_used` | `elements[i].price_components[k]` | It is the second component of its dimension in its element |
| `never_active` | `elements[i].restrictions.max_kwh`, `max_current`, `max_power` or `max_duration` | The maximum is at or below its minimum |
| `never_active` | `elements[i].restrictions.max_kwh` or `max_duration` | The maximum is 0 or less |
| `never_active` | `elements[i].restrictions.end_date` | It is the same day as `start_date` |
| `never_active` | `elements[i].restrictions.min_kwh`, `min_current` or `min_power` | It is above 0 in a reservation element |
| `never_valid` | `end_date_time` | It is the same moment as `start_date_time` |
| `min_above_max` | `min_price.excl_vat` or `incl_vat` | It is above the same field of `max_price` |
| `negative_tax` | `min_price.incl_vat` or `max_price.incl_vat` | It is below the limit's `excl_vat` |
| `negative_tax` | `elements[i].price_components[k].vat` | It is below 0 |
| `step_size_not_positive` | `elements[i].price_components[k].step_size` | It is 0 or less, on ENERGY, TIME or PARKING_TIME |
| `vat_not_applicable` | `elements[i].price_components[k].vat` | 2.3.0 only: it is not 0, while `tax_included` is N/A |
| `ambiguous` | `elements[i].restrictions.day_of_week` | It is an empty list |
| `ambiguous` | `elements[i].restrictions.end_time` | It is the same as `start_time`, other than `00:00` |
| `out_of_range` | `elements[i].price_components[k].price` or `.vat`, a field of `min_price` or `max_price`, or `elements[i].restrictions.min_kwh`, `max_kwh`, `min_current`, `max_current`, `min_power` or `max_power` | It has more than 1000 decimal places, or ends in more than 1000 zeros, so it cannot be read exactly |

> **Note:** In 2.3.0, the limits' fields are `before_taxes` and `after_taxes`, in place of `excl_vat` and `incl_vat`.

An example, for a tariff whose evening price comes after a price without restrictions, and whose parking has a `step_size` of 0:

```json
[
  {
    "path": "elements[1].price_components[0]",
    "rule": "never_used",
    "message": "is never used: elements[0] prices ENERGY with no restrictions, and comes first"
  },
  {
    "path": "elements[2].price_components[0].step_size",
    "rule": "step_size_not_positive",
    "message": "is not above 0: OCPI bills PARKING_TIME in blocks of step_size, so it must be 1 or more"
  }
]
```

## Never used

A dimension is priced by the first element that has a component of it and whose restrictions all hold. So an element hides the components of a later element when both price the same dimension, for the same kind of cost, and the earlier one holds whenever the later one does:

- **The same kind of cost:** elements without a `reservation` or `booking` restriction compare with each other. A `RESERVATION` element compares only with `RESERVATION` elements, a `RESERVATION_EXPIRES` element only with `RESERVATION_EXPIRES` elements, and a booking element only with booking elements of the same `booking`.
- **No restrictions:** the element has no `restrictions`, or none that limit it. A `start_time` and `end_time` of `00:00`, or of the same time, are the whole day, and an empty `day_of_week` is every day.
- **The same restrictions:** the same restrictions with the same values. The order of the days in `day_of_week` does not matter.

An element whose restrictions only overlap with an earlier one's is not reported, as it can still be used.

## Restrictions that OCPI does not define

`ambiguous` is for a restriction that systems read in different ways:

| Restriction | How `calculateCost` reads it | How it can also be read |
|---|---|---|
| An empty `day_of_week` | Every day, as OCPI reads an empty list as a missing field | No day, as EVRF's guidelines for tariffs read it |
| `start_time` equal to `end_time`, such as `08:00` and `08:00` | The whole day | No time |

`00:00` as both is not reported: OCPI says that `00:00` as `end_time` is the end of the day, so it is the whole day.

## What is not reported

What OCPI allows is not an issue, even when it is unusual:

| What | Why it is not reported |
|---|---|
| A dimension that no element prices outside its restrictions | OCPI allows it: the dimension is free then. OCPI's complex example does this |
| A negative `price` | OCPI allows it, such as for a discount |
| 2.3.0, `tax_included` YES without `vat` | OCPI's North American example does this. `calculateCost` gives an issue when it prices it |
| Some components with a `vat` and some without | OCPI allows it |
| A FLAT with any `step_size` | A FLAT is not rounded. OCPI's free tariff gives it 0 |
| 2.3.0, a `preauthorize_amount` below `min_price` | OCPI allows it |
| A tariff that has ended, or has not started | It depends on when you ask |
| An empty `restrictions`, or a day twice in `day_of_week` | It changes nothing |
