# Errors and error codes

This page lists the error classes, every error code with its cause, and the status codes that ocpikit returns to partners. An error that your handler throws reaches the partner as an OCPI response with a status code, and a call returns a refusal or a failure of the partner in its result instead of throwing. To resolve a specific error, see [Troubleshooting](../troubleshooting.md).

## Error classes

Every error that ocpikit throws is an `OcpikitError` with a `code`, except the [JavaScript errors](#javascript-errors) below. Two kinds of errors have their own class, because they have more fields. You identify every other error by its code.

| Class | `code` | Description |
|---|---|---|
| [`OcpikitError`](#ocpikiterror) | Any [`ErrorCode`](#error-codes) | Every error that ocpikit throws |
| [`OcpiError`](#ocpierror) | `ocpi_error` | An OCPI error for the partner. Your handler, server hook or server middleware throws it |
| [`PlatformError`](#platformerror) | `platform_error` | The partner returned an error, or did not respond, to a request that the server sends itself, such as a registration |

`OcpiError` and `PlatformError` extend `OcpikitError`, which extends `Error`, so you can tell them apart with `instanceof`. Import all three from `@evpanda/ocpikit`.

A call to a party does not throw for what the partner does: it returns a [`ClientResult`](types.md#clientresult), whose `outcome` says whether the partner refused the request or did not respond. A call throws only if nothing was sent, or if your own code failed, such as a validator, a hook or a middleware. See [Errors of a call](client.md#errors-of-a-call). To decide whether to send a request again, see [Decide whether to retry](../guides/send-requests.md#decide-whether-to-retry).

```ts
try {
  const result = await party(volt).cdrs.postCdr(cdr);
  if (result.outcome === "refused") log.warn("the CDR was refused", { httpStatus: result.httpStatus, ocpiStatus: result.ocpiStatus });
} catch (err) {
  if (err instanceof OcpikitError && err.code === "invalid_object") log.error(err.issues);
  else throw err;
}
```

### OcpikitError

```ts
import type { ErrorCode, Issue } from "@evpanda/ocpikit";

declare class OcpikitError extends Error {
  constructor(code: ErrorCode, message: string, options?: { cause?: unknown; issues?: Issue[] });
  readonly code: ErrorCode;
  readonly issues: Issue[];
}
```

| Field | Type | Description |
|---|---|---|
| `name` | `string` | `"OcpikitError"`, or the name of the subclass |
| `code` | `ErrorCode` | The [error code](#error-codes), for your error handling |
| `issues` | `Issue[]` | The [issues](validation.md#issue) of an object: of your object for `invalid_object`, and of the partner's object for a `PlatformError`. Empty otherwise |
| `message` | `string` | A description of the error |
| `cause` | `unknown` | The underlying error, if there is one |

### OcpiError

```ts
import { type ClientResult, OcpikitError } from "@evpanda/ocpikit";

declare class OcpiError extends OcpikitError {
  constructor(ocpiStatus: number, message: string, httpStatus?: number);
  readonly ocpiStatus: number;
  readonly httpStatus: number;
  static invalid(message?: string): OcpiError;
  static notFound(message?: string): OcpiError;
  static notEnoughInformation(message?: string): OcpiError;
  static forwarded(result: ClientResult<unknown, unknown>): OcpiError;
}
```

Throw it in your handler, server hook or server middleware to send an OCPI error to the partner: an OCPI status code and a message. Its `code` is `ocpi_error`. See [Return an error](../guides/handlers.md#return-an-error).

```ts
throw new OcpiError(2001, "evse_uid is not one of this location's EVSEs");
```

| Field | Type | Description |
|---|---|---|
| `ocpiStatus` | `number` | The OCPI status code, sent as `status_code` |
| `httpStatus` | `number` | The HTTP status of the response. 200 by default |
| `message` | `string` | The `status_message` of the response, which the partner receives |

The default HTTP status is 200, because OCPI reports the result of a request in its own status code. The HTTP status can be 200, or 400 to 599. Any other value throws a `RangeError`.

Three helpers create the common errors, each with an optional message:

| Helper | OCPI status | HTTP status | Default message |
|---|---|---|---|
| `OcpiError.invalid()` | 2001 | 200 | `Invalid or missing parameters` |
| `OcpiError.notFound()` | 2000, sent as 2003 in Locations and Commands, and 2004 in Tokens | 404, or 200 in Commands | `Not found` |
| `OcpiError.notEnoughInformation()` | 2002 | 200 | `Not enough information` |

For a hub of yours, `OcpiError.forwarded(result)` is the error for a request that it forwarded, from the result of the call that did not succeed. It passes on the party's own status from 2000 to 4999 with its message, and HTTP 404 when the party answered so. What went wrong on the way has OCPI's hub codes: 4003 when the party did not answer or refused the hub's token, 4002 when it did not answer in time, and 4000 for any other answer that cannot be used. A result that was read throws a `TypeError`: return its data. See [Forward a request](../guides/hub.md#forward-a-request).

> **Note:** ocpikit throws an `OcpiError` to your code in one case: `acceptInvite` and `updateCredentials` throw one with `ocpiStatus` 3002 if the partner does not support your `ocpiVersion`.

### PlatformError

```ts
import type { Issue } from "@evpanda/ocpikit";
import { OcpikitError } from "@evpanda/ocpikit";

declare class PlatformError extends OcpikitError {
  constructor(
    called: { platformId: string; url: string },
    httpStatus: number | undefined,
    ocpiStatus: number | undefined,
    message: string,
    options?: { cause?: unknown; issues?: Issue[] | undefined },
  );
  readonly platformId: string;
  readonly answered: boolean;
  readonly httpStatus: number | undefined;
  readonly ocpiStatus: number | undefined;
}
```

Thrown by the server methods that send requests, if the partner returned an error or did not respond: [`acceptInvite`](server.md#acceptinvite), [`updateCredentials`](server.md#updatecredentials), [`unregister`](server.md#unregister) and [`syncParties`](server.md#syncparties). Its `code` is `platform_error`. A call to a party never throws it: it returns the same cases as [outcomes](client.md#the-result-of-a-call). See [Handle errors](../guides/send-requests.md#handle-errors).

```ts
try {
  await server.updateCredentials(platformId);
} catch (err) {
  if (err instanceof PlatformError) log.warn(err.message, { httpStatus: err.httpStatus, ocpiStatus: err.ocpiStatus, issues: err.issues });
  else throw err;
}
```

| Field | Type | Description |
|---|---|---|
| `platformId` | `string` | The id of the partner's platform in your registry |
| `answered` | `boolean` | Whether the partner responded. `false` if it could not be reached or was too slow |
| `httpStatus` | `number` or `undefined` | The HTTP status of the response. `undefined` if there was no response |
| `ocpiStatus` | `number` or `undefined` | The OCPI status code, if the response was in OCPI's format |
| `cause` | `unknown` | The network error or the timeout, if there was no response. A token in it is replaced by `[token]` |

> **Note:** If `answered` is `false`, you cannot know whether the partner processed the request.

The message starts with the host of the URL, with its port if the URL has one. It contains the partner's status message, never the body. A token in the message is replaced by `[token]`.

| Situation | `answered` | `ocpiStatus` | Message |
|---|---|---|---|
| The partner returned an OCPI error | `true` | Its status code | `cpo.example.com answered 2003: Unknown location`, with its status message |
| The partner returned an HTTP error without an OCPI response | `true` | `undefined` | `cpo.example.com answered HTTP 502: the response is not an OCPI envelope` |
| The partner returned a success that is not an OCPI response, such as an HTML page | `true` | `undefined` | `cpo.example.com answered HTTP 200: the response is not an OCPI envelope` |
| The partner answered with a redirect, which is followed only for a `GET` when `httpsOnly` is `false` | `true` | `undefined` | `cpo.example.com answered HTTP 302: a redirect is not followed` |
| The partner returned invalid credentials | `true` | 1000 | `cpo.example.com answered 1000: Credentials is not valid: token: is required`, and `issues` contains the issues |
| The response to the list of a hub's parties contains no list | `true` | 1000 | `cpo.example.com answered 1000: a list response must carry a list, not object` |
| The `Link` header of a list contains no URL | `true` | 1000 | `cpo.example.com answered 1000: the next page in the Link header is not a URL` |
| The `Link` header leads to a page that was already read | `true` | 1000 | `cpo.example.com answered 1000: the next page in the Link header was already read` |
| The response is larger than `maxBodyBytes` | `true` | `undefined` | `cpo.example.com answered HTTP 200: the response is larger than 5242880 bytes` |
| The response has more than 20 levels of nesting | `true` | `undefined` | `cpo.example.com answered HTTP 200: the response nests more than 20 levels deep` |
| The partner's versions or version details are not usable, during a registration | `true` | 1000 | `cpo.example.com answered 1000: the versions answer carries no list` |
| The partner could not be reached | `false` | `undefined` | `cpo.example.com did not answer: GET https://cpo.example.com/ocpi/2.2.1/locations/LOC1: fetch failed: getaddrinfo ENOTFOUND cpo.example.com` |
| The partner did not respond within `timeoutMs` | `false` | `undefined` | `cpo.example.com did not answer: GET https://cpo.example.com/ocpi/2.2.1/locations/LOC1: no answer within 30000 ms` |

A request succeeds if the partner returns HTTP 2xx with an OCPI status from 1000 to 1999. Any other response throws a `PlatformError`.

A hub can return one of OCPI's hub status codes, 4000 to 4003, in `ocpiStatus`. See [OCPI status codes](#ocpi-status-codes).

## Error codes

Every value of `ErrorCode`, the type of the `code` of an error.

| `code` | Meaning | Thrown by |
|---|---|---|
| `ocpi_error` | An `OcpiError`: an OCPI error for the partner | Your handler, server hooks and server middleware. Also `acceptInvite` and `updateCredentials`, if there is no common version |
| `platform_error` | A `PlatformError`: the partner returned an error, or did not respond | `acceptInvite`, `updateCredentials`, `unregister`, `syncParties` |
| `invalid_object` | Your object is invalid and was not sent, or the input of `ocpi.calculateCost` is invalid. `issues` lists the problems | A call, `ocpi.calculateCost` |
| `invalid_result` | The result of a handler, or of an `afterHandle` hook, cannot be sent | The server, while it handles a request. See [invalid_result](#invalid_result) |
| `invalid_config` | A setting, handler, validator or hook is invalid | `createOcpiClient`, `createOcpiServer`, [`only` and `onlyCalls`](types.md#only-and-onlycalls) |
| `invalid_identities` | Your `identities` function returned an invalid list | Every method that needs an identity: a call, `createInvite`, `acceptInvite`, `updateCredentials`, `syncParties` |
| `invalid_middleware` | A middleware returned no response, or called `next` twice | A call. On the server, the partner receives OCPI status 3000 |
| `missing_identity` | The identity is missing, and you have more than one | `party`, `createInvite`, `acceptInvite` |
| `unknown_identity` | The identity is not one of yours | A call, `createInvite`, `acceptInvite`, `updateCredentials`, `syncParties` |
| `unknown_party` | No platform of your identity has this party | A call |
| `unknown_platform` | The registry has no platform with that id | `syncParties` |
| `not_registered` | The platform is `PENDING`. For `updateCredentials`, `unregister` and `syncParties`, also if it is `SUSPENDED`. For the first two, also if no platform has the id | A call, `updateCredentials`, `unregister`, `syncParties` |
| `version_mismatch` | The platform is registered with the other OCPI version | A call, `syncParties` |
| `no_endpoint` | The platform has no endpoint for the call, or you have no handler that could receive a result | A call, `acceptInvite`, `updateCredentials`, `syncParties`, `responseUrl` |
| `missing_party` | The role of the party is needed: it was found in several roles, on different platforms, or the side of a `GET` that exists on both sides is unclear | A call |
| `missing_param` | A path parameter is missing or empty | A call, `responseUrl` |
| `invalid_param` | An argument is invalid. See [invalid_param](#invalid_param) | `party`, `on`, a call, `createInvite`, `acceptInvite`, `responseUrl`, `syncParties` |
| `foreign_party` | An owner is not your identity, `fromParty` is not a party that you may send as, or `toParty` is not one of the platform's parties | A call |
| `party_taken` | A party of the partner is already connected to the same identity through another platform | `acceptInvite` |
| `unsafe_url` | A URL is not allowed under `httpsOnly` | A call, `acceptInvite`, `updateCredentials`, `unregister`, `syncParties` |
| `validator_failed` | One of your validators threw, or returned something other than issues | Every place where the object is validated |

"A call" is any call of [`party`](client.md#party), including list calls.

[Server API](server.md) and [Client API](client.md) list the codes of each method. [Configuration errors](configuration.md#configuration-errors) lists the messages of `invalid_config`, and [When a validator fails](validation.md#when-a-validator-fails) describes `validator_failed`.

### invalid_param

An argument of a method is invalid. The message names it.

| Cause | Message |
|---|---|
| A party has no `country_code` or `party_id`, or an empty role | `a party is named by { country_code, party_id }, and its role if you give one` |
| The role of a party does not exist in OCPI | `a party's role is one of CPO, EMSP, HUB, NAP, NSP, OTHER, SCSP, and not MSP` |
| An invite has no URL or no token | `an invite is { versionsUrl, token }: the platform's versions URL, and the token it gave you` |
| The event passed to `on` does not exist | `there is no event platform.register` |
| An id in the path is `.` or `..` | `getLocation: the path parameter location_id cannot be ..: a URL cannot carry it` |
| `next` is not a page of the list | `listLocations: next is not a page of this list; give page.next as the same call on the same party returned it` |
| The counts in `next` were changed | `listLocations: next was changed; give page.next as the same call on the same party returned it` |
| The last argument is not a `CallOptions` object | `putToken: its last argument is its options (correlationId, toParty, signal, timeoutMs), and this is something else` |
| The parameters of a call are not one object | `getLocation: its parameters are one object, such as { location_id }` |
| A call that sends an object received none | `putLocation: it sends Location, and none was given` |
| `getCdr` received something other than a complete URL, such as the id of the CDR | `getCdr takes the URL the platform gave for the CDR: what postCdr answered` |
| A result call received something other than a complete URL | `postCommandResult takes the response_url the platform gave with its request` |
| An id of the object differs from the parameters | `patchToken: the object's uid is not the token_uid given` |
| A correlation id is not 1 to 255 printable ASCII characters | `postCdr: correlationId must be 1 to 255 printable ASCII characters` |
| `timeoutMs` is outside its limits | `postCdr: timeoutMs must be a whole number of milliseconds, 1 to 2147483647` |
| `syncParties` received a platform that is not a hub | `platform <id> is not a hub: its parties are those of its credentials` |

These arguments are also refused with `invalid_param`, and the message names the argument: an invite whose `versionsUrl` is not a URL, an `identity` option of `party`, `createInvite` or `acceptInvite` without a `country_code` or `party_id`, a `toParty` option without them, and a `signal` option that is not an `AbortSignal`.

### invalid_result

Thrown while the server handles a request, if the result of your handler cannot be sent:

| Cause | Message |
|---|---|
| A list handler does not return `{ items, total }` | `listLocations must return { items, total }, a list and a number` |
| The handler returns nothing, `undefined` or `null`, where OCPI requires an object | `getLocation returned nothing; for an object you do not have, throw OcpiError.notFound()` |
| The handler returns an object of another identity than `req.toParty` | `listSessions returned an object of NL-XYZ, and this platform is connected to NL-EXA: answer with req.toParty's` |
| A receiver's `GET` handler returns an object of another party than the one in the URL or, where the URL names none, than the partner's parties | `getCdr returned an object of NL-BBB, which did not ask for it: look it up by its owner too` |
| The handler returns an invalid object, and `blockInvalidResponses` is `true` | `getLocation returned an invalid object: ...`, with the first ten issues |

A list handler that returns more items than `req.query.limit`, or a `total` that is not a whole number of 0 or more, is refused in the same way.

The last three checks run after your `afterHandle` hooks, so they also apply to data that a hook has replaced. A hook that breaks the response is also refused:

| Cause | Message |
|---|---|
| A hook removed the object | `an afterHandle hook left the answer to getLocation without its object` |
| A hook removed the list | `an afterHandle hook left the answer to listLocations without its list` |
| A hook replaced the headers object | `an afterHandle hook replaced the headers of the answer to getLocation: set them with headers.set()` |

Your code does not receive this error. The server sends OCPI status 3000 to the partner, writes the error to the console as `ocpikit: handler failed`, and emits a `handler.failed` event with the message. Server middleware receives the 3000 response from `next()`.

## JavaScript errors

These mistakes in your code throw a standard JavaScript error immediately, not an `OcpikitError`.

| Error | Thrown by | Cause |
|---|---|---|
| `RangeError` | `Decimal.of` | The text or the number is not a JSON number: `not a JSON number: abc` |
| `RangeError` | `new OcpiError` | The HTTP status is not 200, and not 400 to 599 |
| `Error` | `ocpi.validate`, `ocpi.decode` | The version has no object of that name: `OCPI 2.2.1 has no object Nope` |
| `SyntaxError` | `ocpi.decode` | The text is not JSON |
| `TypeError` | `evseId`, `contractId` | An option does not match its format. The message names the option. See [Errors](ids.md#errors) |
| `TypeError` | `ocpi.calculateCost` | The input is not an object, `timeZone` or `decimals` is invalid, or `tariffs` or `periods` is not a list. See [Errors](pricing.md#errors) |

## Responses to errors

In OCPI, the response to a readable request has HTTP status 200, and its `status_code` contains the result. A few responses have another HTTP status, as the tables below show. These are the responses of the server itself:

| OCPI status | HTTP status | Cause |
|---|---|---|
| 1000 | 200 | Success. Also a command that you set to `notImplemented`, with the result `NOT_SUPPORTED` |
| 2000 | 404 | The method and path are not an operation of the server, or not one that this platform may use |
| 2000 | 404 | A hub requests the Hub Client Info of a party that is not in the registry, and you have no `hubclientinfo` handler |
| 2000 | 401 | The token is unknown or missing, is valid only for registration, or belongs to a platform that is registered with the other OCPI version |
| 2000 | 401 | The platform is connected to an identity that is no longer in your `identities`. It can still delete its credentials |
| 2000 | 405 | Credentials: a `POST` from a registered platform, or a `PUT` or `DELETE` from a platform that is not registered |
| 2000 | 501 | A method that you set to `notImplemented`, other than a command or `putChargingPreferences` |
| 2000 | 200 | Credentials: a later request replaced this one |
| 2000 | 200 | Credentials or Hub Client Info: a party is already connected to the same identity through another platform |
| 2001 | 200 | The body is invalid, or its `id` or owner differs from the URL |
| 2001 | 200 | Tokens: the `type` of a `PUT` or `PATCH` body differs from the `type` query, which is `RFID` if the URL has none |
| 2001 | 200 | A query parameter is missing or invalid |
| 2001 | 200 | The routing headers name a party that is not the platform's, or an identity that the platform is not connected to |
| 2001 | 200 | A hub's `OCPI-from` headers are not a valid country code and party id |
| 2001 | 200 | The owner in the body is not a party of the platform |
| 2001 | 400 | The body is missing, is not JSON, or is incomplete. Or a part of the URL cannot be decoded |
| 2001 | 404 | The owner in the URL is not a party of the platform |
| 2001 | 404 | `putChargingPreferences`, if you set it to `notImplemented` |
| 2001 | 413 | The body is larger than `maxBodyBytes`, or has more than 20 levels of nesting |
| 3000 | 200 | Your handler, a hook or a middleware threw an error that is not an `OcpiError` |
| 3000 | 200 | The result of your handler, or of an `afterHandle` hook, cannot be sent |
| 3000 | 200 | One of your validators failed |
| 3000 | 200 | Your `identities` function threw or returned an invalid list, or the platform's parties could not be read from the registry |
| 3000 | 500 | Your platform registry, or your `authentication`, failed during the token lookup |
| 3001 | 200 | Credentials: the partner's versions or version details could not be read |
| 3002 | 200 | Credentials: the partner does not support your `ocpiVersion` |
| 3003 | 200 | Credentials: the partner's version details have no Credentials endpoint |
| 4001 | 200 | For a hub of yours: `OCPI-to` names a party that the platform does not reach, or not in a role on that side |

These are the responses when your handler, server hook or server middleware throws an `OcpiError`:

| OCPI status | HTTP status | Cause |
|---|---|---|
| The error's `ocpiStatus` | The error's `httpStatus` | Any `OcpiError` |
| 2003 | 404 | `OcpiError.notFound()` in Locations |
| 2004 | 404 | `OcpiError.notFound()` in Tokens |
| 2003 | 200 | `OcpiError.notFound()` in `sendStartSession`, `sendReserveNow` and `sendUnlockConnector`: the location is unknown. `data` is `{ result: "REJECTED", timeout: 0 }`, as OCPI shows it |
| 2000 | 404 | `OcpiError.notFound()` in every other module and command |

The message of a 3000 response is `Internal error`. The cause is in your log and in the `handler.failed` event, and is never sent to the partner.

[`toNodeHandler`](server.md#tonodehandler) has four plain-text responses of its own, for requests that do not reach the server.

## OCPI status codes

The codes that OCPI defines in its [Status Codes chapter](https://github.com/ocpi/ocpi/blob/release-2.2.1-bugfixes/status_codes.asciidoc). The code that a partner returned is the `ocpiStatus` of a `PlatformError`.

| Code | Meaning | Sent by ocpikit |
|---|---|---|
| 1000 | Success | Yes |
| 2000 | Generic client error | Yes |
| 2001 | Invalid or missing parameters | Yes |
| 2002 | Not enough information | Only if your code throws it |
| 2003 | Unknown Location | For `OcpiError.notFound()` in Locations |
| 2004 | Unknown Token | For `OcpiError.notFound()` in Tokens |
| 3000 | Generic server error | Yes |
| 3001 | Unable to use the client's API | Yes, for Credentials |
| 3002 | Unsupported version | Yes, for Credentials |
| 3003 | No matching endpoints, or expected endpoints missing | Yes, for Credentials |
| 4000 | Generic hub error | With `OcpiError.forwarded` |
| 4001 | Unknown receiver: the hub does not know the recipient of a request | Yes, for a hub of yours |
| 4002 | Timeout on a forwarded request: the recipient did not respond to the hub in time | With `OcpiError.forwarded` |
| 4003 | Connection problem: the recipient is not connected to the hub | With `OcpiError.forwarded` |

ocpikit sends one 4xxx code itself: 4001, for a hub of yours, when `OCPI-to` names a party that the platform does not reach. The others come from your hub's handlers, with [`OcpiError.forwarded`](#ocpierror). A call through a hub can receive any of them.
