# Check a tariff

A tariff can pass validation and still never charge what it seems to: an element that is never active, a price that an earlier element always hides, a negative tax. [`checkTariff`](../reference/tariff-checks.md#checktariff) finds these problems. It needs no session and no partner: you pass the tariff, and read the issues:

```ts
const issues = ocpi.checkTariff(tariff);
for (const issue of issues) console.log(issue.path, issue.rule, issue.message);
```

An empty list means that the tariff has no problem that ocpikit can find. `checkTariff` is the same in OCPI 2.2.1 and 2.3.0, except for the rule `vat_not_applicable`, which only 2.3.0 has.

## What ocpikit checks

`checkTariff` first validates the tariff, as [`ocpi.validate`](../reference/types.md#validate) does, and returns those issues when there are any. When the tariff is valid, it looks for what the schema cannot see:

- a price component that is never used, because an earlier element always prices its dimension first;
- an element that is never active, because its restrictions can never all hold;
- a tariff that is never valid;
- a `min_price` above the `max_price`, a negative tax, and a `step_size` of 0;
- restrictions that OCPI does not define, and that systems can read in different ways;
- a number with more than 1000 decimal places, which cannot be read exactly.

It reads the tariff as [`calculateCost`](costs.md) does, so a component that it reports as never used is never charged. Every rule is listed in [Rules](../reference/tariff-checks.md#rules).

`checkTariff` reports only what cannot be true, or a part of the tariff that does nothing. A tariff that OCPI allows, such as one with no price outside its restrictions, is not reported.

> **Note:** The server never runs `checkTariff`: a partner's tariff with these problems is still accepted.

## What you do

- As a CPO, check each tariff before you publish it, and fix every issue.
- As an eMSP, check the tariffs that partners send, and tell the partner what you find. Store them anyway: they are valid OCPI.
- Check your tariffs in your tests, so that a change cannot add a problem.

## Check your tariffs before you publish them

This tariff of a CPO in India should charge 24 INR for each kWh between 18:00 and 22:00, and 18 INR at other times:

```json
{
  "country_code": "IN",
  "party_id": "ACM",
  "id": "AC-22",
  "currency": "INR",
  "elements": [
    { "price_components": [{ "type": "ENERGY", "price": 18, "vat": 18, "step_size": 1 }] },
    { "price_components": [{ "type": "ENERGY", "price": 24, "vat": 18, "step_size": 1 }], "restrictions": { "start_time": "18:00", "end_time": "22:00" } },
    { "price_components": [{ "type": "PARKING_TIME", "price": 60, "vat": 18, "step_size": 0 }] }
  ],
  "last_updated": "2026-12-01T00:00:00Z"
}
```

```ts
for (const issue of ocpi.checkTariff(tariff)) console.log(issue.path, issue.rule, issue.message);
```

```text
elements[1].price_components[0] never_used is never used: elements[0] prices ENERGY with no restrictions, and comes first
elements[2].price_components[0].step_size step_size_not_positive is not above 0: OCPI bills PARKING_TIME in blocks of step_size, so it must be 1 or more
```

Each dimension is priced by the first element whose restrictions hold, so the element without restrictions always comes first, and the evening price is never charged. Put the evening element first, and give the parking a `step_size`, such as 300 seconds to bill it per 5 minutes:

```json
{
  "elements": [
    { "price_components": [{ "type": "ENERGY", "price": 24, "vat": 18, "step_size": 1 }], "restrictions": { "start_time": "18:00", "end_time": "22:00" } },
    { "price_components": [{ "type": "ENERGY", "price": 18, "vat": 18, "step_size": 1 }] },
    { "price_components": [{ "type": "PARKING_TIME", "price": 60, "vat": 18, "step_size": 300 }] }
  ]
}
```

`checkTariff` then returns an empty list.

## Check a partner's tariffs

Where you store the tariffs that a CPO sends, log what `checkTariff` finds, and store the tariff:

```ts
const issues = ocpi.checkTariff(tariff);
if (issues.length > 0) log.warn("tariff has problems", { id: tariff.id, issues });
await db.tariffs.save({ id: tariff.id, object: JSON.stringify(tariff) });
```

For a tariff that is not valid, the issues are those of `validate`.

## Check your tariffs in your tests

Run `checkTariff` on every tariff that you publish, and fail when it finds anything:

```ts
for (const own of await db.tariffs.all()) {
  const issues = ocpi.checkTariff(own);
  if (issues.length > 0) throw new Error(`tariff ${own.id}: ${JSON.stringify(issues)}`);
}
```

## Fix each problem

| Rule | How to fix it |
|---|---|
| `never_used` | Put the element with restrictions before the one without, or remove the component that is never used |
| `never_active` | Correct the restriction that the path names, or remove the element |
| `never_valid` | Give the tariff an `end_date_time` after its `start_date_time` |
| `min_above_max` | Lower `min_price`, or raise `max_price` |
| `negative_tax` | Correct the `vat`, or the amount after taxes of the limit |
| `step_size_not_positive` | Give the component a `step_size` of 1 or more: 1 bills every Wh or every second |
| `vat_not_applicable` | 2.3.0 only: remove the `vat`, or set `tax_included` to YES or NO |
| `ambiguous` | Write the restriction so that it has one meaning, as the issue's message says |
| `out_of_range` | Write the number with fewer decimal places: a price needs no more than a few |

## Reference

- [Tariff checks](../reference/tariff-checks.md): every rule, and what is not reported
- [Calculate CDR costs](costs.md): how a tariff is read when a session is priced
- [Validation rules](../reference/validation.md): what `validate` checks in every object
