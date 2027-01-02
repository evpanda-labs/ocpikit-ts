# Request and handler types

This page lists the types of handlers, middleware, hooks, custom authentication and logging, and the request and call objects that they receive. A handler receives a request that ocpikit has already authenticated, routed and validated, with typed parameters and OCPI's default values, and returns plain data, which ocpikit sends in OCPI's response format.

## Exchange

```ts
import type { Method, Platform } from "@evpanda/ocpikit";

interface Exchange {
  readonly platform: Platform;
  readonly module: string;
  readonly operation: string;
  readonly params: Readonly<Record<string, string>>;
  readonly method: Method;
  readonly url: string;
  readonly headers: Headers;
  readonly requestId: string;
  readonly correlationId: string;
}
```

The fields that a request and a call have in common. [`OcpiRequest`](#ocpirequest), [`ServerRequest`](#serverrequest) and [`ClientCall`](#clientcall) extend it. Hooks receive [`HookRequest`](#hookrequest) and [`HookCall`](#hookcall).

| Field | Description |
|---|---|
| `platform` | The partner's [platform](platform-registry.md#platform), as stored in the registry, without its tokens |
| `module` | The OCPI ModuleID, such as `locations` |
| `operation` | The name of the operation, such as `putLocation`: the handler method or the call |
| `params` | The path parameters, with OCPI's names |
| `method` | The HTTP method |
| `url` | The complete URL, with its query |
| `headers` | The HTTP headers, without `Authorization`. Your code never receives a token |
| `requestId` | The `X-Request-ID` of this request: the one that it arrived with, or a new one. Each retry of a `GET` request has a new one |
| `correlationId` | The `X-Correlation-ID`. Every call that you make while you handle a request has the same one |

## OcpiRequest

```ts
import type { Exchange, Issue, Party } from "@evpanda/ocpikit";

interface OcpiRequest<Params = Record<string, string>, Query = Record<string, unknown>> extends Omit<Exchange, "params"> {
  readonly toParty: Party;
  readonly fromParty: Pick<Party, "country_code" | "party_id"> | undefined;
  readonly params: Params;
  readonly query: Query;
  readonly issues: Issue[];
  readonly values: Map<unknown, unknown>;
}
```

A request from a partner, as a handler receives it. Each handler interface sets the types of `Params` and `Query` for each method, so TypeScript knows that `req.params.location_id` exists. [Read the request](../guides/handlers.md#read-the-request) shows how to use it.

| Field | Description |
|---|---|
| [`toParty`](#toparty) | Your identity that the request is for, and its role. For a hub of yours, the connected client named in `OCPI-to`, or the hub itself |
| [`fromParty`](#fromparty) | The party that sent the request |
| `params` | The path parameters, with their types |
| `query` | The query parameters, with their types and OCPI's default values. For a list, a [`PageQuery`](#pagequery) |
| `issues` | The [issues](validation.md#issue) of the object in the body. Always empty, unless the server's [`blockInvalidRequests`](configuration.md#blockinvalidrequests-server) is `false` |
| `values` | A `Map` with values that your middleware and hooks pass to your handler. Each request has its own. See [Pass a value to your handler](../guides/middleware.md#pass-a-value-to-your-handler) |

### toParty

- **Type:** [`Party`](platform-registry.md#party): `{ country_code, party_id, role }`

Your party that the request is for: the company that the platform is connected to, in the role of this operation. It is always set. If you represent several companies, a list handler returns only the objects of this one.

For a hub of yours, it is the party in the `OCPI-to` headers, one that the platform reaches through the hub, in its role there. It is the hub itself, with the role `HUB`, when the headers name the hub or nobody. See [Act as a hub](../guides/hub.md).

### fromParty

- **Type:** `{ country_code, party_id }`, or `undefined`. OCPI's routing headers carry no role

The party that sent the request. ocpikit uses the first of these that exists:

1. The party in the `OCPI-from` headers, the routing headers that name the sender. If it is not one of the platform's parties, the request is refused with OCPI status 2001 before your handler. From a hub, the headers must hold a valid country code and party id, or the request is refused in the same way.
2. The only party of the platform. A CPO and an eMSP with the same codes count as one party.
3. For a hub, the party of the hub itself.

It is `undefined` if a platform with several parties sends no `OCPI-from` headers.

## Middleware

The server and the client each have their own list of middleware. They cannot share a function, because a request and a call have different types. [Add middleware and hooks](../guides/middleware.md) shows how to use them.

### ServerMiddleware

```ts
import type { Next, OcpiResponse, ServerRequest } from "@evpanda/ocpikit";

type ServerMiddleware = (req: ServerRequest, next: Next) => Promise<OcpiResponse>;
```

A function in the server's [`middleware`](configuration.md#middleware-server). It runs around every request from a known platform to one of the server's [endpoints](server.md#endpoints), including Versions and Credentials, before the body is read. One case reads the body earlier: see [Requests you receive](../concepts/request-lifecycle.md#requests-you-receive).

- **`next()` never rejects.** It resolves with the response that the partner receives, also if the request is refused or your handler fails.
- **To refuse a request,** throw an [`OcpiError`](errors.md#ocpierror), or return your own response without calling `next`.
- **Any other error** results in HTTP 200 and OCPI status 3000, as for an error in a handler.

A request that is refused earlier does not reach your middleware: a request to an unknown URL, with an unknown token, or with parties that it may not name.

### ServerRequest

```ts
import type { Exchange, ModuleName, OcpiRequest, OperationName } from "@evpanda/ocpikit";

interface ServerRequest extends Exchange, Pick<OcpiRequest, "toParty" | "fromParty" | "values"> {
  readonly module: ModuleName;
  readonly operation: OperationName;
}
```

A request, as server middleware receives it. It has no `query`, `issues` or body, because these are read after the middleware. A [hook](#hooks) receives them.

### ClientMiddleware

```ts
import type { ClientCall, Next, OcpiResponse } from "@evpanda/ocpikit";

type ClientMiddleware = (call: ClientCall, next: Next) => Promise<OcpiResponse>;
```

A function in the client's [`middleware`](configuration.md#middleware-client). It runs around every call that you make, after your object has been validated and your [`beforeCall` hooks](#hooks) have run.

- **`next()` resolves with the partner's response,** also with an error. The call turns it into its [result](client.md#the-result-of-a-call) after your middleware, with the outcome `refused` for an error.
- **`next()` throws** only if there was no readable response: the partner did not respond, or the response is larger than [`maxBodyBytes`](configuration.md#maxbodybytes). If your middleware lets the error through, the outcome is `unreachable` if there was no response. A response that is too large is `unreadable`, or `refused` if its HTTP status is not 2xx.
- **A response that your middleware returns itself,** without `next()`, gets the outcome that the partner's response would. Its result has no `timestamp`.
- **A `GET` request and its retries** are one call: they all happen inside one `next()`.
- **An error that the middleware throws** is thrown by the call.

The requests that the server sends itself do not pass through client middleware: those of `acceptInvite`, `updateCredentials` and `unregister`, and those that read the parties behind a hub.

### ClientCall

```ts
import type { Exchange, ModuleName, OperationName, Party } from "@evpanda/ocpikit";

interface ClientCall extends Exchange {
  readonly module: ModuleName;
  readonly operation: OperationName;
  readonly fromParty: Party;
  readonly toParty: Pick<Party, "country_code" | "party_id"> | undefined;
  readonly body: unknown;
}
```

A call, as client middleware receives it.

| Field | Description |
|---|---|
| `fromParty` | Your identity that sends the call, in the role of this operation. For a hub of yours, the party of the [`fromParty`](client.md#calloptions) option, if you gave one |
| `toParty` | The party that receives the call. `undefined` if a hub finds the party |
| `body` | The object that is sent, or `undefined`. It is already converted to JSON, so changing it has no effect |
| `headers` | The headers that are sent. You can add headers, except `X-Request-ID` and `X-Correlation-ID`, which ocpikit sets. The token is added after your middleware, unless your middleware sets an `Authorization` header of its own |

### OcpiResponse

```ts
interface OcpiResponse {
  httpStatus: number;
  ocpiStatus: number | undefined;
  message?: string;
  headers: Headers;
  data: unknown;
}
```

A response: the result of `next()`, and the return value of a middleware.

| Field | Description |
|---|---|
| `httpStatus` | The HTTP status |
| `ocpiStatus` | OCPI's `status_code`, where 1000 is success. `undefined` for a response that is not OCPI, such as the error page of a proxy. If your own response on the server leaves it `undefined`, ocpikit sends 1000 for an HTTP status below 300, 3000 for an HTTP status of 500 or more, and 2000 for any other |
| `message` | OCPI's `status_message`, if there is one |
| `headers` | The headers of the response. Headers that server middleware sets are sent, except the two ids, which always come from the request. The routing headers are set unless you set them |
| `data` | The object or the list, with exact numbers. In the response to a call, data that a middleware replaced is validated again |

A response never contains a token. If a response repeats a token, it has `[token]` instead.

### Next

```ts
import type { OcpiResponse } from "@evpanda/ocpikit";

type Next = () => Promise<OcpiResponse>;
```

Runs the rest of the chain: the next middleware, and at the end the handler or the call. Call it at most once, and return a response: the result of `next()`, or your own. A second call, or no response, causes an `OcpikitError` with the code `invalid_middleware`.

## Hooks

Functions that run directly before and after your code, after validation: before and after your handler on the server, and before and after a call on the client. [Hooks](../guides/middleware.md#hooks) shows how to use them.

| List | Type of a hook | When it runs |
|---|---|---|
| [`beforeHandle`](configuration.md#beforehandle) | `ocpi.BeforeHandle` | Before the handler, after the request has been validated |
| [`afterHandle`](configuration.md#afterhandle) | `ocpi.AfterHandle` | After the handler has succeeded, before the response is validated |
| [`beforeCall`](configuration.md#beforecall) | `ocpi.BeforeCall` | Before a call, after your object has been validated |
| [`afterCall`](configuration.md#aftercall) | `ocpi.AfterCall` | After a call whose outcome is `valid` or `invalid`, after the response has been validated |

Both versions have these four types. Each type covers every operation of the version, so `req.operation` or `call.operation` determines the type of `body`. [`only` and `onlyCalls`](types.md#only-and-onlycalls) limit a hook to some operations.

If a hook throws, the following hooks do not run:

| Hook | Result |
|---|---|
| `beforeHandle` | The partner receives an error, as when a [handler throws](#what-a-handler-may-throw). The handler is not called |
| `afterHandle` | The partner receives an error, as when a handler throws. The handler has already run |
| `beforeCall` | The call throws the error. Nothing is sent, and no line is logged |
| `afterCall` | The call throws the error. The partner has already processed the request |

### When hooks do not run

The server's hooks run around your handlers. They do not run for:

- Versions and Credentials, which ocpikit implements itself;
- Hub Client Info, if you have no handler for it;
- a method that is [`notImplemented`](#notimplemented);
- a request that is refused before the handler, such as a request with an invalid object.

`afterHandle` also does not run if a `beforeHandle` hook or the handler threw an error.

The client's hooks run for the same calls as [client middleware](#clientmiddleware): those that you make with `client.party`. They do not run for the requests that the server sends itself.

### Hook

```ts
type Hook<Subject> = (subject: Subject) => void | Promise<void>;
```

A hook: a function that receives the request or the call. ocpikit waits for it to finish. It returns nothing.

### HookRequest

```ts
import type { OcpiRequest } from "@evpanda/ocpikit";

interface HookRequest<Module, Operation, Params, Query, Body> extends Omit<OcpiRequest<Params, Query>, "module" | "operation"> {
  readonly module: Module;
  readonly operation: Operation;
  readonly body: Readonly<Body>;
}
```

A request, as `beforeHandle` and `afterHandle` receive it: the [`OcpiRequest`](#ocpirequest) of the handler, with the object that the partner sent.

| Field | Description |
|---|---|
| `body` | The object that the partner sent, or `undefined`. The handler receives the same object, so do not change it |
| `values` | The same `Map` as in your middleware and the handler |
| `response` | Only in `afterHandle`: the response, as a [`HookResponse`](#hookresponse) |

### HookCall

```ts
import type { ClientCall } from "@evpanda/ocpikit";

interface HookCall<Module, Operation, Body> extends Omit<ClientCall, "module" | "operation" | "headers" | "body"> {
  readonly module: Module;
  readonly operation: Operation;
  readonly headers: Omit<Headers, "append" | "delete" | "set">;
  readonly body: Readonly<Body>;
}
```

A call, as `beforeCall` and `afterCall` receive it: a [`ClientCall`](#clientcall) that you can read but not change. If a page is requested again because the list became shorter, `afterCall` receives the `url` and `requestId` of the last request. The `correlationId` stays the same.

| Field | Description |
|---|---|
| `headers` | A copy of the headers of the call, without the token. In `beforeCall`, without the headers that your middleware sets later |
| `body` | The object that is sent, or `undefined`. It is already converted to JSON |
| `response` | Only in `afterCall`: the partner's response, as a read-only `HookResponse` |

### HookResponse

```ts
interface HookResponse<Data> {
  readonly httpStatus: number;
  readonly ocpiStatus: number;
  readonly message?: string;
  readonly headers: Headers;
  data: Data;
}
```

The response of a handler or a call that has succeeded.

| Field | In `afterHandle` | In `afterCall` |
|---|---|---|
| `httpStatus`, `ocpiStatus`, `message` | 200, 1000 and `Success`. They cannot be changed | As the partner sent them |
| `headers` | The headers of the response, including the pagination headers of a list and the `Location` of a CDR. Headers that you set are sent, except the content type and the two ids | A copy of the partner's headers. A change to it does not change the result. The `Location` of a CDR can be a relative URL |
| `data` | The object, or the items of the page, before validation. Do not change it. A value that you assign instead is validated and sent | The object, or the items of the page without the rejected ones. These are the objects of the call's result, so a change to one changes the result |

`data` is `undefined` if the operation returns nothing, and a value that a hook sets there is not sent. It never contains a token: if a response repeats a token, it has `[token]` instead.

## Authentication

```ts
type Authentication = (request: { token: string | undefined; headers: Headers }) => string | null | undefined | Promise<string | null | undefined>;
```

The type of the server's [`authentication`](configuration.md#authentication), which identifies the partner that sent a request. It returns the id of the platform in your registry, or nothing. If it returns nothing, the request is refused with HTTP 401. See [Use custom authentication](../guides/middleware.md#use-custom-authentication).

| Field | Description |
|---|---|
| `token` | The token from the `Authorization` header, or `undefined` if the request has none |
| `headers` | All headers, unchanged, including `Authorization` |

- **It can be called twice for one request.** OCPI requires a Base64-encoded token, but some partners send it unencoded. ocpikit first calls the function with the decoded token, and if it returns nothing, with the token unchanged.
- **It must accept the tokens of invites,** which partners use to register. `registry.getPlatformByToken(token)` finds them.
- **If it throws an `OcpiError`,** the partner receives that error. Any other error results in HTTP 500 and OCPI status 3000.
- **A `SUSPENDED` platform** is always refused.

## Logging

```ts
import type { LogLine } from "@evpanda/ocpikit";

type Logging = boolean | ((line: LogLine) => void);
```

The type of the [`logging`](configuration.md#logging) setting of the server and the client. `true` writes one line to the console for each request, `false` writes none, and a function receives each line instead of the console. If the function throws, ocpikit writes the error to the console and continues. See [Use your own logger](../guides/middleware.md#use-your-own-logger).

### LogLine

One request that you received or sent, after it has finished.

| Field | Type | Description |
|---|---|---|
| `direction` | `"incoming"` or `"outgoing"` | `"incoming"` for a request from a partner. `"outgoing"` for a request that your client or your server sent |
| `method` | `string` | The HTTP method |
| `url` | `string` | The path of a request that you received, or the complete URL of a request that you sent, without the query |
| `httpStatus` | `number` or `undefined` | The HTTP status. `undefined` if the partner did not respond |
| `durationMs` | `number` | The duration in whole milliseconds, including retries |
| `platformId` | `string`, optional | The id of the platform. Missing if the URL or the token is unknown |
| `operation` | `string`, optional | The name of the operation. Missing if the URL is unknown, and for the requests of a registration |
| `requestId` | `string` | The `X-Request-ID` |
| `correlationId` | `string` | The `X-Correlation-ID` |

## Handler methods

The types that the handler interfaces are built from. [OCPI 2.2.1 modules](modules-2.2.1.md) and [OCPI 2.3.0 modules](modules-2.3.0.md) list the interfaces, and [Implement handlers](../guides/handlers.md) shows how to use them.

### Handle

```ts
import type { None, OcpiRequest } from "@evpanda/ocpikit";

type Handle<Params, Body, Result, Query = None> = (
  req: OcpiRequest<Params, Query>,
  ...body: [Body] extends [never] ? [] : undefined extends Body ? [body?: Body] : [body: Body]
) => Result | Promise<Result>;
```

A handler method. It receives the request, and the body if the operation has one. It returns the data of the response.

| Type parameter | Description |
|---|---|
| `Params` | The path parameters, in `req.params` |
| `Body` | The object in the body: `never` for an operation without a body, and including `undefined` if OCPI makes the body optional |
| `Result` | The return value, directly or as a promise |
| `Query` | The query parameters, in `req.query`. `None` if the operation has none |

The body is validated, its numbers are `Decimal` values, and fields that OCPI does not define are kept.

### OptionalHandle

```ts
import type { Handle, None, NotImplemented } from "@evpanda/ocpikit";

type OptionalHandle<Params, Body, Result, Query = None> = Handle<Params, Body, Result, Query> | NotImplemented;
```

A handler method that OCPI makes optional, always or under a condition. Implement it, or set it to `notImplemented`. If it is missing, `createOcpiServer` throws an error, so that no method is missing by mistake.

### notImplemented

```ts
import type { NotImplemented } from "@evpanda/ocpikit";

declare const notImplemented: NotImplemented;
```

A value that replaces a method that OCPI makes optional and that you do not support. Import it from `@evpanda/ocpikit`. Its type is `NotImplemented`: an object with one field, `notImplemented`, which is `true`. See [Required and optional methods](../guides/handlers.md#required-and-optional-methods).

```ts
const commands: ocpi.CommandsReceiver = {
  sendStartSession: notImplemented,
  sendStopSession: notImplemented,
  sendReserveNow: notImplemented,
  sendCancelReservation: notImplemented,
  sendUnlockConnector: notImplemented,
};
```

Seven methods can be `notImplemented`. If a partner calls one of them, it receives the response that OCPI defines for this case, if OCPI defines one:

| Method | Response |
|---|---|
| `sendStartSession`, `sendStopSession` | `{ result: "NOT_SUPPORTED", timeout: 0 }` |
| `sendReserveNow`, `sendCancelReservation` | `{ result: "NOT_SUPPORTED", timeout: 0 }` |
| `sendUnlockConnector` | `{ result: "NOT_SUPPORTED", timeout: 0 }` |
| `putChargingPreferences` | HTTP 404 and OCPI status 2001, as OCPI defines for an EVSE without this capability |
| `authorizeToken` | HTTP 501 and OCPI status 2000 |

Two pairs belong together. Implement both `sendStartSession` and `sendStopSession`, or set both to `notImplemented`. The same applies to `sendReserveNow` and `sendCancelReservation`. The type `ocpi.CommandsReceiver` enforces this rule. `ocpi.CommandsReceiverMethods` is the same interface without the rule, for a class to implement.

A method that OCPI requires cannot be `notImplemented`.

### None

```ts
type None = Record<never, never>;
```

No parameters: the `Params` or `Query` of an operation without parameters.

### Stored

```ts
type Stored = void | { created: boolean };
```

The return value of a `PUT` or `POST` handler whose operation answers with no data, such as `putLocation` and `postCdr`. OCPI asks for HTTP 201 when an object is new to the receiver, and HTTP 200 when it replaces one. Only your handler knows which:

| The handler returns | The partner receives |
|---|---|
| `{ created: true }` | HTTP 201 and OCPI status 1000 |
| Nothing, or `{ created: false }` | HTTP 200 and OCPI status 1000 |

```ts
const locations: Pick<ocpi.LocationsReceiver, "putLocation"> = {
  async putLocation(req, location) {
    const replaced: boolean = await db.locations.upsert(req.params, location);
    return { created: !replaced };
  },
};
```

An [`afterHandle` hook](#hooks) receives the HTTP status in `response.httpStatus`.

### Page

```ts
interface Page<T> {
  items: T[];
  total: number;
}
```

The return value of a list handler: one page of objects, and the total number.

| Field | Type | Description |
|---|---|---|
| `items` | `T[]` | The objects of this page: at most `req.query.limit`, starting at `req.query.offset` |
| `total` | `number` | The total number of objects that match the filters, on all pages: a whole number of 0 or more |

### PageQuery

```ts
interface PageQuery {
  date_from?: DateTime;
  date_to?: DateTime;
  offset: number;
  limit: number;
}
```

The `req.query` of every list handler: OCPI's filters, and `offset` and `limit`, which are always set. See [Return a list](../guides/handlers.md#return-a-list).

| Field | Type | Description |
|---|---|---|
| `date_from` | `DateTime`, optional | Only objects with a `last_updated` at this time or later |
| `date_to` | `DateTime`, optional | Only objects with a `last_updated` before this time |
| `offset` | `number` | The position of the first object to return. 0 if the partner sends none |
| `limit` | `number` | The most objects to return. `maxPageSize` if the partner sends none, or a larger number |

In OCPI 2.3.0, `listBookingLocations` also receives `timeslot_from` and `timeslot_to`.

## What a handler returns

A method returns the result that its interface defines, directly or as a promise. Your [`afterHandle` hooks](#hooks) can change it. The server then validates it, and sends it in `data` with OCPI status 1000.

| The operation returns | The method returns |
|---|---|
| An object, such as `getLocation` | The object |
| A list, such as `listLocations` | A [`Page`](#page): `{ items, total }` |
| Nothing, for a `PUT` or a `POST`, such as `putLocation` and `postCdr` | [`Stored`](#stored): nothing, or `{ created: true }` when the object is new to you. The partner then receives HTTP 201 instead of 200, as OCPI asks |
| Nothing, for any other method, such as `patchLocation` | Nothing. A return value is not sent |

For a list, the server sets the pagination headers: `X-Total-Count` is `total`, `X-Limit` is `maxPageSize`, and a `Link` to the next page is set if more objects follow.

Six results are refused, and the partner receives OCPI status 3000:

| The method returns | Result |
|---|---|
| Nothing, `undefined` or `null`, where OCPI requires an object | Refused with `invalid_result` |
| Something other than `{ items, total }` for a list | Refused with `invalid_result` |
| More items than `req.query.limit`, or a `total` that is not a whole number of 0 or more | Refused with `invalid_result` |
| An object whose `country_code` and `party_id` are not those of `req.toParty` | Refused with `invalid_result`. The object of another company is never sent. For a hub of yours asked for itself, the objects of the parties that the platform reaches are sent too |
| For a receiver's `GET`, an object of another party than the one in the URL or, where the URL names none, than the partner's parties | Refused with `invalid_result`. Look the object up by its owner too |
| An invalid object | Refused with `invalid_result` if `blockInvalidResponses` is `true`. Sent if it is `false` |

A value that an `afterHandle` hook sets instead is refused for the same reasons. An invalid object also causes an [`object.flagged`](events.md#objectflagged) event and a warning on the console, in both cases. If an object does not exist, throw `OcpiError.notFound()`.

## What a handler may throw

| The handler throws | The partner receives |
|---|---|
| An [`OcpiError`](errors.md#ocpierror) | Its `httpStatus`, with its `ocpiStatus` and message |
| Any other error | HTTP 200 and OCPI status 3000, with the message `Internal error` |

ocpikit writes any other error to the console as `handler failed`, and emits a [`handler.failed`](events.md#handlerfailed) event. Its message is never sent to the partner.

`OcpiError.notFound()` results in HTTP 404, with OCPI status 2003 in Locations, 2004 in Tokens, and 2000 in every other module. See [Return an error](../guides/handlers.md#return-an-error).
