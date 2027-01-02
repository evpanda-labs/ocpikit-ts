# Server API

This page lists every method and property of the server that `createOcpiServer` returns, with its signature, options and errors. The server answers every request from your partners, and checks the token, the routing headers and the object before your handler runs. Its registration methods run the credentials handshake, the exchange of tokens that connects two platforms.

For the settings, see [Configuration options](configuration.md). For the requests that you send, see [Client API](client.md).

## OcpiServer

Create a server with [`createOcpiServer(config)`](configuration.md#createocpiserver).

| Member | Description |
|---|---|
| [`fetch`](#fetch) | Handles one request |
| [`responseUrl`](#responseurl) | Creates a `response_url` for a command or a charging profile |
| [`createInvite`](#createinvite) | Creates an invite for a partner |
| [`acceptInvite`](#acceptinvite) | Registers with a partner, with its invite |
| [`updateCredentials`](#updatecredentials) | Renews the credentials with a partner |
| [`unregister`](#unregister) | Ends the connection on both sides |
| [`syncParties`](#syncparties) | Reads the parties behind a hub |
| `on` | [Adds an event listener](events.md#on), and returns a function that removes it. The client has its own listeners |
| `config` | The settings, with the default values applied: [`ServerSettings`](configuration.md#serversettings) |

You can use every method without the server object: `export const { createInvite, acceptInvite } = server;`. A method for one platform takes its id: the `id` of the [`Platform`](platform-registry.md#platform) in your registry, which ocpikit creates.

## Serve requests

### fetch

```ts
declare function fetch(request: Request): Promise<Response>;
```

Handles one request: it takes a web-standard `Request` and returns a `Response`. You can pass `server.fetch` directly to a runtime or framework that accepts such a function. [`toNodeHandler`](#tonodehandler) adapts it to Node.js. See [Mount and start the server](../guides/configure.md#mount-and-start-the-server).

A request passes through these steps in order. If a step fails, the partner receives an error, and the remaining steps do not run. [Logging](configuration.md#logging) covers all steps.

1. The method and path are matched against the [endpoints](#endpoints).
2. The token is [authenticated](request.md#authentication), with the platform registry or with your own function. A `SUSPENDED` platform has no access. A `PENDING` platform can only read the versions and send its credentials.
3. The identity of the platform must be in your `identities`, or the platform may only delete its credentials. For a module, the identity must have a role on the requested side, and the platform must be registered with the OCPI version of the server.
4. The routing headers are checked: `OCPI-from` must be a party of the platform, and `OCPI-to` your identity or, for a hub of yours, a party that the platform reaches through it (else OCPI status 4001). An owner in the URL must be one of the platform's parties, in a role that owns such objects. A hub can name any party that is not connected through another of your platforms, with a valid country code and party id.
5. Your [middleware](request.md#servermiddleware) runs, in order.
6. The body is read, up to `maxBodyBytes` and within `timeoutMs`, and validated. The query is read, with OCPI's default values. When one URL matches an operation on each side of a module, the body is read in step 4 instead, with the same limit, to tell which operation is meant.
7. The `id` and the owner of an object in the body are compared with the URL, and the `type` of a token with the `type` query. If only the body names an owner, such as in a CDR, an invoice reconciliation record, a booking request or the token in a command, it must be one of the platform's parties.
8. Your [`beforeHandle` hooks](request.md#hooks) run, in order.
9. Your handler runs, and then your `afterHandle` hooks, in order.
10. The result is validated, and sent in `data` with OCPI status 1000. A page of a list has at most `req.query.limit` items, and its `total` is a whole number of 0 or more.

The promise never rejects because of an error in your handler, hooks, middleware or registry. The partner receives an OCPI error instead. [Responses to errors](errors.md#responses-to-errors) lists the status codes.

The routing headers of a request are optional. [`req.fromParty`](request.md#fromparty) describes what a handler receives without them.

Every response contains:

- the `X-Request-ID` and `X-Correlation-ID` of the request, or new ones if the request had none;
- for every module except Versions, Credentials and Hub Client Info, the routing headers of the request with sender and recipient swapped, also for an error. A request that is refused before both parties are known, because of an unknown token or a party that it may not name, receives no routing headers;
- for a list, `X-Total-Count`, `X-Limit` (your `maxPageSize`), and a `Link` header with `rel="next"` if more pages follow;
- for a CDR that you receive, a `Location` header with its URL, `{baseUrl}/{version}/cdrs/{id}`.

### toNodeHandler

```ts
import type { IncomingMessage, ServerResponse } from "node:http";
import type { OcpiServer } from "@evpanda/ocpikit";

declare function toNodeHandler(server: OcpiServer): (req: IncomingMessage, res: ServerResponse) => void;
```

Import it from `@evpanda/ocpikit/node`. It adapts the server to Node.js `http`, Express, and any other framework that accepts a Node.js `(req, res)` listener. It uses the `fetch` and `config.baseUrl` of the server.

```ts
import { createServer } from "node:http";

createServer(toNodeHandler(server)).listen(8080);
app.use(toNodeHandler(server));
```

- The body is passed to the server unread, so mount the handler before any body parser. A JSON parser that runs first has already changed `18.000` to `18`.
- The path is read from `req.originalUrl` if it exists, so the path where a framework mounts the handler is kept. The server handles the paths below `baseUrl`.
- The handler itself returns these responses, as plain text. All other responses come from the server.

| HTTP status | Body | Cause |
|---|---|---|
| 500 | `ocpikit: the request body was already read by another middleware (a JSON parser?). Mount the OCPI handler before body parsers.` | A body parser read the body first |
| 405 | `ocpikit: TRACE is not allowed`, with the method | The method is `CONNECT`, `TRACE` or `TRACK` |
| 400 | `ocpikit: the request target is not a URL` | The request target is neither a path nor a URL |
| 500 | `ocpikit: internal error` | Anything else failed |

### Endpoints

Every URL starts with `baseUrl`. A request is matched by its method and path, with or without a slash at the end.

| URL | Contents |
|---|---|
| `{baseUrl}/versions` | The versions list, with one version: your `ocpiVersion` |
| `{baseUrl}/{version}` | The version details: the endpoints that the partner may use |
| `{baseUrl}/{version}/credentials` | The Credentials module, which the server implements itself |
| `{baseUrl}/{version}/{module}` | Each module that you have a handler for, such as `https://emsp.example.com/ocpi/2.2.1/locations` |

- **Both sides of a module have the same URL.** If a request fits both sides, as a `GET` of a Location does, the roles of the two parties determine the side, and then the owner in the URL.
- **The version details depend on the partner.** They list Credentials, and each module side that you implement for the roles of the partner's identity.
- **Hub Client Info.** The version details always list a `hubclientinfo` receiver endpoint, also if you have no handler for it, because a hub reads them before it has identified itself as a hub. Without your handler, a partner that is not a hub receives HTTP 404 there. For a hub of yours, they list the sender endpoint instead, which ocpikit serves. See [Act as a hub](../guides/hub.md).

One operation has two URLs. OCPI lets the eMSP choose the URL of a stored CDR, and some CPOs use the same format as for every other object. `getCdr` therefore handles both:

| URL | `req.params` |
|---|---|
| `{baseUrl}/{version}/cdrs/{cdr_id}` | `cdr_id`. This is the URL in the `Location` header of a CDR that you receive |
| `{baseUrl}/{version}/cdrs/{country_code}/{party_id}/{cdr_id}` | `country_code`, `party_id` and `cdr_id`. The two codes must be those of one of the partner's parties |

### responseUrl

```ts
import type { UrlString } from "@evpanda/ocpikit";

declare function responseUrl(module: "commands" | "chargingprofiles", ref: string): UrlString;
```

Creates the `response_url` for a command or a charging profile that you send. The partner sends its result to this URL later. It reaches your handler for the sender side of the module, `postCommandResult` or `postChargingProfileResult`, with `ref` in `req.params.ref`. See [Send a command](../guides/commands.md#send-a-command).

| Module | URL |
|---|---|
| `"commands"` | `{baseUrl}/{version}/commands/{ref}` |
| `"chargingprofiles"` | `{baseUrl}/{version}/chargingprofiles/response/{ref}` |

You choose `ref`. It is URL-encoded.

| Error code | Cause |
|---|---|
| `no_endpoint` | You have no handler for the sender side of the module, so the result could not be received |
| `missing_param` | `ref` is `""` |
| `invalid_param` | `ref` is `"."` or `".."`, which a URL cannot contain |

## Register with partners

### createInvite

```ts
import type { InviteOptions, NewInvite } from "@evpanda/ocpikit";

declare function createInvite(options?: InviteOptions): Promise<NewInvite>;
```

Creates an invite: your versions URL and a one-time token, which you send to the partner outside OCPI. The partner then starts the registration. ocpikit saves a new platform with the status `PENDING` and a new id. The status changes when the partner registers. The token can only read the versions and send credentials. See [Create an invite](../guides/registration.md#create-an-invite).

- **Options:** [`name` and `identity`](#inviteoptions).
- **Emits:** `platform.invited`.
- **A second invite** creates a second platform. The first invite stays valid until it is used.

| Error code | Cause |
|---|---|
| `missing_identity` | `identity` is missing, and you have more than one identity |
| `unknown_identity` | `identity` is not one of yours |
| `invalid_param` | `identity` has no `country_code` or `party_id` |
| `invalid_identities` | Your `identities` function returned an invalid list |

### acceptInvite

```ts
import type { Invite, InviteOptions, Platform } from "@evpanda/ocpikit";

declare function acceptInvite(invite: Invite, options?: InviteOptions): Promise<Platform>;
```

Registers with a partner, with the invite that the partner created. It reads the partner's versions and version details, sends your credentials with a new token, and saves the partner's token, endpoints and parties. Returns the platform with the status `REGISTERED`, without its tokens. See [Accept an invite](../guides/registration.md#accept-an-invite).

- **Your server must be running** before the call, because the partner reads your versions during the registration.
- **Options:** [`name` and `identity`](#inviteoptions).
- **Emits:** `platform.registered` with `direction` `"outgoing"`, or `handshake.failed`.
- **The parties of a hub** are read before the promise resolves, in the same way as [`syncParties`](#syncparties). If this fails, ocpikit writes a warning, and the registration still succeeds.
- **A party behind a hub that another platform has** is skipped, with a `party.refused` event and a warning. The other parties are registered.
- **If the registration fails** before your credentials were sent, nothing is saved. After that, the platform is saved as `SUSPENDED`, without tokens. If the partner returned a token, ocpikit sends it a `DELETE` request, so that it can invite you again.

| Error | Cause |
|---|---|
| `missing_identity` | `identity` is missing, and you have more than one identity |
| `unknown_identity` | `identity` is not one of yours |
| `invalid_param` | `identity` has no `country_code` or `party_id` |
| `invalid_identities` | Your `identities` function returned an invalid list |
| `unsafe_url` | The URL of the invite, or a URL that the partner lists, is not allowed under `httpsOnly` |
| `PlatformError` | The partner returned an error or did not respond, or its versions, version details or credentials are not usable. `issues` describes the problems in the credentials |
| `ocpi_error` | The partner does not support your `ocpiVersion`. The error is an `OcpiError` with `ocpiStatus` 3002 |
| `no_endpoint` | The partner's version details have no Credentials endpoint |
| `invalid_param` | The invite has no `versionsUrl` or no `token`, or its `versionsUrl` is not a URL |
| `party_taken` | One of the partner's parties is already connected to the same identity through another platform. ocpikit asks the partner to delete the connection, so that it can invite you again |

### updateCredentials

```ts
import type { Platform } from "@evpanda/ocpikit";

declare function updateCredentials(platformId: string): Promise<Platform>;
```

Renews the credentials with a registered partner: it creates new tokens for both directions, reads the partner's versions and endpoints again, and sends your current identity. Returns the platform, without its tokens. See [Renew credentials](../guides/registration.md#renew-credentials).

- **Emits:** `platform.updated` with `direction` `"outgoing"`, or `handshake.failed`.
- **The parties of a hub** are read again before the promise resolves, as in `acceptInvite`.
- **A party that another platform has** is skipped, with a `party.refused` event and a warning. The renewal continues.
- **A platform on the other OCPI version** changes to the version of the server.
- **If the renewal fails,** the platform is restored as it was. If the partner accepted the renewal and returned a new token, the new tokens are kept, because the partner already uses them.

| Error | Cause |
|---|---|
| `not_registered` | No platform has this id, or it is not `REGISTERED` |
| `unknown_identity` | The identity of the platform is no longer one of yours |
| `invalid_identities` | Your `identities` function returned an invalid list |
| `unsafe_url` | A URL of the partner is not allowed under `httpsOnly` |
| `PlatformError` | The partner returned an error or did not respond, or its versions, version details or credentials are not usable. `issues` describes the problems in the credentials |
| `ocpi_error` | The partner no longer supports your `ocpiVersion`. The error is an `OcpiError` with `ocpiStatus` 3002 |
| `no_endpoint` | The partner's version details have no Credentials endpoint |

### unregister

```ts
declare function unregister(platformId: string): Promise<void>;
```

Ends the connection on both sides. It sends a `DELETE` request to the partner's Credentials endpoint, and then saves the platform and its parties as `SUSPENDED`, without tokens. Nothing is deleted from the registry. See [End a connection](../guides/registration.md#end-a-connection).

- **Emits:** `platform.unregistered` with `direction` `"outgoing"`.
- **If the partner has already ended the connection,** it returns HTTP 401 or 405, and the platform is still suspended.
- **If the partner has no Credentials endpoint,** no request is sent, and the platform is suspended.
- **Any other failure** throws an error, and the platform stays registered.

| Error | Cause |
|---|---|
| `not_registered` | No platform has this id, or it is not `REGISTERED` |
| `unsafe_url` | The partner's Credentials URL is not allowed under `httpsOnly` |
| `PlatformError` | The partner returned an error other than HTTP 401 or 405, or did not respond |

### syncParties

```ts
import type { Party } from "@evpanda/ocpikit";

declare function syncParties(platformId: string): Promise<Party[]>;
```

Reads all pages of a hub's Hub Client Info, and saves the parties behind the hub in the platform registry, each with the status and `last_updated` that the hub reports. Returns the hub's parties as they are in the registry afterwards, with any status.

- **A party that is no longer in the list** becomes `SUSPENDED`, but only if the complete list was read. If the list ended early, had fewer entries than its `X-Total-Count`, or had an entry without a party, no party is suspended, and a warning lists the parties that were not changed.
- **An invalid entry** is skipped, with a warning.
- **A party that another platform has** is skipped, with a `party.refused` event and a warning.
- **A newer update is kept.** If the hub sends an update while the list is being read, the list does not replace it.

ocpikit calls it automatically:

| When | How |
|---|---|
| You register with a hub, or renew your credentials with it | Before `acceptInvite` or `updateCredentials` returns. A failure causes a warning |
| A hub registers with you, or renews its credentials | After your response, up to `retry.attempts` times, with `retry.delayMs` between attempts. A failure causes a warning |

Afterwards, the hub sends each change, and the server saves it in the same way.

| Error | Cause |
|---|---|
| `unknown_platform` | No platform has this id |
| `not_registered` | The platform is not `REGISTERED` |
| `version_mismatch` | The platform is registered with the other OCPI version |
| `unknown_identity` | The identity of the platform is no longer one of yours |
| `invalid_identities` | Your `identities` function returned an invalid list |
| `invalid_param` | The platform is not a hub. Its parties are those of its credentials |
| `no_endpoint` | The hub has no sender endpoint for `hubclientinfo` |
| `unsafe_url` | The hub's URL is not allowed under `httpsOnly` |
| `PlatformError` | The hub returned an error or did not respond |

### Invite

The argument of `acceptInvite`, which the partner sends to you outside OCPI.

| Field | Type | Description |
|---|---|---|
| `versionsUrl` | `string` | The versions URL of the partner that created the invite: `{baseUrl}/versions` |
| `token` | `string` | A one-time token, only for registration. OCPI calls it `CREDENTIALS_TOKEN_A` |

### NewInvite

The result of `createInvite`: an `Invite`, and the id of its platform.

| Field | Type | Description |
|---|---|---|
| `versionsUrl`, `token` | `string` | The [invite](#invite), which you send to the partner |
| `platformId` | `string` | The id of the platform in your registry. Keep it, and do not send it to the partner |

### InviteOptions

The options of `createInvite` and `acceptInvite`.

| Option | Type | Default | Description |
|---|---|---|---|
| `name` | `string` | None | A label for the platform, saved as its `name`. ocpikit does not use it to find platforms |
| `identity` | `{ country_code, party_id }` | Your only company | Your company that the platform is connected to |

`identity` has a default value only if `identities` is a list whose parties all have the same codes. Otherwise, a missing `identity` throws `missing_identity`.

## Conventions

**Operation names.** Handler methods have the names of their operations, which follow one [naming convention](methods.md#naming-convention). The calls of the client, and the `operation` of a request and an event, have the same names. [Modules and methods](methods.md) lists them all.

**Names that ocpikit adds** use camelCase, with three more rules:

- A field with the id of a platform is `platformId`. `req.platform` is the complete platform.
- A number of milliseconds ends in `Ms`, as in `timeoutMs`.
- The two status codes are `httpStatus` and `ocpiStatus`, on errors and on an [`OcpiResponse`](request.md#ocpiresponse). In the JSON that is sent, OCPI's name `status_code` is used.

**Promises.** The functions that you pass to the client and the server can return their result directly or as a promise: handlers, hooks, the `identities` function, `authentication`, the platform registry and event listeners. Middleware always returns a promise, and validators always return their result directly.
