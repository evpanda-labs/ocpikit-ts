# Events

This page lists every event that the server and the client emit, with its fields. ocpikit emits an event when a request is refused before your handler, when a handler fails, when an object is invalid, when a `GET` is retried, and when a registration changes or fails. A listener on the server and one on the client follow every partner, with no code in your handlers. Add a listener with [`on`](#on), on the object that emits the event. For an introduction, see [Monitor events](../guides/production.md#monitor-events).

## Every event

| Event | When |
|---|---|
| [`request.refused`](#requestrefused) | A request from a partner was refused before it reached a handler |
| [`handler.failed`](#handlerfailed) | A handler, server hook or server middleware threw an unexpected error |
| [`object.flagged`](#objectflagged) | An object that you sent or received is invalid |
| [`call.retried`](#callretried) | A `GET` request is retried |
| [`platform.invited`](#platforminvited) | `createInvite` created an invite |
| [`platform.registered`](#platformregistered) | A registration is complete |
| [`platform.updated`](#platformupdated) | The credentials were renewed |
| [`platform.unregistered`](#platformunregistered) | One side ended the connection |
| [`handshake.failed`](#handshakefailed) | A registration or a renewal failed |
| [`party.refused`](#partyrefused) | A party was skipped, because another platform has it |

There is no event for each request: use [middleware](request.md#middleware) to see every request and its response.

An event, as a listener receives it:

```json
{
  "type": "request.refused",
  "version": "2.2.1",
  "module": "locations",
  "side": "receiver",
  "operation": "getLocation",
  "platformId": "0b7e2f4c-5a1d-4c3e-9f27-6d1a8c2b4e90",
  "method": "GET",
  "path": "/ocpi/2.2.1/locations/DE/XYZ/LOC1",
  "httpStatus": 404,
  "reason": "not_owner",
  "message": "DE-XYZ is not a party of the calling platform with the role CPO",
  "time": "2026-12-22T14:11:01.023Z"
}
```

## on

```ts
import type { EventOf, EventType, Listener, OcpiEvent } from "@evpanda/ocpikit";

declare function on<T extends EventType>(type: T, listener: Listener<EventOf<T>>): () => void;
declare function on(type: "*", listener: Listener<OcpiEvent>): () => void;
```

Adds a listener for one type of event, or for every event with `"*"`. Returns a function that removes the listener. The server and the client have separate listeners:

| Method | Events |
|---|---|
| `server.on` | Every event about a request that you receive, a registration, or a request that the server sends itself, such as reading the parties behind a hub |
| `client.on` | `object.flagged` and `call.retried`, for the calls that you make with `client.party` |

```ts
const off = server.on("request.refused", (event) => log.warn(event.reason, event.message));
off();
```

## Common fields

Every event has `type` and `time`. The other fields describe what the event is about, and are set where they apply. Without `type`, they form the type `About`.

| Field | Type | Description |
|---|---|---|
| `type` | `string` | The name of the event, such as `"platform.registered"` |
| `time` | `string` | When it happened, as an ISO timestamp in UTC |
| `version` | `VersionNumber`, optional | The OCPI version |
| `platformId` | `string`, optional | The id of the platform in the registry |
| `party` | `{ country_code, party_id }`, optional | The party concerned |
| `module` | `string`, optional | The ModuleID, such as `locations` |
| `side` | `"sender"` or `"receiver"`, optional | The side of the module: yours for a request that you receive, the partner's for a call that you make |
| `operation` | `string`, optional | The name of the operation, such as `putLocation` |

Events contain ids and results, never tokens or bodies.

## How listeners are called

- **When:** as soon as the event happens. The listeners of the event's type run first, in the order in which you added them, and then those of `"*"`.
- **Not awaited:** ocpikit does not wait for a listener, so slow work does not delay a request or a call.
- **A copy each:** every listener receives its own copy of the event. A change by one listener reaches no other listener, and never the request, the call or your handler.
- **Errors:** if a listener throws, or its promise rejects, the request or the call is not affected. ocpikit writes the error to the console as `ocpikit: an event listener failed`, with the event's type.
- **No listener:** if no listener exists for an event, the event is not created.

Listeners can only observe. To change a response or refuse a request, use [middleware](request.md#middleware) or [hooks](request.md#hooks).

## Event types

```ts
import type { OcpiEvent } from "@evpanda/ocpikit";

type EventType = OcpiEvent["type"];
type EventOf<T extends EventType> = Extract<OcpiEvent, { type: T }>;
type Listener<E = OcpiEvent> = (event: E) => void | Promise<void>;
```

| Type | Description |
|---|---|
| `OcpiEvent` | Every event, as a union that `type` distinguishes |
| `EventType` | The name of an event, such as `"platform.registered"` |
| `EventOf` | The event with one name: `EventOf<"object.flagged">` |
| `Listener` | A function that receives an event, and returns nothing or a promise |
| `About` | The [common fields](#common-fields), without `type` |
| `RefusedReason` | The `reason` of a `request.refused` event |

A listener for one type receives the event with its exact type. A listener for `"*"` receives an `OcpiEvent`, and can check `type`.

```ts
client.on("object.flagged", (event) => log.warn(event.platformId, event.object, event.issues));
server.on("*", (event) => metrics.count(event.type));
client.on("*", (event) => metrics.count(event.type));
```

## Requests and calls

### request.refused

A request from a partner was refused before it reached a handler. A request causes at most one such event. A request that your handler or an `afterHandle` hook refuses with an `OcpiError` causes none.

| Field | Type | Description |
|---|---|---|
| `method` | `string` | The HTTP method |
| `path` | `string` | The path of the URL |
| `httpStatus` | `number` | The HTTP status of the response |
| `reason` | `RefusedReason` | One of five reasons. See [RefusedReason](#refusedreason) |
| `message` | `string` | The status message that the partner received |

It also has `version`, `module`, `side` and `operation` if the URL is a known operation, and `platformId` if the token is known.

### RefusedReason

| `reason` | Cause | HTTP status |
|---|---|---|
| `unknown_endpoint` | The method and path are not an operation of the server | 404 |
| `unknown_endpoint` | The identity of the platform has no role on that side of the module | 404 |
| `unknown_endpoint` | Hub Client Info from a platform that is not a hub, and you have no handler for it | 404 |
| `unknown_token` | The token is missing, or does not belong to a `PENDING` or `REGISTERED` platform | 401 |
| `unknown_token` | Your [`authentication`](configuration.md#authentication) threw an `OcpiError` | The error's HTTP status |
| `not_registered` | A token that is valid only for registration was used for something other than the versions and sending credentials | 401, or 405 for a `PUT` or `DELETE` of credentials |
| `not_registered` | The platform is registered with the other OCPI version | 401 |
| `not_registered` | The platform is connected to an identity that is no longer in your `identities`, and the request does not delete its credentials | 401 |
| `not_owner` | The object belongs to a party that the platform does not have, or not in that role | 404 if the URL names the party, 200 if the body does |
| `not_owner` | A hub acts for a party that another of your platforms has | 404 if the URL names the party, 200 otherwise |
| `invalid_request` | A registered platform sends its credentials with `POST` again | 405 |
| `invalid_request` | The body is missing, is not JSON, is too large or is invalid | 400, 413 or 200 |
| `invalid_request` | The partner did not send the complete body | 400 |
| `invalid_request` | A query parameter is missing or invalid | 200 |
| `invalid_request` | The routing headers name a party that is not the platform's, or an identity that the platform is not connected to | 200 |
| `invalid_request` | A hub's `OCPI-from` headers are not a valid country code and party id | 200 |
| `invalid_request` | The `id` or the owner in the body differs from the URL, or the `type` of a token differs from the `type` query | 200 |
| `invalid_request` | A part of the URL cannot be decoded | 400 |
| `invalid_request` | Your middleware or a `beforeHandle` hook threw an `OcpiError` before the handler ran | The error's HTTP status |

[Troubleshooting](../troubleshooting.md) has the message and the solution for each cause.

### handler.failed

An error that is not an `OcpiError` was thrown while a request was handled. The partner receives OCPI status 3000, and ocpikit writes the error to the console as `ocpikit: handler failed`.

| Field | Type | Description |
|---|---|---|
| `error` | `string` | The message of the error |

It also has `version`, `module`, `side`, `operation` and `platformId`.

The causes are:

- an error in your handler, server hooks or server middleware;
- a result of a handler, or of an `afterHandle` hook, that is refused with `invalid_result`;
- a validator of yours that failed, with `validator_failed`.

### object.flagged

An object is invalid. The event is emitted whether the object is then refused or not. For a response to a call, the call's [result](client.md#the-result-of-a-call) has the same issues: the event collects them in one place, for every call.

| Field | Type | Description |
|---|---|---|
| `direction` | `"incoming"` or `"outgoing"` | The sender of the object: the partner, or you |
| `object` | `string` | The name of the object, such as `Location`. The name of the operation if the body can be one of several objects |
| `issues` | `Issue[]` | Every [issue](validation.md#issue) |

It also has `version`, `module`, `side`, `operation` and `platformId`, and for a call the `party` that receives it.

| `direction` | Where the object was |
|---|---|
| `"incoming"` | In the body of a request from a partner |
| `"incoming"` | In the partner's response to a call |
| `"incoming"` | In a page of a list. One event for each page: each path starts with the position of the item on the page as the partner sent it, as in `[3].evses[0].status`. The objects of another company are counted, so the position can differ from the `item` of the result's issues, which counts only the objects in `data` |
| `"outgoing"` | In the body of a call that you make |
| `"outgoing"` | In the result of your handler, after your `afterHandle` hooks |

### call.retried

A `GET` request is retried after a network error, a timeout, HTTP 429 or HTTP 5xx. The event is emitted before the delay, once for each failed attempt that another attempt follows. See [`retry`](configuration.md#retry).

| Field | Type | Description |
|---|---|---|
| `method` | `string` | The HTTP method, `GET` |
| `url` | `string` | The URL |
| `attempt` | `number` | The number of the failed attempt, starting at 1 |
| `reason` | `string` | The reason: `HTTP 503`, or the message of the error |

It also has `platformId`.

## Registration

### platform.invited

[`createInvite`](server.md#createinvite) created an invite, and the platform was saved as `PENDING`.

It has `platformId`, and no fields of its own.

### platform.registered

A registration is complete, and the platform is `REGISTERED`.

| Field | Type | Description |
|---|---|---|
| `direction` | `"outgoing"` or `"incoming"` | Who started it: you with `acceptInvite`, or the partner with your invite |

It also has `platformId` and `version`.

### platform.updated

The credentials were renewed: new tokens, the endpoints read again, and the identity sent again.

| Field | Type | Description |
|---|---|---|
| `direction` | `"outgoing"` or `"incoming"` | Who started it: you with `updateCredentials`, or the partner |

It also has `platformId` and `version`.

### platform.unregistered

The connection was ended, and the platform is `SUSPENDED`.

| Field | Type | Description |
|---|---|---|
| `direction` | `"outgoing"` or `"incoming"` | Who ended it: you with `unregister`, or the partner |

It also has `platformId` and `version`.

### handshake.failed

A registration or a renewal of credentials failed.

| Field | Type | Description |
|---|---|---|
| `error` | `string` | The message of the error |

It also has `platformId`, and `version` if the partner started it.

| Started by | What failed |
|---|---|
| You | `acceptInvite` or `updateCredentials` threw an error. `error` is its message |
| The partner | Its `POST` or `PUT` of credentials was refused. `error` contains details that the partner does not receive: the response of its versions URL, or the platform that already has its party |

### party.refused

A party was skipped, because another platform of the same identity already has it. See [A party is on one platform](platform-registry.md#a-party-is-on-one-platform). The other parties are kept.

| Field | Type | Description |
|---|---|---|
| `party` | `{ country_code, party_id }` | The party that was skipped |
| `role` | [`Role`](platform-registry.md#role) | Its role |
| `heldBy` | `string` | The id of the platform that has it |

It also has `platformId`: the platform that named the party.

It is emitted for a party behind a hub, in its credentials or its Hub Client Info, and for a new party when you renew your credentials with a partner. If a complete registration is refused with `party_taken`, the event is `handshake.failed`.
