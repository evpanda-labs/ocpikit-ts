# Check charging periods

Charging periods can pass validation and still describe a session that cannot have happened: periods out of order, 45 minutes of charging in a 15 minute period, a negative parking time. [`checkChargingPeriods`](../reference/charging-period-checks.md#checkchargingperiods) finds these problems. It needs no tariff and no partner: you pass the periods, and read the issues:

```ts
const issues = ocpi.checkChargingPeriods(cdr.charging_periods, { end: cdr.end_date_time });
for (const issue of issues) console.log(issue.path, issue.rule, issue.message);
```

An empty list means that the periods have no problem that ocpikit can find. `checkChargingPeriods` is the same in OCPI 2.2.1 and 2.3.0.

## What ocpikit checks

`checkChargingPeriods` first validates each period, as [`ocpi.validate`](../reference/types.md#validate) does, and returns those issues when there are any. When every period is valid, it looks at what the periods say together:

- a period that starts before the one before it, or at the same time, so that one lasts no time;
- a dimension type reported twice in one period;
- a TIME, PARKING_TIME or reservation time below 0;
- a MIN_CURRENT or MIN_POWER above its maximum;
- more reservation, charging and parking time than the period lasts;
- a number with more than 1000 decimal places, which cannot be read exactly.

Each period ends when the next one starts. Pass `end`, such as the CDR's `end_date_time`, so that the last period has a length too, and `end` is checked against its start. Every rule is listed in [Rules](../reference/charging-period-checks.md#rules).

> **Note:** [`calculateCost`](costs.md) runs the same checks on its periods. It throws for the problems that make a price impossible, and prices the rest with an issue in its result. `checkChargingPeriods` tells you before you price, and without a tariff.

## What you do

- As a CPO, check the periods of each session before you send its CDR, and fix what your system writes.
- As an eMSP, check the periods of the CDRs that partners send, and tell the partner what you find.
- Check the periods that your system writes in your tests, so that a change cannot add a problem.

## Check your periods before you send a CDR

This session of a CPO in India charges from 10:00 to 10:45, and parks until 11:00:

```ts
const periods: ocpi.ChargingPeriod[] = [
  { start_date_time: DateTime.of("2026-12-01T04:30:00Z"), dimensions: [{ type: "ENERGY", volume: Decimal.of("6.2") }, { type: "TIME", volume: Decimal.of("0.5") }] },
  { start_date_time: DateTime.of("2026-12-01T05:00:00Z"), dimensions: [{ type: "ENERGY", volume: Decimal.of("9.1") }, { type: "TIME", volume: Decimal.of("0.75") }] },
  { start_date_time: DateTime.of("2026-12-01T05:15:00Z"), dimensions: [{ type: "PARKING_TIME", volume: Decimal.of("0.25") }] },
];
for (const issue of ocpi.checkChargingPeriods(periods, { end: DateTime.of("2026-12-01T05:30:00Z") })) {
  console.log(issue.path, issue.rule, issue.message);
}
```

```text
[1].dimensions longer_than_period add up to 0.75 hours of reservation, charging and parking time, more than the 0.25 hours the period lasts
```

The second period lasts 15 minutes, but its TIME and ENERGY are counted from the start of the session. OCPI counts each dimension within its own period. Write the second period's own volumes:

```ts
const second: ocpi.ChargingPeriod = {
  start_date_time: DateTime.of("2026-12-01T05:00:00Z"),
  dimensions: [{ type: "ENERGY", volume: Decimal.of("2.9") }, { type: "TIME", volume: Decimal.of("0.25") }],
};
```

With this second period, `checkChargingPeriods` returns an empty list.

## Check a partner's CDRs

Where you store the CDRs that a CPO sends, log what `checkChargingPeriods` finds, and store the CDR:

```ts
const issues = ocpi.checkChargingPeriods(cdr.charging_periods, { end: cdr.end_date_time });
if (issues.length > 0) log.warn("CDR periods have problems", { id: cdr.id, issues });
await db.cdrs.save({ id: cdr.id, object: JSON.stringify(cdr) });
```

The CDR is valid OCPI, so the server accepts it. When you price it again with `calculateCost`, as [Check a CDR as an eMSP](costs.md#check-a-cdr-as-an-emsp) shows, some of these problems throw.

## Check your periods in your tests

Run `checkChargingPeriods` on the periods of the sessions that your tests charge, and fail when it finds anything:

```ts
for (const session of await db.sessions.all()) {
  const issues = ocpi.checkChargingPeriods(session.charging_periods ?? [], { end: session.end_date_time });
  if (issues.length > 0) throw new Error(`session ${session.id}: ${JSON.stringify(issues)}`);
}
```

## Fix each problem

| Rule | How to fix it |
|---|---|
| `out_of_order` | Send the periods in the order in which they start |
| `zero_length` | Remove the period that lasts no time, or give it the start at which it really began |
| `end_before_start` | Give `end` the time at which the session ended, after the last period starts |
| `repeated_type` | Report each type once in a period, with the volumes added up |
| `negative` | Correct the duration: a time cannot be below 0 |
| `min_above_max` | Correct the minimum or the maximum that the period reports |
| `longer_than_period` | Report each period's own time, not the time since the session started |
| `out_of_range` | Write the number with fewer decimal places |

## Reference

- [Charging period checks](../reference/charging-period-checks.md): every rule, what `calculateCost` does with each, and what is not reported
- [Calculate CDR costs](costs.md): how the periods are read when a session is priced
- [Validation rules](../reference/validation.md): what `validate` checks in every object
