# Client API

This page describes every call that you can send to a party, with its arguments, options, result and errors. For an introduction, see [Send requests](../guides/send-requests.md).

## OcpiClient

```ts
import type { ClientSettings, On, Party } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";

// ocpi is the client's OCPI version.
interface OcpiClient {
  readonly config: ClientSettings;
  party(party: Party, options?: { identity?: Pick<Party, "country_code" | "party_id"> }): ocpi.Calls;
  on: On;
}
```

| Member | Description |
|---|---|
| `config` | The settings, with the default values applied: [`ClientSettings`](configuration.md#clientsettings) |
| [`party`](#party) | Returns the calls to one party |
| `on` | [Adds an event listener](events.md#on), and returns a function that removes it. The server has its own listeners |

You can use `party` and `on` without the client object: `export const { party } = client;`. Create a client with [`createOcpiClient`](configuration.md#createocpiclient).

## party

```ts
import type { Party, Role } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";

declare function party(
  party: Pick<Party, "country_code" | "party_id"> & { role?: Role | undefined },
  options?: { identity?: Pick<Party, "country_code" | "party_id"> | undefined },
): ocpi.Calls;
```

Returns the calls to one party, by module and operation. You identify the party by its country code and party id, and by its role if needed. Nothing is read or sent before you make a call, so an unknown party causes an `unknown_party` error only in the first call. See [Send requests](../guides/send-requests.md).

```ts
await client.party({ country_code: "IN", party_id: "VLT" }).cdrs.postCdr(cdr);
```

| Argument | Type | Description |
|---|---|---|
| `party` | `{ country_code, party_id, role? }` | The party that receives the calls. A [`Party`](platform-registry.md#party) fits too. Its codes and role are converted to upper case. Identify a party behind a hub by its own codes. See [The role of a party](#the-role-of-a-party) |
| `options.identity` | `{ country_code, party_id }` | Your company that sends the calls. Required if your identities have more than one company |

| Error code | Cause |
|---|---|
| `missing_identity` | `identity` is missing, and you have more than one identity |
| `invalid_param` | The first argument has no `country_code` or `party_id`, or the role does not exist in OCPI |

### The role of a party

The role is optional. Without it, each call looks for the party in the roles that its operation goes to: the roles on that side of the module, `OTHER`, and `HUB` for a hub itself. For example, `postCdr` goes to an eMSP, and `putToken` to a CPO. ocpikit asks the platform registry once for each of these roles, at the same time.

Give the role in two cases. Otherwise, the call throws `missing_party`, and the message names the roles that it found:

- **The codes are on two platforms** in roles that the operation goes to, such as a CPO on its own platform and a navigation provider behind a hub.
- **A `GET` on both sides of a module,** such as `getLocation`, is sent to a company that has both roles. The role chooses the side. See [The side of a call](#the-side-of-a-call).

```ts
await client.party({ country_code: "IN", party_id: "ZAP", role: "CPO" }).locations.getLocation({ location_id: "LOC1" });
```

The result has the type `ocpi.Calls`, of the client's version.

## Arguments of a call

A call has the name of its operation. It takes the parameters, then the body, then the [options](#calloptions). Leave out the arguments that an operation does not have.

```ts
await party(volt).cdrs.postCdr(cdr);
const one: ocpi.Location = await party(acme).locations.getLocation({ location_id: "BLR-01" });
await party(volt).locations.putLocation(location);
await party(volt).locations.putEvse({ location_id: "BLR-01" }, evse);
const profile = await party(acme).chargingprofiles.getActiveChargingProfile({
  session_id: session.id,
  duration: 900,
  response_url: server.responseUrl("chargingprofiles", "p-1"),
});
```

| Argument | Description |
|---|---|
| The parameters | One object with the parameters of the path and the query, with OCPI's names |
| The body | The OCPI object. It is validated before the request is sent |
| The options | A [`CallOptions`](#calloptions) object. Always last and always optional |

- **A `put` call** reads the ids for its URL from the object. Pass only the ids that the object does not contain: `putEvse` needs the id of the location, `putConnector` the ids of the location and the EVSE, and `putCalendar` the id of the booking location.
- **Your own** `country_code` and `party_id` are never needed. ocpikit uses those of [your identity](#the-sender-of-a-call). Other values throw `foreign_party`.
- **A list call** takes optional filters and a page. See [List calls](#list-calls).
- **`cdrs.getCdr(url)`** takes the URL of the CDR at the partner. **`cdrs.postCdr(cdr)`** returns this URL from the partner's `Location` header, or `undefined` if the header is missing.
- **`commands.postCommandResult(responseUrl, result)`** and **`chargingprofiles.postChargingProfileResult(responseUrl, result)`** send the result to the `response_url` of the original request.

**URLs from the partner.** ocpikit uses a URL that the partner sent, such as the URL of a CDR or a `response_url`, if its host is the host of the partner's versions URL or of one of its endpoints. Otherwise, it sends the request to the host of the partner's endpoint for the module, or of its versions URL, and writes a warning. This prevents your token from being sent to another host.

**Token types.** OCPI assumes that a token is an RFID token unless the URL states another type. A call that sends a `Token` of another `type` therefore adds `type` to the query, unless you set it yourself.

## CallOptions

The last argument of every call. All options are optional. An unknown option throws `invalid_param`.

| Option | Type | Description |
|---|---|---|
| `correlationId` | `string` | The `X-Correlation-ID` of the call: 1 to 255 printable ASCII characters. By default, the call uses the correlation id of the request that you are handling, or a new one |
| `toParty` | `{ country_code, party_id }` | The party in the `OCPI-to` headers. See [The recipient of a call](#the-recipient-of-a-call) |
| `signal` | `AbortSignal` | Cancels the call, including its retries. The call throws the reason of the signal |
| `timeoutMs` | Whole number | How long this call waits for a response. Replaces the [`timeoutMs`](configuration.md#timeoutms) of the client |

```ts
await party(volt).cdrs.postCdr(cdr, { correlationId: job.id, timeoutMs: 60000 });
```

## Calls by module and operation

A parameter with a question mark is optional. The last column is the result of the call: the OCPI object from the `data` of the response.

| Call | Parameters | Body | Result |
|---|---|---|---|
| `cdrs.listCdrs` | [A list's](#list-calls) | | `List` of `CDR` |
| `cdrs.postCdr` | | `CDR` | The CDR's URL, or `undefined` |
| `cdrs.getCdr` | The CDR's URL | | `CDR` |
| `chargingprofiles.postChargingProfileResult` | The `response_url` | `ActiveChargingProfileResult`, `ChargingProfileResult` or `ClearProfileResult` | Nothing |
| `chargingprofiles.putActiveChargingProfile` | `session_id` | `ActiveChargingProfile` | Nothing |
| `chargingprofiles.getActiveChargingProfile` | `session_id`, `duration`, `response_url` | | `ChargingProfileResponse` |
| `chargingprofiles.putChargingProfile` | `session_id` | `SetChargingProfile` | `ChargingProfileResponse` |
| `chargingprofiles.deleteChargingProfile` | `session_id`, `response_url` | | `ChargingProfileResponse` |
| `commands.postCommandResult` | The `response_url` | `CommandResult` | Nothing |
| `commands.sendCancelReservation` | | `CancelReservation` | `CommandResponse` |
| `commands.sendReserveNow` | | `ReserveNow` | `CommandResponse` |
| `commands.sendStartSession` | | `StartSession` | `CommandResponse` |
| `commands.sendStopSession` | | `StopSession` | `CommandResponse` |
| `commands.sendUnlockConnector` | | `UnlockConnector` | `CommandResponse` |
| `hubclientinfo.listClientInfos` | A list's | | `List` of `ClientInfo` |
| `locations.listLocations` | A list's | | `List` of `Location` |
| `locations.getLocation` | `location_id` | | `Location` |
| `locations.getEvse` | `location_id`, `evse_uid` | | `EVSE` |
| `locations.getConnector` | `location_id`, `evse_uid`, `connector_id` | | `Connector` |
| `locations.putLocation` | | `Location` | Nothing |
| `locations.patchLocation` | `location_id` | `LocationPatch` | Nothing |
| `locations.putEvse` | `location_id` | `EVSE` | Nothing |
| `locations.patchEvse` | `location_id`, `evse_uid` | `EVSEPatch` | Nothing |
| `locations.putConnector` | `location_id`, `evse_uid` | `Connector` | Nothing |
| `locations.patchConnector` | `location_id`, `evse_uid`, `connector_id` | `ConnectorPatch` | Nothing |
| `sessions.listSessions` | A list's | | `List` of `Session` |
| `sessions.putChargingPreferences` | `session_id` | `ChargingPreferences` | `ChargingPreferencesResponse` |
| `sessions.getSession` | `session_id` | | `Session` |
| `sessions.putSession` | | `Session` | Nothing |
| `sessions.patchSession` | `session_id` | `SessionPatch` | Nothing |
| `tariffs.listTariffs` | A list's | | `List` of `Tariff` |
| `tariffs.getTariff` | `tariff_id` | | `Tariff` |
| `tariffs.putTariff` | | `Tariff` | Nothing |
| `tariffs.deleteTariff` | `tariff_id` | | Nothing |
| `tokens.listTokens` | A list's | | `List` of `Token` |
| `tokens.authorizeToken` | `token_uid`, `type?` | `LocationReferences`, optional | `AuthorizationInfo` |
| `tokens.getToken` | `token_uid`, `type?` | | `Token` |
| `tokens.putToken` | | `Token` | Nothing |
| `tokens.patchToken` | `token_uid`, `type?` | `TokenPatch` | Nothing |

OCPI 2.3.0 has all calls above, and these:

| Call | Parameters | Body | Result |
|---|---|---|---|
| `bookings.listBookingLocations` | A list's, `timeslot_from?`, `timeslot_to?` | | `List` of `BookingLocation` |
| `bookings.getBookingLocation` | `booking_location_id` | | `BookingLocation` |
| `bookings.getCalendar` | `booking_location_id`, `calendar_id` | | `Calendar` |
| `bookings.listBookings` | A list's | | `List` of `Booking` |
| `bookings.postBooking` | | `BookingRequest` | `Booking` |
| `bookings.putBookingLocation` | | `BookingLocation` | Nothing |
| `bookings.patchBookingLocation` | `booking_location_id` | `BookingLocationPatch` | Nothing |
| `bookings.putCalendar` | `booking_location_id` | `Calendar` | Nothing |
| `bookings.patchCalendar` | `booking_location_id`, `calendar_id` | `CalendarPatch` | Nothing |
| `bookings.getBooking` | `booking_id` | | `Booking` |
| `bookings.putBooking` | | `Booking` | Nothing |
| `bookings.patchBooking` | `booking_id` | `BookingPatch` | Nothing |
| `payments.listTerminals` | A list's | | `List` of `Terminal` |
| `payments.getTerminal` | `terminal_id` | | `Terminal` |
| `payments.putTerminal` | | `Terminal` | Nothing |
| `payments.patchTerminal` | `terminal_id` | `TerminalPatch` | Nothing |
| `payments.activateTerminal` | | `TerminalActivation` | Nothing |
| `payments.deactivateTerminal` | `terminal_id` | | Nothing |
| `payments.listFinancialAdviceConfirmations` | A list's | | `List` of `FinancialAdviceConfirmation` |
| `payments.getFinancialAdviceConfirmation` | `financial_advice_confirmation_id` | | `FinancialAdviceConfirmation` |
| `payments.postTerminal` | | `Terminal` | Nothing |
| `payments.postFinancialAdviceConfirmation` | | `FinancialAdviceConfirmation` | Nothing |

[OCPI 2.2.1 modules](modules-2.2.1.md) and [OCPI 2.3.0 modules](modules-2.3.0.md) describe each operation, with its HTTP method and path.

## List calls

A list call reads one page. It takes these optional parameters, and returns a [`List`](#list).

| Parameter | Type | Description |
|---|---|---|
| `date_from` | `DateTime` | Only objects that changed at this time or later |
| `date_to` | `DateTime` | Only objects that changed before this time |
| `limit` | Whole number | The most objects on a page. The partner can return fewer |
| `offset` | Whole number | The number of objects to skip |
| `next` | `string` | The page to read: `page.next` of the previous page. It already contains the filters |

```ts
let next: string | undefined;
do {
  const { items, page } = await party(acme).sessions.listSessions({ date_from: lastRun, next });
  for (const changed of items) await db.sessions.save(changed);
  next = page.next;
} while (next);
```

- **If `X-Total-Count` decreases** between two pages, objects were removed from the list while you read it, and the following objects moved forward. ocpikit then requests the page again, starting that many objects earlier. An object can appear twice, but none is skipped.
- **Sessions** are the only list for which OCPI requires `date_from`. If you do not set it, ocpikit sends `1970-01-01T00:00:00Z`, which requests every session.
- **Each page is a separate call**, with its own retries, log line and correlation id. Set `correlationId` to use one id for all pages.

| Error | Cause |
|---|---|
| `invalid_param` | `next` is not a page of this list and this party. Nothing is sent |
| `PlatformError` | The partner's `Link` header leads to a page that was already read, or is not a URL |
| `PlatformError` | A hundred pages in a row contain no objects |

The [errors of every call](#errors-of-a-call) also apply. [Read a list](../guides/send-requests.md#read-a-list) shows how to keep a copy of a list up to date.

### List

```ts
import type { Issue, ListPage } from "@evpanda/ocpikit";

interface List<T> {
  items: T[];
  page: ListPage;
  rejected: { item: T; issues: Issue[] }[];
}
```

| Property | Description |
|---|---|
| `items` | The objects of this page, unchanged, [also if they are invalid](#invalid-objects-in-a-response) |
| `page` | [The position of the page in the list](#listpage) |
| `rejected` | The objects of [another company](#ownership-of-objects-in-a-response), which the partner may not send. Each one unchanged, with its `issues` |

### ListPage

```ts
interface ListPage {
  next: string | undefined;
  total: number | undefined;
  limit: number | undefined;
}
```

| Property | Description |
|---|---|
| `next` | The next page. Pass it to the same call, for the same party and identity. It is a string that you can store. `undefined` on the last page |
| `total` | The number of objects in the list, from the partner's `X-Total-Count` header. `undefined` if the header is missing |
| `limit` | The most objects that the partner returns on a page, from its `X-Limit` header. `undefined` if the header is missing |

> **Note:** A page without `items` is not the end of a list. Only `next` being `undefined` marks the end.

## The side of a call

A call does not name the side of the module: the operation determines it. A few `GET` operations exist on both sides:

| Version | On both sides |
|---|---|
| 2.2.1 and 2.3.0 | `getLocation`, `getEvse`, `getConnector` |
| 2.3.0 only | `getBookingLocation`, `getCalendar`, `getTerminal`, `getFinancialAdviceConfirmation` |

For these, the role of the party determines the side. With the role `CPO`, you read the CPO's own location. With the role `EMSP`, you read the eMSP's copy of your location. Without a role, ocpikit uses the role that it finds the party in; if the party has both, the call throws `missing_party`. For another role, such as `HUB`, the call goes to the side that the partner lists. If it lists both, the call goes to the side that you do not implement. If the side is still unclear, the call throws `missing_party`.

> **Note:** A call checks only that the partner lists the endpoint. It does not check whether OCPI expects the call from your role.

## Invalid objects in a response

Your code receives the partner's response unchanged. An invalid object is not refused and not changed, because the partner has already processed the request. A field that the type requires can therefore be missing.

- **[`ocpi.validate`](types.md#validate)** lists the issues of an object. `ocpi.validate("Location", location)` returns an empty list if the location is valid.
- **The [`object.flagged`](events.md#objectflagged) event** contains the issues of every invalid response.

Two kinds of responses are refused, and the call throws a [`PlatformError`](errors.md#platformerror): a response without the object that OCPI requires, and a response with an object of another company.

## Ownership of objects in a response

A partner may send you only its own objects, in a response as in a request. When you read from the sender side, such as the locations of a CPO, each object must belong to one of the partner's parties, in a role that owns such objects. A hub may send the objects of any party, except your own and those of parties that you are connected to through another platform.

Any other object receives an issue with the rule `owner`, and so does an object whose `country_code` or `party_id` is not text. A list returns these objects in `rejected`, and a call for one object throws a `PlatformError`. Otherwise, one partner could replace the locations or CDRs of another company in your database.

## The sender of a call

A call is sent by the identity that the platform is connected to. The `OCPI-from` headers contain this identity, and it is the owner in the URL. If your object names another owner, the call throws `foreign_party`, and nothing is sent.

## The recipient of a call

The `OCPI-to` headers of a call contain the party that you passed to `party(...)`. For a hub, there are several cases:

| Call | `OCPI-to` contains |
|---|---|
| To a party behind the hub | That party |
| To the hub itself, for a list | The hub, which returns the objects of all its parties |
| To the hub itself, an update for every party | The hub, which forwards it to all its parties |
| To the hub itself, any other call | No party, so that the hub finds the party |

The updates for every party are the `put`, `patch` and `delete` calls of a Location, an EVSE, a Connector, a Tariff and a Token, and in 2.3.0 of a booking location and a calendar. [Connect through a hub](../guides/registration.md#connect-through-a-hub) shows an example.

The `toParty` option sets another party in the headers. For a hub, it can be a party that the hub has not reported. For another platform, it must be one of the platform's parties, or the call throws `foreign_party`.

Calls to Hub Client Info have no routing headers.

## Errors of a call

A call throws a [`PlatformError`](errors.md#platformerror) if the partner returned an error, an object of another company or a response that is not OCPI, or did not respond. Every other error is an [`OcpikitError`](errors.md#ocpikiterror) with one of these codes:

| Code | Cause |
|---|---|
| `unknown_party` | No platform of your identity has this party, or the platform is `SUSPENDED` |
| `not_registered` | The registration with the platform is not complete |
| `version_mismatch` | The platform is registered with the other OCPI version. [`updateCredentials`](server.md#updatecredentials) changes it |
| `unknown_identity` | The identity is not one of yours |
| `invalid_identities` | Your `identities` function returned an invalid list |
| `no_endpoint` | The platform has no endpoint for this module and side |
| `missing_party` | The role is needed: the party was found in several roles, on different platforms, or the side of a `GET` that exists on both sides is unclear. See [The role of a party](#the-role-of-a-party) |
| `foreign_party` | The object or the parameters name an owner that is not your identity |
| `foreign_party` | `toParty` is not one of the platform's parties, and the platform is not a hub |
| `missing_param` | A path parameter is missing or `""` |
| `invalid_param` | A path parameter is `"."` or `".."`, which a URL cannot contain |
| `invalid_param` | An option is unknown or has an invalid value |
| `invalid_param` | The first argument of `getCdr`, `postCommandResult` or `postChargingProfileResult` is not a complete URL |
| `invalid_object` | Your object is invalid, and nothing was sent |
| `unsafe_url` | The URL is not allowed under [`httpsOnly`](configuration.md#httpsonly) |
| `invalid_middleware` | Your middleware returned no response, or called `next` twice |

`invalid_object` always concerns your own object, and depends on the client's [`blockInvalidRequests`](configuration.md#blockinvalidrequests-client). A `PlatformError` with `issues` concerns an object in the partner's response that [belongs to another company](#ownership-of-objects-in-a-response). Errors that your hooks, middleware or registry throw reach you unchanged. [Errors and error codes](errors.md) lists every code and class.
