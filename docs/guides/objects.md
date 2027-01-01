# Create and validate objects

OCPI objects are the data that you exchange with your partners, such as locations, sessions and CDRs. You write them as plain TypeScript objects of OCPI's own types, and ocpikit validates every object that you send or receive against the OCPI schemas and rules, and keeps its numbers exact.

## Where you use objects

| Where | What you do |
|---|---|
| In a [handler](handlers.md) | Return your own objects, and receive those of a partner |
| In a [call](send-requests.md) | Send your own objects, and read those of a partner |
| In your database | Store objects, and load them again |

## Create an object

The types have the names that OCPI gives them, in the version that you import as `ocpi`: `@evpanda/ocpikit/v221` for OCPI 2.2.1, and `@evpanda/ocpikit/v230` for OCPI 2.3.0:

```ts
const location: ocpi.Location = {
  country_code: "IN",
  party_id: CiString.of("ACM"),
  id: CiString.of("BLR-01"),
  publish: true,
  address: "100 Feet Road",
  city: "Bengaluru",
  country: "IND",
  coordinates: { latitude: "12.971900", longitude: "77.641200" },
  time_zone: "Asia/Kolkata",
  last_updated: DateTime.now(),
};
```

TypeScript checks the field names, the required fields, the enum values, and the country and currency codes. Everything else, such as the length of a text, is checked when your application runs. See [Validate objects](#validate-objects).

### Data types

Most fields take a plain value. Four OCPI types have a helper:

| OCPI type | Create a value | Use a value |
|---|---|---|
| `number` | [`Decimal.of("18.50")`](../reference/types.md#decimal) | `price.toString()` is exact, and `price.toNumber()` is for display |
| `CiString` | [`CiString.of("BLR-01")`](../reference/types.md#cistring) | `CiString.equals(a, b)` ignores case, as OCPI requires for ids |
| `DateTime` | [`DateTime.now()`](../reference/types.md#datetime), `DateTime.from(date)` | `DateTime.toDate(value)` returns a JavaScript `Date` |
| `URL` | [`UrlString.of("https://example.com")`](../reference/types.md#urlstring) | As a string |

OCPI numbers represent energy and money, so ocpikit keeps them exact: `18.000` stays `18.000`. For calculations, pass `toString()` to a decimal library.

OCPI compares ids without regard to case. `CiString.equals` does this in your own code, and ocpikit reads the `country_code` and `party_id` of a URL in either case.

[Types](../reference/types.md) lists every type.

## What ocpikit does

- Validates every object that you send or receive: first each field, and then the rules that involve several fields. You receive what is wrong as a list of issues.
- Stops a partner's invalid object before it reaches your handler, and tells the partner which fields are wrong. Stops your own invalid object before it reaches your partner.
- Keeps all numbers exact, from the request to your code and back.
- Keeps fields that OCPI does not define, so that no data is lost.

## What you do

| Your task | Details |
|---|---|
| Create the objects from your own data | Your database usually has another structure than OCPI |
| Set `last_updated` whenever an object changes | Partners use it to find what has changed since they last read a list |
| Validate your objects before you go live | One invalid object stops the complete page of a list. See [Check all your objects](#check-all-your-objects) |
| Check references to your own data | For example, whether you know a token. Use a [hook](middleware.md#hooks) |

## Validate objects

### Invalid objects

ocpikit validates objects in four places. Three of them have a setting, which you can set to `false` to let invalid objects through:

| Invalid object | Result by default | Setting |
|---|---|---|
| In a request you receive | The partner receives OCPI status 2001, and your handler is not called | [`blockInvalidRequests`](../reference/configuration.md#blockinvalidrequests-server) on the server |
| Returned by your handler | The partner receives OCPI status 3000 | [`blockInvalidResponses`](../reference/configuration.md#blockinvalidresponses) on the server |
| In a request you send | The call throws, and nothing is sent | [`blockInvalidRequests`](../reference/configuration.md#blockinvalidrequests-client) on the client |
| In a response you receive | The call returns the object as the partner sent it, with the outcome `invalid` and its issues | None |

See [Read an invalid result](send-requests.md#read-an-invalid-result).

To record every invalid object in one place, listen to the [`object.flagged`](../reference/events.md#objectflagged) event.

### Validate an object yourself

[`ocpi.validate`](../reference/types.md#validate) returns a list of issues, for an object that you have, such as one from your database. The list is empty if the object is valid:

```ts
const stored: ocpi.Location = await db.locations.get("LOC1");

const issues = ocpi.validate("Location", stored);
if (issues.length > 0) log.warn("the location is invalid", { issues });
```

Each [`Issue`](../reference/validation.md#issue) states where the problem is, which rule it breaks, what is wrong and, for most fields, the value that was there:

```json
{
  "path": "evses[0].connectors[1].id",
  "rule": "max_length",
  "message": "must have at most 36 characters",
  "value": "CONNECTOR-0001-WITH-A-VERY-LONG-ID-XYZ"
}
```

[Validation rules](../reference/validation.md) lists every rule.

### Add your own rules

You can add rules to an object, or turn off a built-in rule, with [`validators`](../reference/configuration.md#validators). Define them in the [settings that the server and the client have in common](configure.md#define-the-common-settings-once), so that they apply to every object that you send or receive:

```ts
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities,
  registry,
  validators: {
    CDR: {
      // Adds a rule.
      too_much_energy: (cdr) =>
        cdr.total_energy.toNumber() > 500
          ? Issue.of("total_energy", "must be at most 500 kWh")
          : undefined,
    },
    Tariff: {
      // Turns off a built-in rule.
      end_before_start: false,
    },
  },
};
```

A rule receives the complete object. It returns an issue, a list of issues, or `undefined` if the object is valid. It runs only if the fields of the object, and of the objects inside it, have no issues, and it cannot be `async`.

> **Note:** `ocpi.validate` uses only the built-in rules, and not your own.

## Update objects

OCPI updates an object in place with `PATCH`, and an EVSE or a connector lives inside its location. These functions apply a change for you, and return a new object:

| Function | Result |
|---|---|
| [`ocpi.patch("EVSE", evse, fields)`](../reference/types.md#patch) | The object with the changed fields. It also works for a location, a connector, a session and a token, and in OCPI 2.3.0 for a booking, a booking location, a calendar and a terminal |
| [`ocpi.withEvse(location, evse)`](../reference/types.md#withevse) | The location, with the EVSE added or replaced |
| [`ocpi.withConnector(evse, connector)`](../reference/types.md#withconnector) | The EVSE, with the connector added or replaced |
| [`ocpi.withCalendar(location, calendar)`](../reference/types.md#withcalendar) | OCPI 2.3.0 only: the booking location, with the calendar added or replaced |

This example changes the status of an EVSE inside its location:

```ts
const charging = ocpi.patch("EVSE", evse, {
  status: "CHARGING",
  last_updated: DateTime.now(),
});
const updated = ocpi.withEvse(location, charging);
```

`withEvse` and `withConnector` also update `last_updated` of the parent object, as OCPI requires.

## Store objects

Store an object as JSON. `JSON.stringify` writes its exact numbers. To load it, use [`ocpi.decode`](../reference/types.md#decode), because `JSON.parse` rounds numbers:

```ts
// Save
await db.tariffs.save({ id: tariff.id, object: JSON.stringify(tariff) });

// Load
const { value } = ocpi.decode("Tariff", row.object);
```

In an SQL database, store the JSON text in one column, and add columns for the fields that you search by. In MongoDB, convert each `Decimal` to `Decimal128`, as the [example eMSP](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/db.ts) does.

## Examples

### Create a tariff

This function converts a row of your own database to a tariff with one price for each kWh:

```ts
type PriceRow = { id: string; pricePerKwh: string; changedAt: Date };

function toTariff(price: PriceRow): ocpi.Tariff {
  return {
    country_code: "IN",
    party_id: CiString.of("ACM"),
    id: CiString.of(price.id),
    currency: "INR",
    elements: [
      {
        price_components: [
          { type: "ENERGY", price: Decimal.of(price.pricePerKwh), step_size: 1 },
        ],
      },
    ],
    last_updated: DateTime.from(price.changedAt),
  };
}
```

### Check all your objects

Run this before you connect your first partner, for each kind of object that you share:

```ts
for (const location of await db.locations.all()) {
  const issues = ocpi.validate("Location", location);
  if (issues.length > 0) log.warn("invalid location", { id: location.id, issues });
}
```

## Reference

- [Types](../reference/types.md): every type and function
- [Validation rules](../reference/validation.md): every built-in rule, and how your own rules run
