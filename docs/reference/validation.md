# Validation rules

This page describes the format of an issue, every built-in validation rule, and how your own validators run. ocpikit runs these rules on every object that a partner sends you and on every object that you send, and reports what is wrong as a list of issues, each with its field and the rule that it breaks. For an introduction, see [Validate objects](../guides/objects.md#validate-objects).

## Issue

```ts
import type { Rule } from "@evpanda/ocpikit";

interface Issue {
  path: string;
  rule: Rule;
  message: string;
  value?: string | number | boolean | undefined;
  item?: number | undefined;
}
```

Every problem in an object is an `Issue`, found by a built-in rule or by your own validator. There are no warnings: an object with an issue is invalid.

| Field | Type | Description |
|---|---|---|
| `path` | `string` | The location: `evses[0].connectors[1].id`, or `""` for the object itself |
| `rule` | `Rule` | The name of the rule, from the tables below or your own |
| `message` | `string` | The problem, as text that follows the path: `must have at most 36 characters` |
| `value` | `string`, `number` or `boolean` | What the field contains, such as `"FREE"` for a status that OCPI does not list. See [The value](#the-value) |
| `item` | `number` | Only on a page of a list: the index in `data` of the object that the issue is in. `path` is then a field of that object |

> **Note:** The message is intended for people, and its wording can change. Use `rule` in your code.

A message from ocpikit never contains the value of the field.

The issues of an object are sorted by `path`, and then by `rule`.

### The value

An issue of a field rule has the value of the field in `value`, if it is text, a number, or `true` or `false`. Text longer than 100 characters is cut, and ends in `…`. The input issues `negative`, `other_currency` and `unknown_tariff` of [`ocpi.calculateCost`](pricing.md#errors) hold the value of their field too.

An issue has no `value`:

- for the rule `required`, and for the rules of ocpikit's logic and of your own validators
- when the field holds an object or a list, or holds text where OCPI expects an object
- for a field that can contain a token or identifies the token of a driver: the `token` of Credentials, the `uid`, `contract_id` and `visual_number` of a Token, the `uid` and `contract_id` of a CdrToken and a BookingToken, the `uid` and `visual_number` of a PublishTokenType, and the `contract_id` of an EnergyContract

In a call's result, a token of the partner's platform is replaced by `[token]` in a value, as in the rest of the result. The log lines of ocpikit and the refusals of the server contain the path and the message of an issue, never its value.

> **Warning:** A value is data that the partner sent. Log it where you would log the partner's objects.

### Rules of a response

A call's result has these rules for a response that cannot be used. The outcome is then `unreadable`, and the path is `""`, except for `owner`:

| Rule | When |
|---|---|
| `too_large` | The response is larger than [`maxBodyBytes`](configuration.md#maxbodybytes), holds more than one million values, or nests more than 100 levels deep |
| `not_json` | The body is not JSON, such as an HTML page |
| `no_envelope` | The body is JSON, but not an OCPI response: it has no `status_code` |
| `no_data` | The response to a call for one object contains no object |
| `not_a_list` | The `data` of the response to a list call is not a list |
| `too_many_issues` | The objects of one page of a list have more than 10,000 issues together. ocpikit stops reading the page there |
| `bad_link` | The next page in the `Link` header is not a URL |
| `too_many_pages` | The list has more than 100,000 pages: page 100,000 links one more |
| `link_loop` | The next page in the `Link` header is a page that was already read |
| `empty_pages` | 100 pages in a row are empty, and each links one more |
| `owner` | The object belongs to [another company](client.md#ownership-of-objects-in-a-response). Its path is `party_id`. In a list, the object is in `page.rejected`, and the outcome does not change |

### Issue.of

```ts
const issue: Issue = Issue.of("total_cost", "must not be negative");
```

Creates an issue for [your own validators](#your-own-validators), from a path and a message. Its `rule` is `""`, and ocpikit sets it to the name of the validator.

### Rule

The type of the `rule` of an issue: the name of every rule on this page, which your editor suggests, or any other string for your own rules.

## What is validated

| Object | When | If it is invalid |
|---|---|---|
| The body of a request from a partner | Before your `beforeHandle` hooks and your handler | Refused, if the server's [`blockInvalidRequests`](configuration.md#blockinvalidrequests-server) is `true` |
| The result of your handler | After your `afterHandle` hooks, before it is sent | Not sent, if the server's [`blockInvalidResponses`](configuration.md#blockinvalidresponses) is `true` |
| The body of a call that you make | Before your `beforeCall` hooks, and before the request is sent | Not sent, if the client's [`blockInvalidRequests`](configuration.md#blockinvalidrequests-client) is `true`. The call throws |
| The partner's response to a call, and each object of a list | Before the call returns it | [Returned unchanged](client.md#invalid-objects-in-a-response) |

The three settings are `true` by default. In every case, an [`object.flagged`](events.md#objectflagged) event contains the issues. See [Invalid objects](../guides/objects.md#invalid-objects).

## How an object is validated

ocpikit validates the fields of an object one by one, against OCPI's definitions, and then its logic: the rules that involve several fields. Your own validators can add rules and replace built-in rules.

- **Fields first.** Every object inside another object, and every item of a list, is validated separately.
- **Logic second.** The logic of an object is checked only if its own fields, and those of the objects inside it, are valid, so that one mistake is not reported twice. An issue in one tariff of a CDR does not stop the logic check of the next tariff.
- **Unknown fields.** A field that OCPI does not define is not an issue, because OCPI 2.3.0 does not allow a request to be refused for one. It is kept, and your handler receives it.
- **`#NA`.** OCPI allows `#NA` for text that a platform cannot know. It is accepted in free text fields, such as the `evse_uid` of a CDR, and is an issue where a code or a fixed format is required, such as a country code or a currency.

### The limit of 100 issues

An object has at most 100 issues. Validation stops at this limit, including your own validators, so that a very large invalid body does not use your server's time and memory.

A list of 100 issues can be incomplete. A shorter list is complete. Each object on a page has its own limit.

## Field rules

The rules for single fields, from OCPI's definitions.

| Rule | Meaning |
|---|---|
| `required` | A required field is missing |
| `type` | The wrong JSON type. `null` in an optional field counts as a missing field, and is not an issue. In a `PATCH`, `null` clears the field, so it is an issue in a field that the object requires |
| `min_items` | A list has too few items |
| `min_length` | Text is too short |
| `max_length` | Text is too long |
| `pattern` | Text has the wrong shape |
| `charset` | Text has characters that OCPI does not allow: a `string` must be printable text, a `CiString` printable ASCII |
| `format` | Text is not a real date, time or URL |
| `enum` | The value is not in the enum |
| `minimum` | A number is below its minimum, compared exactly |
| `maximum` | A number is above its maximum, compared exactly |
| `multiple_of` | The `limit` or `min_charging_rate` of a charging profile has more than one decimal place, such as 8.25 |
| `unknown_code` | A country, currency, language or time zone is not in its ISO or IANA list |

- **Every enum is closed,** also those that OCPI 2.3.0 leaves open to new values. See [Closed enums](#closed-enums).
- **Codes ignore case,** except time zones: a country, a currency and a language can be in upper or lower case.

### Closed enums

OCPI 2.3.0 calls 13 enums open (`OpenEnum`): a platform may send values that they do not list. They are `Capability`, `CommandType`, `ConnectorCapability`, `ConnectorType`, `EnvironmentalImpactCategory`, `Facility`, `ImageCategory`, `ModuleID`, `ParkingRestriction`, `ParkingType`, `TokenType`, `VehicleType` and `VersionNumber`. ocpikit keeps them closed, and accepts only the values that OCPI lists.

This is a deliberate difference from the specification, for the sanity of the data on both sides. A value that is not listed is often a misspelling, and a value that only one platform knows gives the other platform data that it cannot use. With closed enums, both platforms exchange only values that they both know, and a mistake is found when the object is sent, not later in your data.

- A server refuses an object with a value that is not listed, with OCPI 2001 and the rule `enum`. On a client, the outcome of the call is `invalid`.
- Registration is not affected. ocpikit reads a partner's versions and version details without this check, so a partner that also offers another version, or a module of its own, can still register.
- To accept other values in one object, turn off its `enum` rule: `validators: { Connector: { enum: false } }`. This turns off every enum check of that object and of the objects inside it, closed enums included.

## Logic rules

The rules that involve several fields. They are the same in both versions, unless the table states otherwise. Each rule is stated in the specification, or describes something that cannot be true.

| Object | Rule | Meaning |
|---|---|---|
| `Location` | `limited_but_published` | `publish_allowed_to` limits who sees a location, but `publish` shows it to everyone |
| `Location` | `repeated_evse` | Two EVSEs have one `uid` |
| `Location` (2.3.0) | `repeated_parking` | Two of the `parking_places` have one `id` |
| `Location` (2.3.0) | `unknown_parking` | An EVSE refers to a parking place that the location does not have |
| `EVSE` | `repeated_connector` | Two connectors have one `id` |
| `PublishTokenType` | `names_no_token` | None of `uid`, `visual_number` and `group_id` is set |
| `PublishTokenType` | `type_missing` | A `uid` without its `type` |
| `PublishTokenType` | `issuer_missing` | A `visual_number` without its `issuer` |
| `Hours` | `hours_missing` | Not open `twentyfourseven`, and no `regular_hours` |
| `Hours` | `hours_not_needed` | Open `twentyfourseven`, and also `regular_hours` |
| `RegularHours` | `end_before_start` | `period_end` is not later than `period_begin` |
| `ExceptionalPeriod`, `StatusSchedule` | `end_before_start` | `period_end` is before `period_begin` |
| `Session`, `CDR`, `Tariff`, `Period` (2.3.0), `Timeslot` (2.3.0) | `end_before_start` | `end_date_time` is before `start_date_time` |
| `TariffRestrictions` | `end_before_start` | `end_date` is before `start_date` |
| `Calendar` (2.3.0) | `end_before_start` | `end_before` is before `begin_from` |
| `TariffElement` | `dimension_not_allowed` | The cost of a reservation or a booking has a price other than `FLAT` or `TIME` |
| `CDR` | `credit_reference_missing` | A credit CDR does not name the CDR that it credits |
| `CDR` | `credits_itself` | A credit CDR has the `id` of the CDR that it credits |
| `CDR` | `id_too_long` | More than 36 characters. Only the `id` of a credit CDR can have up to 39 |
| `CDR` | `session_only` | A dimension that OCPI defines only for sessions: `CURRENT`, `ENERGY_EXPORT`, `ENERGY_IMPORT`, `POWER`, `STATE_OF_CHARGE` |
| `CdrDimension` | `not_a_percentage` | A `STATE_OF_CHARGE` below 0 or above 100 |
| `StartSession` | `evse_missing` | A `connector_id` without its `evse_uid` |
| `Credentials` | `repeated_role` | One party is listed twice in one role |

> **Note:** A CDR can end on `1970-01-01T00:00:00Z`, which OCPI uses for an unknown end time. This is not an `end_before_start` issue. OCPI's text writes it as `1970-1-1T00:00:00Z`, which is not a valid `DateTime` by OCPI's own rules, and is refused.

## Your own validators

The [`validators`](configuration.md#validators) setting of the server and the client contains rules by object, and then by name. Its type is `ocpi.Validators`, for validators in a separate file. See [Add your own rules](../guides/objects.md#add-your-own-rules).

```ts
const validators: ocpi.Validators = {
  CDR: {
    cost_without_energy: (cdr) => (cdr.total_energy.toNumber() === 0 && cdr.total_cost.excl_vat.toNumber() > 0 ? Issue.of("total_cost", "must be 0 when no energy was delivered") : undefined),
    id_too_long: false,
  },
  Tariff: { unknown_code: false },
};
```

The value under a name determines what it does:

| Value | Under a new name | Under the name of a built-in rule |
|---|---|---|
| A function | Adds a rule | Replaces the built-in rule for this object |
| `false` | Refused, because there is nothing to turn off | Turns the rule off |

### Check

```ts
type Check<T> = (object: T) => Issue | Issue[] | undefined;
```

A validator function: it receives a complete object, and returns its issues.

- **Argument:** the complete object, with its type and with `Decimal` numbers. It is a copy, so changing it has no effect.
- **When it runs:** after the object's fields are valid, so every field that the type requires exists, unless you turned off `required`, `type` or `format`.
- **Return value:** an `Issue`, a list of issues, or `undefined` if the object is valid. Create an issue with [`Issue.of(path, message)`](#issueof). The path starts at the object of the function: `"total_cost"`, `"elements[0].tariff_id"`, or `""` for the object itself.
- **It returns issues and does not throw,** so that every problem of an object is found, not only the first.
- **It is synchronous.** A rule that needs to wait for something belongs in a `beforeHandle` [hook](../guides/middleware.md#hooks).

When an object is refused, the response to the partner contains its first ten issues. Your message is among them unless ten other issues come first.

### ChecksOf

```ts
type Check<T> = (object: T) => Issue | Issue[] | undefined;

interface ChecksOf<T> {
  [rule: string]: Check<T> | false;
}
```

The validators of one object, each under the name of its rule. `ocpi.Validators` has one `ChecksOf` for each object: `ChecksOf<ocpi.CDR>` under `CDR`.

### Where a validator runs

Wherever the object occurs.

- A validator of `EVSE` runs for an EVSE that is sent alone, and for each EVSE in a `Location`. A validator of `Price` runs for every price in a CDR, a session and a tariff.
- An object with another name is another object. A CDR contains a `CdrLocation`, so a validator of `Location` does not run for it.
- Turning off or replacing the rule of a field also applies to the objects inside.
- **`PATCH`:** its fields follow the rules of their object, such as `Location` for a `PATCH` of a location. Functions need the complete object, so they do not run for the `PATCH` itself, only for complete objects inside it.

### Objects that take no validators

| Objects | Reason |
|---|---|
| `Credentials`, `CredentialsRole`, `ClientInfo`, `Version`, `VersionDetails`, `Endpoint` | They identify a platform, so they always use the built-in rules, including everything inside them |
| The fields of a `PATCH`, such as `LocationPatch` | Set the validators for the object itself, `Location` |
| Simple types, such as `Currency` | Check them in the object that contains them |

A validator for one of these, for an object that the version does not have, or `false` for a rule that does not exist, is refused when the server or the client is created. See [Configuration errors](configuration.md#configuration-errors).

[`ocpi.validate` and `ocpi.decode`](types.md#validate) do not read the configuration, so they use only the built-in rules.

### When a validator fails

If a validator throws, or returns something other than an issue, a list of issues or `undefined`, ocpikit throws an `OcpikitError` with the code `validator_failed`. An `async` function returns a promise, so it always fails. The message names the validator: `config.validators.CDR.cost_without_energy failed: ...`.

| Where the object was | Result |
|---|---|
| In a request, or in the result of your handler or a hook | The partner receives OCPI status 3000, and a `handler.failed` event is emitted |
| In a call that you make, in its response, or in a page of a list | The call throws the error |
