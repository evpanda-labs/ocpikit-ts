# Types

This page lists the TypeScript types of OCPI, the functions that read and update OCPI objects, and everything that you can import from ocpikit. Every object of both OCPI versions is an interface with OCPI's field names, so your editor knows each field, and every OCPI `number` is a [`Decimal`](#decimal), so a price keeps its decimals. For an introduction, see [Create and validate objects](../guides/objects.md).

## Import paths

| Path | Exports |
|---|---|
| `@evpanda/ocpikit` | The client, the server, the error classes, the value types, and both versions as `v221` and `v230` |
| `@evpanda/ocpikit/v221` | OCPI 2.2.1: its objects, enums, handler interfaces and functions |
| `@evpanda/ocpikit/v230` | OCPI 2.3.0: the same, for that version |
| `@evpanda/ocpikit/node` | [`toNodeHandler`](server.md#tonodehandler), for the HTTP server of Node.js |

```ts
import { createOcpiClient, createOcpiServer, Decimal, OcpiError } from "@evpanda/ocpikit";
import type { OcpiRequest, Platform } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import * as ocpi from "@evpanda/ocpikit/v221";
```

These pages import OCPI 2.2.1 as `ocpi`, so that the code names the version once. For OCPI 2.3.0, import `@evpanda/ocpikit/v230` as `ocpi`. `v221` from `@evpanda/ocpikit` and the contents of `@evpanda/ocpikit/v221` are the same module.

The package uses ES modules, and requires Node.js 22 or later. To load it from CommonJS, see [Use ocpikit from CommonJS](../installation.md#use-ocpikit-from-commonjs).

### Values of the main path

The exports of `@evpanda/ocpikit` that exist at runtime. All other exports are types. See [Types you can import](#types-you-can-import).

| Name | Description | Described in |
|---|---|---|
| `createOcpiClient` | Creates a client | [Configuration options](configuration.md#createocpiclient) |
| `createOcpiServer` | Creates a server | [Configuration options](configuration.md#createocpiserver) |
| `memoryPlatformRegistry` | A platform registry in memory | [Platform registry interface](platform-registry.md#memoryplatformregistry) |
| `notImplemented` | Marks an optional handler method as not supported | [Request and handler types](request.md#notimplemented) |
| `OcpikitError`, `OcpiError`, `PlatformError` | The error classes | [Errors and error codes](errors.md) |
| `Issue` | `Issue.of`, for your own validators | [Validation rules](validation.md#issueof) |
| `evseId`, `contractId` | Make an EVSE id and a contract id | [Ids](ids.md) |
| `CiString`, `UrlString`, `DateTime`, `Decimal` | OCPI's value types | [OCPI's types in TypeScript](#ocpis-types-in-typescript) |
| `v221`, `v230` | The two versions | [Version modules](#version-modules) |

## OCPI's types in TypeScript

| OCPI type | TypeScript | Notes |
|---|---|---|
| `string(n)` | `string` | Printable text, at most n characters |
| `CiString(n)` | [`CiString`](#cistring) | A string at runtime, compared without regard to case |
| `URL` | [`UrlString`](#urlstring) | A string at runtime |
| `DateTime` | [`DateTime`](#datetime) | A string at runtime, kept as received |
| `number` | [`Decimal`](#decimal) | Exact |
| `int` | `number` | |
| `boolean` | `boolean` | |
| `PartyId` | `CiString` | Three letters or digits |
| `CountryCode`, `CountryAlpha3`, `Currency`, `Language`, `TimeZone` | A union of the codes in the list | See [Code lists](#code-lists) |
| `Latitude`, `Longitude`, `TimeOfDay`, `LocalDate` | `string` | Validated for their format, valid coordinates and a real date |
| An enum | A union of its values | See [Objects and enums](#objects-and-enums) |
| An object | An interface with OCPI's field names | See [Objects and enums](#objects-and-enums) |

> **Note:** `CiString`, `UrlString` and `DateTime` are separate types in TypeScript, and plain strings at runtime. `of` marks a string as one of them, and checks nothing. [Validation](validation.md) checks their rules.

### CiString

OCPI's case-insensitive string of printable ASCII.

```ts
const id: CiString = CiString.of("EXA");
const same: boolean = CiString.equals("exa", "EXA"); // true
```

| Helper | Takes | Returns | Description |
|---|---|---|---|
| `CiString.of(value)` | A `string` | A `CiString` | Marks a string as a `CiString` |
| `CiString.equals(a, b)` | Two `string` values | A `boolean` | Compares two strings as OCPI does: without regard to case |

### UrlString

OCPI's `URL` type: at most 255 characters. It is named `UrlString` so that it does not conflict with the `URL` class of JavaScript.

```ts
const url: UrlString = UrlString.of("https://cpo.example.com/ocpi/2.2.1/cdrs/CDR-1");
```

| Helper | Takes | Returns | Description |
|---|---|---|---|
| `UrlString.of(value)` | A `string` | A `UrlString` | Marks a string as a URL |

### DateTime

OCPI's `DateTime`: RFC 3339 in UTC, at most 25 characters. The text is kept exactly as received. A value without `Z` is also in UTC.

```ts
const given: DateTime = DateTime.of("2026-01-31T10:00:00Z");
const now: DateTime = DateTime.now();
const fromDate: DateTime = DateTime.from(new Date(Date.UTC(2026, 0, 31, 10))); // "2026-01-31T10:00:00.000Z"
const date: Date = DateTime.toDate("2026-01-31T10:00:00"); // the same moment
```

| Helper | Takes | Returns | Description |
|---|---|---|---|
| `DateTime.of(value)` | A `string` | A `DateTime` | Marks a string as a `DateTime` |
| `DateTime.now()` | Nothing | A `DateTime` | The current time |
| `DateTime.from(date)` | A `Date` | A `DateTime` | The time in OCPI's format: UTC, with `Z`, in milliseconds |
| `DateTime.toDate(value)` | A `string` | A `Date` | The time of a `DateTime`. A missing `Z` means UTC |

### Decimal

OCPI's `number`, kept exact. Its text is never converted to a floating-point number, so `18.000` stays `18.000` when it is received and sent.

```ts
const price: Decimal = Decimal.of("18.000");
const count: Decimal = Decimal.of(18);
const text: string = price.toString(); // "18.000"
const shown: number = price.toNumber(); // 18
```

| Member | Takes | Returns | Description |
|---|---|---|---|
| `Decimal.of(value)` | A `string` or a `number` | A `Decimal` | Creates a `Decimal` from text, `"18.000"`, or from a number, `18` |
| `toString()` | Nothing | A `string` | The exact text, as received or created |
| `toNumber()` | Nothing | A `number` | The value as a JavaScript number. It can lose precision, so use it to display or compare a value, not for calculations |
| `toJSON()` | Nothing | A raw JSON number | Lets `JSON.stringify` write the exact text as a number |

`Decimal.of` throws a `RangeError`, `not a JSON number: abc`, for text that is not a JSON number, and for `NaN` and infinity. You can create a `Decimal` only with `Decimal.of`, because its constructor is private.

Every field of type `number` in OCPI is a `Decimal`, in the objects that you receive and in those that you send. A field of type `int` is a plain `number`.

`JSON.stringify` writes a `Decimal` as a JSON number with its exact text:

```ts
const json: string = JSON.stringify({ excl_vat: Decimal.of("18.000") }); // {"excl_vat":18.000}
```

### Code lists

`CountryCode`, `CountryAlpha3`, `Currency`, `Language` and `TimeZone` are each a union of the codes in their list, so a code that does not exist does not compile.

| Type | List |
|---|---|
| `CountryCode` | ISO 3166-1 alpha-2, such as `NL` |
| `CountryAlpha3` | ISO 3166-1 alpha-3, such as `NLD` |
| `Currency` | ISO 4217, such as `EUR` |
| `Language` | ISO 639-1, such as `en` |
| `TimeZone` | The IANA time zones, such as `Europe/Amsterdam` |

```ts
const country: ocpi.CountryCode = "NL";
const zone: ocpi.TimeZone = "Europe/Amsterdam";
```

A code in your own object also needs its type. Otherwise, TypeScript treats it as any string, and `{ ...owner }` does not compile in a Location:

```ts
const owner = { country_code: "NL" as const, party_id: CiString.of("ACM") };
```

Received values are validated against the same lists. A code that is not in its list causes an `unknown_code` issue.

A `country_code` in `req.params` is a `CiString`, not a `CountryCode`, because a URL can use upper or lower case.

### Objects and enums

Every object of a version is an interface with OCPI's field names, such as `ocpi.Location`. Every enum is a union of its values.

```ts
const type: ocpi.ConnectorType = "IEC_62196_T2";
const price: ocpi.Price = { excl_vat: Decimal.of("18.000"), incl_vat: Decimal.of("21.780") };
```

`ocpi.Objects` contains all of them by name, for a function that accepts any object: `ocpi.Objects["Location"]` is `ocpi.Location`.

> **Note:** Every enum is a closed union in both versions, also where OCPI 2.3.0 allows new values.

## Version modules

`@evpanda/ocpikit/v221` and `@evpanda/ocpikit/v230` export the same names, each for its own version. This section names either as `ocpi`.

| Export | Description |
|---|---|
| Every object, enum and simple type | By OCPI's name: `ocpi.Location`, `ocpi.ConnectorType`, `ocpi.CountryCode` |
| `ocpi.Objects` | All of them by name, as one type: `ocpi.Objects["Location"]` is `ocpi.Location` |
| [`ocpi.validate`](#validate), [`ocpi.decode`](#decode) | Validate an object, and read JSON as an object |
| [`ocpi.patch`](#patch), [`ocpi.withEvse`](#withevse), [`ocpi.withConnector`](#withconnector), [`ocpi.withCalendar`](#withcalendar) (2.3.0) | Apply partial updates, by OCPI's rules |
| [`ocpi.calculateCost`](pricing.md#calculatecost) | Calculate the cost of a session from its charging periods and tariffs |
| [`ocpi.checkTariff`](tariff-checks.md#checktariff) | Find the problems in a tariff that validation cannot see |
| [`ocpi.checkChargingPeriods`](charging-period-checks.md#checkchargingperiods) | Find the problems in a list of charging periods |
| The handler interfaces | One for each module side, such as `ocpi.LocationsSender`. See [OCPI 2.2.1 modules](modules-2.2.1.md) and [OCPI 2.3.0 modules](modules-2.3.0.md) |
| `ocpi.Modules` | The handler interfaces by ModuleID and side: `ocpi.Modules["locations"]["sender"]` |
| `ocpi.Handlers` | The type of the server's `handlers` setting |
| `ocpi.Calls` | The calls to a party, by module and operation: the result of [`party`](client.md#party) |
| `ocpi.Validators` | The type of the `validators` setting. See [Your own validators](validation.md#your-own-validators) |
| `ocpi.BeforeHandle`, `ocpi.AfterHandle`, `ocpi.BeforeCall`, `ocpi.AfterCall` | The types of the four kinds of [hooks](request.md#hooks) |
| [`ocpi.only`, `ocpi.onlyCalls`](#only-and-onlycalls) | Limit a hook to some modules or operations |

Use `ocpi.Handlers`, `ocpi.Calls`, `ocpi.Validators` and the hook types for code in a separate file:

```ts
declare const locationsSender: ocpi.LocationsSender;

const ownHandlers: ocpi.Handlers = { locations: { sender: locationsSender } };
const ownValidators: ocpi.Validators = { Tariff: { unknown_code: false } };
const calls: ocpi.Calls = client.party({ country_code: "IN", party_id: "VLT" });
```

### validate

```ts
declare function validate(object: keyof ocpi.Objects & string, value: unknown): Issue[];
```

Validates a value as the object with this name, and returns its [issues](validation.md#issue). The list is empty if the value is valid. See [Validate an object yourself](../guides/objects.md#validate-an-object-yourself).

```ts
const issues: Issue[] = ocpi.validate("Tariff", tariff);
```

- **`object`:** the name of an object, as OCPI writes it: `"Location"`, `"CDR"`, `"Tariff"`.
- **`value`:** the value. Its numbers can be `Decimal` values or plain numbers.
- **Rules:** only the built-in rules. `validate` does not read the configuration, so your `validators` do not apply.
- **Throws:** an `Error`, `OCPI 2.2.1 has no object Nope`, if the version has no object with this name.

### decode

```ts
import type { Decoded } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";

declare function decode<K extends keyof ocpi.Objects & string>(object: K, json: string): Decoded<ocpi.Objects[K]>;
```

Reads JSON text as the object with this name, with exact numbers, and validates it. See [Store objects](../guides/objects.md#store-objects).

```ts
const { value, issues } = ocpi.decode("Price", '{"excl_vat": 18.000, "incl_vat": 21.780}');
value.excl_vat.toString(); // "18.000"
```

- **Numbers:** every field of type `number` becomes a `Decimal`, and every other number a plain `number`.
- **Unknown fields:** fields that the object does not define are kept.
- **Rules:** only the built-in rules, as for `validate`.
- **Throws:** a `SyntaxError` if the text is not JSON, and an `Error` if the version has no object with this name.

### Decoded

```ts
interface Decoded<T> {
  value: T;
  issues: Issue[];
}
```

The result of `decode`.

| Field | Type | Description |
|---|---|---|
| `value` | The type of the object | The object, with exact numbers. It is also returned if it has issues, and then may not match its type |
| `issues` | `Issue[]` | Its issues, sorted by path and then by rule. Empty if it is valid |

### patch

```ts
import type * as ocpi from "@evpanda/ocpikit/v221";

type Patchable = "Location" | "EVSE" | "Connector" | "Session" | "Token";

declare function patch<K extends Patchable>(object: K, current: ocpi.Objects[K], fields: ocpi.Objects[`${K}Patch`]): ocpi.Objects[K];
```

Returns the object after a `PATCH`: each field in the `PATCH` replaces the field of the object, and every other field stays. See [Update objects](../guides/objects.md#update-objects).

```ts
const charging: ocpi.EVSE = ocpi.patch("EVSE", evse, { status: "CHARGING", last_updated: DateTime.now() });
```

- **`object`:** an object that OCPI defines a `PATCH` for: `"Location"`, `"EVSE"`, `"Connector"`, `"Session"`, `"Token"`, and in 2.3.0 also `"Booking"`, `"BookingLocation"`, `"Calendar"` and `"Terminal"`.
- **`current`:** the stored object.
- **`fields`:** the fields of the `PATCH`, with the type `ocpi.EVSEPatch` for an EVSE. A field with the value `undefined` is ignored.
- **One list is extended, not replaced:** the `charging_periods` of a Session. A `PATCH` without this field, or with an empty list, does not change the list.

`patch` does not validate, and does not change the object that you pass.

### withEvse

```ts
interface Dated {
  last_updated: DateTime;
}

declare function withEvse<L extends Dated & { evses?: E[] | undefined }, E extends Dated & { uid: string }>(location: L, evse: E): L;
```

Returns the location with the EVSE, which replaces the EVSE with the same `uid`, or is added if there is none. The `uid` is compared without regard to case.

The `last_updated` of the location becomes that of the EVSE, as OCPI requires when an EVSE is sent alone. If the location's `last_updated` is already later, it stays.

```ts
const updated: ocpi.Location = ocpi.withEvse(location, ocpi.patch("EVSE", evse, { status: "CHARGING", last_updated: DateTime.now() }));
```

`withEvse` does not validate, and does not change the location that you pass.

### withConnector

```ts
interface Dated {
  last_updated: DateTime;
}

declare function withConnector<E extends Dated & { connectors: C[] }, C extends Dated & { id: string }>(evse: E, connector: C): E;
```

Returns the EVSE with the connector, which replaces the connector with the same `id`, or is added. The `last_updated` of the EVSE becomes that of the connector, unless it is already later.

The location must change too, so use `withEvse` around it:

```ts
declare const connector: ocpi.Connector;

const updated: ocpi.Location = ocpi.withEvse(location, ocpi.withConnector(evse, connector));
```

`withConnector` does not validate, and does not change the EVSE that you pass.

### withCalendar

```ts
interface Dated {
  last_updated: DateTime;
}

declare function withCalendar<L extends Dated & { calendars?: C[] | undefined }, C extends Dated & { id: string }>(location: L, calendar: C): L;
```

Only in OCPI 2.3.0, `@evpanda/ocpikit/v230`, for the Bookings module. Returns the booking location with the calendar, which replaces the calendar with the same `id`, or is added. The `last_updated` of the booking location becomes that of the calendar, unless it is already later.

`withCalendar` does not validate, and does not change the booking location that you pass.

### only and onlyCalls

```ts
import type { Hook } from "@evpanda/ocpikit";

declare function only<Name extends string, Limited, Every>(names: Name | readonly Name[], hook: Hook<Limited>): Hook<Every>;
declare function onlyCalls<Name extends string, Limited, Every>(names: Name | readonly Name[], hook: Hook<Limited>): Hook<Every>;
```

Each returns a hook that runs only for the named modules and operations: `only` for the server's `beforeHandle` and `afterHandle`, and `onlyCalls` for the client's `beforeCall` and `afterCall`. The types above are simplified. See [Hooks](../guides/middleware.md#hooks).

| Argument | Description |
|---|---|
| `names` | A module such as `"cdrs"`, an operation such as `"postCdr"`, or a list of both. TypeScript knows every name of the version |
| `hook` | Your [hook](request.md#hook). The named operations determine the types that it receives: its `body`, and for `only` also its `params` and `query` |

The names are those of the version's [modules and operations](methods.md). A module includes both its sides, and so does an operation that exists on both sides, such as `getLocation`. For Hub Client Info, `only` accepts the operations that you serve, and `onlyCalls` those that you call.

A hook in a list of the configuration receives its type from the list. A hook in a separate constant that reads `req.response` or `call.response` needs the type of an after hook:

```ts
const invoice: ocpi.AfterHandle = ocpi.only("postCdr", async (req) => {
  await queue.add("invoice", { cdr: req.body.id, url: req.response.headers.get("Location") });
});
```

- **Throws:** an `OcpikitError` with the code `invalid_config`, when you call it:

| Message | Cause |
|---|---|
| `only: OCPI 2.2.1 has no module or operation that you serve named location` | The version has no module or operation with this name, or ocpikit implements it itself, such as `credentials`. For `onlyCalls`, the message says `that you call` |
| `only: name at least one module or operation` | The list is empty |
| `only: its second argument, the hook, must be a function` | The hook is missing, or is not a function |

## The result of a call

### ClientResult

What every call returns. `T` is the type of `data`, and `P` the type of `page`, which only a list has:

```ts
import type { Issue } from "@evpanda/ocpikit";

/** What a result has when the partner responded. */
interface ResponseFields {
  issues: Issue[];
  httpStatus: number;
  ocpiStatus: number | undefined;
  message: string | undefined;
  timestamp: string | undefined;
  headers: Headers;
}

type ClientResult<T, P = undefined> =
  | (ResponseFields & { outcome: "valid" | "invalid"; data: T; page: P })
  | (ResponseFields & { outcome: "unreadable" | "refused"; data: undefined; page: undefined })
  | {
      outcome: "unreachable";
      data: undefined;
      page: undefined;
      issues: Issue[];
      httpStatus: undefined;
      ocpiStatus: undefined;
      message: string;
      timestamp: undefined;
      headers: undefined;
      cause: unknown;
    };
```

| Call | `T` | `P` |
|---|---|---|
| Read an object | The object, such as `ocpi.Location` | `undefined` |
| Read a list | The objects of a page, such as `ocpi.Location[]` | [`ListPage`](client.md#listpage) of the object |
| Send, update or delete an object | `undefined` | `undefined` |
| `postCdr` | `UrlString` or `undefined` | `undefined` |
| Authorize a token, send a command | The partner's decision, such as `ocpi.AuthorizationInfo` | `undefined` |

Check `outcome` before you read `data` or `page`. TypeScript knows their types only after that check, so `result.page.next` does not compile on its own. [The result of a call](client.md#the-result-of-a-call) describes each outcome and property.

## Small types

### VersionNumber

```ts
type VersionNumber = "2.2.1" | "2.3.0";
```

The OCPI versions that ocpikit supports: the type of `ocpiVersion`, and of the `version` of a platform.

### Method

```ts
type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
```

An HTTP method that OCPI uses: the type of `req.method`.

### Side

```ts
type Side = "sender" | "receiver";
```

A side of a module. In an event, it is the side that receives the request.

## Types you can import

Import every type below from `@evpanda/ocpikit` by name, with `import type`. The types of a version are in its own path, which these pages import as `ocpi`.

### Client and server types

| Type | Description | Described in |
|---|---|---|
| `OcpiConfig` | The settings of both objects. Set the version: `OcpiConfig<"2.2.1">` | [Configuration options](configuration.md#settings-of-both) |
| `OcpiClient` | The client | [Client API](client.md#ocpiclient) |
| `OcpiClientConfig` | The configuration of the client. Set the version: `OcpiClientConfig<"2.2.1">` | [Configuration options](configuration.md#settings-of-the-client) |
| `ClientSettings` | The settings of `client.config` | [Configuration options](configuration.md#clientsettings) |
| `OcpiServer` | The server | [Server API](server.md#ocpiserver) |
| `OcpiServerConfig` | The configuration of the server. Set the version: `OcpiServerConfig<"2.2.1">` | [Configuration options](configuration.md#settings-of-the-server) |
| `ServerSettings` | The settings of `server.config` | [Configuration options](configuration.md#serversettings) |
| `VersionNumber` | `"2.2.1"` or `"2.3.0"` | [VersionNumber](#versionnumber) |
| `Invite` | The invite that a partner accepts | [Server API](server.md#invite) |
| `NewInvite` | An invite that you created, with the platform's id | [Server API](server.md#newinvite) |
| `InviteOptions` | The options of `createInvite` and `acceptInvite` | [Server API](server.md#inviteoptions) |
| `On` | The type of `client.on` and `server.on` | [Events](events.md#on) |

### Call types

| Type | Description | Described in |
|---|---|---|
| `CallOptions` | The last argument of a call | [Client API](client.md#calloptions) |
| `ClientResult` | What a call returns: its outcome, data and issues | [ClientResult](#clientresult) |
| `ListPage` | The page of a list's result: its position in the list, and the objects of another company | [Client API](client.md#listpage) |

### Middleware types

| Type | Description | Described in |
|---|---|---|
| `ServerMiddleware` | A function around every request | [Request and handler types](request.md#servermiddleware) |
| `ServerRequest` | A request, as server middleware receives it | [Request and handler types](request.md#serverrequest) |
| `ClientMiddleware` | A function around every call | [Request and handler types](request.md#clientmiddleware) |
| `ClientCall` | A call, as client middleware receives it | [Request and handler types](request.md#clientcall) |
| `OcpiResponse` | A response, as middleware receives it | [Request and handler types](request.md#ocpiresponse) |
| `Next` | The second argument of a middleware | [Request and handler types](request.md#next) |
| `Authentication` | A function that identifies the platform of a request | [Request and handler types](request.md#authentication) |
| `Logging` | The type of `logging` | [Request and handler types](request.md#logging) |
| `LogLine` | One log line, as your function receives it | [Request and handler types](request.md#logline) |
| `ModuleName` | The name of a module of either version, including `versions` and `credentials` | [Request and handler types](request.md#serverrequest) |
| `OperationName` | The name of an operation of either version | [Request and handler types](request.md#serverrequest) |

### Hook types

| Type | Description | Described in |
|---|---|---|
| `Hook` | A function before or after a handler or a call | [Request and handler types](request.md#hook) |
| `HookRequest` | A request, as a hook receives it | [Request and handler types](request.md#hookrequest) |
| `HookCall` | A call, as a hook receives it | [Request and handler types](request.md#hookcall) |
| `HookResponse` | A response, as a hook receives it | [Request and handler types](request.md#hookresponse) |

### Handler and request types

| Type | Description | Described in |
|---|---|---|
| `Exchange` | What a request and a call have in common | [Request and handler types](request.md#exchange) |
| `OcpiRequest` | The request that a handler receives | [Request and handler types](request.md#ocpirequest) |
| `Handle` | A required handler method | [Request and handler types](request.md#handle) |
| `OptionalHandle` | An optional handler method | [Request and handler types](request.md#optionalhandle) |
| `NotImplemented` | The type of `notImplemented` | [Request and handler types](request.md#notimplemented) |
| `None` | The `Params` or `Query` of an operation without parameters | [Request and handler types](request.md#none) |
| `Stored` | What a `PUT` or `POST` handler returns: nothing, or `{ created: true }` | [Request and handler types](request.md#stored) |
| `Page` | What a list handler returns | [Request and handler types](request.md#page) |
| `PageQuery` | The `req.query` of a list handler | [Request and handler types](request.md#pagequery) |
| `Method` | An HTTP method that OCPI uses | [Method](#method) |
| `Side` | `"sender"` or `"receiver"` | [Side](#side) |

### Platform and party types

| Type | Description | Described in |
|---|---|---|
| `PlatformRegistry` | Stores platforms and their parties | [Platform registry interface](platform-registry.md#platformregistry) |
| `Platform` | One connection to a partner | [Platform registry interface](platform-registry.md#platform) |
| `Endpoint` | One of a platform's endpoints | [Platform registry interface](platform-registry.md#endpoint) |
| `Party` | A company in one role: yours, or a partner's | [Platform registry interface](platform-registry.md#party) |
| `Role` | The role of a party | [Platform registry interface](platform-registry.md#role) |
| `BusinessDetails` | The company details of a party | [Platform registry interface](platform-registry.md#businessdetails) |

### Event types

| Type | Description | Described in |
|---|---|---|
| `OcpiEvent` | Every event, as a union | [Events](events.md#event-types) |
| `EventType` | The name of an event | [Events](events.md#event-types) |
| `EventOf` | The event of one name | [Events](events.md#event-types) |
| `Listener` | A function that receives events | [Events](events.md#event-types) |
| `About` | The common fields of events | [Events](events.md#common-fields) |
| `RefusedReason` | The `reason` of `request.refused` | [Events](events.md#refusedreason) |

### Validation and error types

| Type | Description | Described in |
|---|---|---|
| `Issue` | One problem in an object | [Validation rules](validation.md#issue) |
| `Rule` | The name of a rule | [Validation rules](validation.md#rule) |
| `Check` | A validator function | [Validation rules](validation.md#check) |
| `ChecksOf` | The validators of one object | [Validation rules](validation.md#checksof) |
| `Decoded` | The result of `decode` | [Decoded](#decoded) |
| `ErrorCode` | The `code` of an error | [Errors and error codes](errors.md#error-codes) |
| `OcpikitError`, `OcpiError`, `PlatformError` | The error classes, which are also types | [Errors and error codes](errors.md#error-classes) |

### Value types

| Type | Description | Described in |
|---|---|---|
| `CiString` | OCPI's case-insensitive string | [CiString](#cistring) |
| `UrlString` | OCPI's URL | [UrlString](#urlstring) |
| `DateTime` | OCPI's date and time | [DateTime](#datetime) |
| `Decimal` | OCPI's number, kept exact | [Decimal](#decimal) |
| `EvseIdOptions`, `ContractIdOptions` | The options of `evseId` and `contractId` | [Ids](ids.md) |

### Types of a version

| Type | Description | Described in |
|---|---|---|
| `ocpi.Objects` | Every object, enum and simple type of the version, by name | [Version modules](#version-modules) |
| `ocpi.Modules` | The handler interfaces, by ModuleID and side | [Version modules](#version-modules) |
| `ocpi.Handlers` | The type of the server's `handlers` setting | [Configuration options](configuration.md#handlers) |
| `ocpi.Calls` | The calls to a party, by module and operation | [Client API](client.md#calls-by-module-and-operation) |
| `ocpi.Validators` | The type of the `validators` setting | [Validation rules](validation.md#your-own-validators) |
| `ocpi.BeforeHandle`, `ocpi.AfterHandle` | A hook of the server | [Request and handler types](request.md#hooks) |
| `ocpi.BeforeCall`, `ocpi.AfterCall` | A hook of the client | [Request and handler types](request.md#hooks) |
| `ocpi.CostInput`, `ocpi.CostResult`, `ocpi.CdrTotals` | The input and the result of `calculateCost` | [Cost calculation](pricing.md) |
| `ocpi.CommandsReceiverMethods` | The methods of the Commands receiver, without the rule for pairs | [Request and handler types](request.md#notimplemented) |
| `ocpi.LocationsSender` and the other handler interfaces | One for each module side | [OCPI 2.2.1 modules](modules-2.2.1.md), [OCPI 2.3.0 modules](modules-2.3.0.md) |
| `ocpi.Location` and the other objects | OCPI's objects and enums | [Objects and enums](#objects-and-enums) |

`BusinessDetails` and `Endpoint` are also the names of OCPI objects: `ocpi.BusinessDetails` and `ocpi.Endpoint`. The types from `@evpanda/ocpikit` are those of the platform registry, which are the same in both versions.
