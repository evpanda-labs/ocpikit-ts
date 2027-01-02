# Client API

This page lists every call that you can send to a party, with its arguments, options, result and errors. You name the party by its codes, and ocpikit finds its platform, builds the URL, sets the token and the routing headers, validates the object that you send and the response, and returns how the call went as a result.

For an introduction, see [Send requests](../guides/send-requests.md).

## OcpiClient

```ts
import type { ClientSettings, On, Party, Role } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";

// ocpi is the client's OCPI version.
interface OcpiClient {
  readonly config: ClientSettings;
  party(
    party: Pick<Party, "country_code" | "party_id"> & { role?: Role | undefined },
    options?: { identity?: Pick<Party, "country_code" | "party_id"> | undefined },
  ): ocpi.Calls;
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

Returns the calls to one party, by module and operation. You identify the party by its country code and party id, and by its role if needed. Nothing is read or sent before you make a call, so an unknown party throws `unknown_party` from the call, not from `party`. See [Send requests](../guides/send-requests.md).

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
| `invalid_param` | `options.identity` has no `country_code` or `party_id` |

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
const one: ClientResult<ocpi.Location> = await party(acme).locations.getLocation({ location_id: "BLR-01" });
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
- **`cdrs.getCdr(url)`** takes the URL of the CDR at the partner. **`cdrs.postCdr(cdr)`** returns this URL in `data`, from the partner's `Location` header, or `undefined` if the header is missing.
- **`commands.postCommandResult(responseUrl, result)`** and **`chargingprofiles.postChargingProfileResult(responseUrl, result)`** send the result to the `response_url` of the original request: the URL that the request gave for its result.

**URLs from the partner.** ocpikit uses a URL that the partner sent, such as the URL of a CDR or a `response_url`, if its host is the host of the partner's versions URL or of one of its endpoints. Otherwise, it sends the request to the host of the partner's endpoint for the module, or of its versions URL, and writes a warning. This prevents your token from being sent to another host.

**Token types.** OCPI assumes that a token is an RFID token unless the URL states another type. A call that sends a `Token` of another `type` therefore adds `type` to the query, unless you set it yourself.

## CallOptions

The last argument of every call. All options are optional. An unknown option throws `invalid_param`.

| Option | Type | Description |
|---|---|---|
| `correlationId` | `string` | The `X-Correlation-ID` of the call: 1 to 255 printable ASCII characters. By default, the call uses the correlation id of the request that you are handling, or a new one |
| `toParty` | `{ country_code, party_id }` | The party in the `OCPI-to` headers. See [The recipient of a call](#the-recipient-of-a-call) |
| `fromParty` | `{ country_code, party_id }` | For a hub of yours: the party in the `OCPI-from` headers, a party that the platform reaches through the hub. See [The sender of a call](#the-sender-of-a-call) |
| `signal` | `AbortSignal` | Cancels the call, including its retries. The call throws the reason of the signal |
| `timeoutMs` | Whole number | How long this call waits for a response. Replaces the [`timeoutMs`](configuration.md#timeoutms) of the client |

```ts
await party(volt).cdrs.postCdr(cdr, { correlationId: job.id, timeoutMs: 60000 });
```

## The result of a call

Every call returns a [`ClientResult`](types.md#clientresult). Its `outcome` says what the partner did:

| Outcome | When | `data` and `page` | `issues` |
|---|---|---|---|
| `valid` | HTTP 2xx and an OCPI status of 1xxx, and the response passed every check | The object. A list also has its page | Empty |
| `invalid` | The same, but some checks failed | The object, unchanged. A list also has its page | The checks that failed |
| `unreadable` | HTTP 2xx, but the response is not an OCPI response, is larger than [`maxBodyBytes`](configuration.md#maxbodybytes), lacks the object that OCPI requires, has a `Link` header that cannot be followed, or is one object of [another company](#ownership-of-objects-in-a-response) | `undefined` | What is wrong, with one of the [rules of a response](validation.md#rules-of-a-response) |
| `refused` | The HTTP status is not 2xx, or the OCPI status is not 1xxx | `undefined` | Empty |
| `unreachable` | No response after every attempt: a network or TLS error, or a timeout | `undefined` | Empty |

A result from a partner that responded also has these properties:

| Property | Description |
|---|---|
| `httpStatus` | The HTTP status of the response |
| `ocpiStatus` | The `status_code` of the response, or `undefined` if it has none |
| `message` | The `status_message` of the response, or `undefined` if it has none |
| `timestamp` | The `timestamp` of the response, or `undefined` if it has none or if your middleware responded itself |
| `headers` | The headers of the response |

An `unreachable` result has `message`, which says why there is no response, and `cause`, the error of the network or of the timeout. Its other properties are `undefined`. Your tokens are hidden in `message`, `headers`, `timestamp` and `cause`, if the partner repeats them. `data` and `page.next` are unchanged, because they are the partner's own.

```ts
const result = await party(acme).locations.getLocation({ location_id: "BLR-01" });
if (result.outcome === "refused") log.warn("refused", { http: result.httpStatus, ocpi: result.ocpiStatus, message: result.message });
```

The [`afterCall`](configuration.md#aftercall) hooks run only when the outcome is `valid` or `invalid`. A middleware that returns its own response, without `next`, gets the same outcome as the partner's response would.

## Calls by module and operation

A parameter with a question mark is optional. The last column is the `data` of a `valid` or `invalid` result: the OCPI object from the `data` of the response. A list has the objects of one page in `data`, and the page in `page`.

| Call | Parameters | Body | Result |
|---|---|---|---|
| `cdrs.listCdrs` | [A list's](#list-calls) | | `CDR[]`, one page |
| `cdrs.postCdr` | | `CDR` | The CDR's URL, or `undefined` |
| `cdrs.getCdr` | The CDR's URL | | `CDR` |
| `chargingprofiles.postChargingProfileResult` | The `response_url` | `ActiveChargingProfileResult`, `ChargingProfileResult` or `ClearProfileResult` | `undefined` |
| `chargingprofiles.putActiveChargingProfile` | `session_id` | `ActiveChargingProfile` | `undefined` |
| `chargingprofiles.getActiveChargingProfile` | `session_id`, `duration`, `response_url` | | `ChargingProfileResponse` |
| `chargingprofiles.putChargingProfile` | `session_id` | `SetChargingProfile` | `ChargingProfileResponse` |
| `chargingprofiles.deleteChargingProfile` | `session_id`, `response_url` | | `ChargingProfileResponse` |
| `commands.postCommandResult` | The `response_url` | `CommandResult` | `undefined` |
| `commands.sendCancelReservation` | | `CancelReservation` | `CommandResponse` |
| `commands.sendReserveNow` | | `ReserveNow` | `CommandResponse` |
| `commands.sendStartSession` | | `StartSession` | `CommandResponse` |
| `commands.sendStopSession` | | `StopSession` | `CommandResponse` |
| `commands.sendUnlockConnector` | | `UnlockConnector` | `CommandResponse` |
| `hubclientinfo.listClientInfos` | A list's | | `ClientInfo[]`, one page |
| `hubclientinfo.putClientInfo` | | `ClientInfo` | `undefined`. Only a hub of yours sends it |
| `locations.listLocations` | A list's | | `Location[]`, one page |
| `locations.getLocation` | `location_id` | | `Location` |
| `locations.getEvse` | `location_id`, `evse_uid` | | `EVSE` |
| `locations.getConnector` | `location_id`, `evse_uid`, `connector_id` | | `Connector` |
| `locations.putLocation` | | `Location` | `undefined` |
| `locations.patchLocation` | `location_id` | `LocationPatch` | `undefined` |
| `locations.putEvse` | `location_id` | `EVSE` | `undefined` |
| `locations.patchEvse` | `location_id`, `evse_uid` | `EVSEPatch` | `undefined` |
| `locations.putConnector` | `location_id`, `evse_uid` | `Connector` | `undefined` |
| `locations.patchConnector` | `location_id`, `evse_uid`, `connector_id` | `ConnectorPatch` | `undefined` |
| `sessions.listSessions` | A list's | | `Session[]`, one page |
| `sessions.putChargingPreferences` | `session_id` | `ChargingPreferences` | `ChargingPreferencesResponse` |
| `sessions.getSession` | `session_id` | | `Session` |
| `sessions.putSession` | | `Session` | `undefined` |
| `sessions.patchSession` | `session_id` | `SessionPatch` | `undefined` |
| `tariffs.listTariffs` | A list's | | `Tariff[]`, one page |
| `tariffs.getTariff` | `tariff_id` | | `Tariff` |
| `tariffs.putTariff` | | `Tariff` | `undefined` |
| `tariffs.deleteTariff` | `tariff_id` | | `undefined` |
| `tokens.listTokens` | A list's | | `Token[]`, one page |
| `tokens.authorizeToken` | `token_uid`, `type?` | `LocationReferences`, optional | `AuthorizationInfo` |
| `tokens.getToken` | `token_uid`, `type?` | | `Token` |
| `tokens.putToken` | | `Token` | `undefined` |
| `tokens.patchToken` | `token_uid`, `type?` | `TokenPatch` | `undefined` |

OCPI 2.3.0 has all calls above, and these:

| Call | Parameters | Body | Result |
|---|---|---|---|
| `bookings.listBookingLocations` | A list's, `timeslot_from?`, `timeslot_to?` | | `BookingLocation[]`, one page |
| `bookings.getBookingLocation` | `booking_location_id` | | `BookingLocation` |
| `bookings.getCalendar` | `booking_location_id`, `calendar_id` | | `Calendar` |
| `bookings.listBookings` | A list's | | `Booking[]`, one page |
| `bookings.postBooking` | | `BookingRequest` | `Booking` |
| `bookings.putBookingLocation` | | `BookingLocation` | `undefined` |
| `bookings.patchBookingLocation` | `booking_location_id` | `BookingLocationPatch` | `undefined` |
| `bookings.putCalendar` | `booking_location_id` | `Calendar` | `undefined` |
| `bookings.patchCalendar` | `booking_location_id`, `calendar_id` | `CalendarPatch` | `undefined` |
| `bookings.getBooking` | `booking_id` | | `Booking` |
| `bookings.putBooking` | | `Booking` | `undefined` |
| `bookings.patchBooking` | `booking_id` | `BookingPatch` | `undefined` |
| `payments.listTerminals` | A list's | | `Terminal[]`, one page |
| `payments.getTerminal` | `terminal_id` | | `Terminal` |
| `payments.putTerminal` | | `Terminal` | `undefined` |
| `payments.patchTerminal` | `terminal_id` | `TerminalPatch` | `undefined` |
| `payments.activateTerminal` | | `TerminalActivation` | `undefined` |
| `payments.deactivateTerminal` | `terminal_id` | | `undefined` |
| `payments.listFinancialAdviceConfirmations` | A list's | | `FinancialAdviceConfirmation[]`, one page |
| `payments.getFinancialAdviceConfirmation` | `financial_advice_confirmation_id` | | `FinancialAdviceConfirmation` |
| `payments.postTerminal` | | `Terminal` | `undefined` |
| `payments.postFinancialAdviceConfirmation` | | `FinancialAdviceConfirmation` | `undefined` |
| `invoicereconciliation.listInvoiceReconciliationRecords` | A list's | | `InvoiceReconciliationRecord[]`, one page |
| `invoicereconciliation.getInvoiceReconciliationRecord` | `id` | | `InvoiceReconciliationRecord` |
| `invoicereconciliation.postInvoiceReconciliationRecord` | | `InvoiceReconciliationRecord` | `undefined` |
| `invoicereconciliation.putInvoiceReconciliationRecord` | | `InvoiceReconciliationRecord` | `undefined` |
| `invoicereconciliation.deleteInvoiceReconciliationRecord` | `id` | | `undefined` |

[OCPI 2.2.1 modules](modules-2.2.1.md) and [OCPI 2.3.0 modules](modules-2.3.0.md) describe each operation, with its HTTP method and path.

## List calls

A list call reads one page. It takes these optional parameters. Its result has the objects of the page in `data`, and the page in `page`: a [`ListPage`](#listpage).

| Parameter | Type | Description |
|---|---|---|
| `date_from` | `DateTime` | Only objects that changed at this time or later |
| `date_to` | `DateTime` | Only objects that changed before this time |
| `limit` | Whole number | The most objects on a page: 20 if you set none. The partner can return fewer |
| `offset` | Whole number | The number of objects to skip |
| `next` | `string` | The page to read: `page.next` of the previous page. It already contains the filters |

```ts
let next: string | undefined;
do {
  const result = await party(acme).sessions.listSessions({ date_from: lastRun, next });
  if (result.outcome !== "valid" && result.outcome !== "invalid") throw new Error(`no sessions: ${result.outcome}`);
  for (const changed of result.data) await db.sessions.save(changed);
  next = result.page.next;
} while (next);
```

- **Issues of a page** each have `item`, the index in `data` of the object that the issue is in, and a `path` in that object. The outcome is `invalid` if any object in `data` has issues.
- **Every list ends.** A loop over `page.next` stops at the last page: a page without a `Link` header, or an empty page, even if it links one more. It also stops when the list is `unreadable`: a `Link` header that leads back to a page already read (`link_loop`), or more than 10,000 pages (`too_many_pages`).
- **Sessions** are the only list for which OCPI requires `date_from`, so `listSessions` requires it on the first page. Without it, the call throws `invalid_param` and sends nothing. To read every session, pass `DateTime.of("1970-01-01T00:00:00Z")`.
- **Each page is a separate call**, with its own retries, log line and correlation id. Set `correlationId` to use one id for all pages.

| Error or outcome | Cause |
|---|---|
| `invalid_param` | `next` is not a page of this list and this party. Nothing is sent |
| `unreadable` | The partner's `Link` header leads to a page that was already read, or is not a URL |
| `unreadable` | A hundred pages in a row contain no objects |

The [errors of every call](#errors-of-a-call) also apply. [Read a list](../guides/send-requests.md#read-a-list) shows how to keep a copy of a list up to date.

### ListPage

The `page` of a list's result, when the outcome is `valid` or `invalid`.

```ts
import type { Issue } from "@evpanda/ocpikit";

interface ListPage<T> {
  next: string | undefined;
  total: number | undefined;
  limit: number | undefined;
  rejected: { item: T; issues: Issue[] }[];
}
```

| Property | Description |
|---|---|
| `next` | The next page. Pass it to the same call, for the same party and identity. It is a string that you can store. `undefined` on the last page |
| `total` | The number of objects in the list, from the partner's `X-Total-Count` header. `undefined` if the header is missing |
| `limit` | The most objects that the partner returns on a page, from its `X-Limit` header. `undefined` if the header is missing |
| `rejected` | The objects of [another company](#ownership-of-objects-in-a-response), which the partner may not send. Each one unchanged, with its `issues`. They are not in `data`, their issues are not in the result's `issues`, and they do not change the outcome |

> **Note:** A page with no objects in `data` is not the end of a list. Only `next` being `undefined` marks the end.

## The side of a call

A call does not name the side of the module: the operation determines it. A few `GET` operations exist on both sides:

| Version | On both sides |
|---|---|
| 2.2.1 and 2.3.0 | `getLocation`, `getEvse`, `getConnector` |
| 2.3.0 only | `getBookingLocation`, `getCalendar`, `getTerminal`, `getFinancialAdviceConfirmation` |

For these, the role of the party determines the side. With the role `CPO`, you read the CPO's own location. With the role `EMSP`, you read the eMSP's copy of your location. Without a role, ocpikit uses the role that it finds the party in. If the party has both, the call throws `missing_party`. For another role, such as `HUB`, the call goes to the side that the partner lists. If it lists both, the call goes to the side that you do not implement. If the side is still unclear, the call throws `missing_party`.

> **Note:** A call checks only that the partner lists the endpoint. It does not check whether OCPI expects the call from your role.

## Invalid objects in a response

Your code receives the partner's response unchanged. An invalid object is not refused and not changed, because the partner has already processed the request. The outcome is `invalid`, and `issues` lists what is wrong. A field that the type requires can therefore be missing.

> **Note:** `data` keeps the full OCPI type, but the fields that its issues name may be missing or wrong. Read `issues` before you rely on them.

- **The [`object.flagged`](events.md#objectflagged) event** contains the issues of every invalid response.
- **[`ocpi.validate`](types.md#validate)** lists the issues of an object that you have stored.

Two kinds of responses cannot be used, and the outcome is `unreadable`: a response without the object that OCPI requires, and a response with one object of another company.

## Ownership of objects in a response

A partner may send you only its own objects, in a response as in a request. When you read from the sender side, such as the locations of a CPO, each object must belong to one of the partner's parties, in a role that owns such objects. A hub may send the objects of any party, except your own and those of parties that you are connected to through another platform.

Any other object receives an issue with the rule `owner`, and so does an object whose `country_code` or `party_id` is not text. A list returns these objects in `page.rejected`, and a call for one object has the outcome `unreadable`. Otherwise, one partner could replace the locations or CDRs of another company in your database.

## The sender of a call

A call is sent by the identity that the platform is connected to. The `OCPI-from` headers, which name the party that sends a request, contain this identity, and it is the owner in the URL. If your object names another owner, the call throws `foreign_party`, and nothing is sent.

A hub of yours can also send a call as a party that the platform reaches through it, with the `fromParty` option, as when it forwards a request. The object must then belong to that party. A call from the hub itself may send the object of any party that the platform reaches, as a Broadcast Push does: the URL contains the owner of the object. A `ClientInfo` belongs to the party that it describes. See [Act as a hub](../guides/hub.md).

## The recipient of a call

The `OCPI-to` headers of a call, which name the party that receives it, contain the party that you passed to `party(...)`. For a hub, there are several cases:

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

What the partner does is the [outcome](#the-result-of-a-call) of a call. A call throws only if nothing was sent, or if your own code failed. It then throws an [`OcpikitError`](errors.md#ocpikiterror) with one of these codes:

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
| `foreign_party` | `fromParty` is not your identity or, for a hub, a party that the platform reaches through it |
| `foreign_party` | `putClientInfo` sends the ClientInfo of a party that the platform does not reach through your hub |
| `missing_param` | A path parameter is missing or `""` |
| `invalid_param` | A path parameter is `"."` or `".."`, which a URL cannot contain |
| `invalid_param` | An option is unknown or has an invalid value, such as a `signal` that is not an `AbortSignal`, or a `toParty` or `fromParty` without a `country_code` or `party_id` |
| `invalid_param` | `putClientInfo` was called by a company that is not a hub |
| `invalid_config` | A call of a hub needs `listConnectedClients`, and the registry has none |
| `invalid_param` | The parameters are not one object, or a call that sends an object received none |
| `invalid_param` | An id in the parameters differs from the same id in the object, such as a `location_id` of `"A"` with an object whose `id` is `"B"` |
| `invalid_param` | The first argument of `getCdr`, `postCommandResult` or `postChargingProfileResult` is not a complete URL |
| `invalid_object` | Your object is invalid, and nothing was sent |
| `unsafe_url` | The URL is not allowed under [`httpsOnly`](configuration.md#httpsonly) |
| `invalid_middleware` | Your middleware returned no response, or called `next` twice |
| `validator_failed` | One of your validators threw, or returned something other than issues, for your object or for the response. See [When a validator fails](validation.md#when-a-validator-fails) |

`invalid_object` always concerns your own object, and depends on the client's [`blockInvalidRequests`](configuration.md#blockinvalidrequests-client). Errors that your hooks, middleware or registry throw reach you unchanged, and so does the reason of your `signal`. A call whose `signal` is already aborted throws at once, before any hook or middleware runs. A call never throws a [`PlatformError`](errors.md#platformerror): only the server's own requests do, such as a registration. [Errors and error codes](errors.md) lists every code and class.
