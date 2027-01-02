# Configuration options

This page lists every setting of `createOcpiServer` and `createOcpiClient`, with its type, default value and limits. Only `ocpiVersion`, `identities`, `registry` and the server's `baseUrl` are required, and ocpikit checks every setting when it creates the object: a wrong setting throws there, at startup, and not later during a request.

For an introduction, see [Configure the client and server](../guides/configure.md).

## createOcpiServer

```ts
import type { OcpiServer, OcpiServerConfig, VersionNumber } from "@evpanda/ocpikit";

declare function createOcpiServer<V extends VersionNumber>(config: OcpiServerConfig<V>): OcpiServer;
```

Creates a server from one configuration object. `V` is the `ocpiVersion` that you set. It determines the types of `handlers`, `validators` and the hooks.

- **Returns:** an [`OcpiServer`](server.md#ocpiserver).
- **Throws:** an [`OcpikitError`](errors.md#ocpikiterror) with the code `invalid_config`. The message names the setting that is missing, unknown or invalid. See [Configuration errors](#configuration-errors).
- **Writes a warning** to the console in two cases: a module that you serve depends on a module that you do not serve, or you have no handler for one of the roles of your identities. If `identities` is a function, the second warning is written when ocpikit sends the identity to a partner.

Creating a server does not open a port, send a request or read the platform registry.

This example contains every setting. The optional settings have their default values, and `authentication` does the same as the default:

```ts
const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  identities,
  registry,
  baseUrl: "https://emsp.example.com/ocpi",

  handlers,
  authentication: async ({ token }) => (token === undefined ? undefined : (await registry.getPlatformByToken(token))?.id),
  middleware: [],
  beforeHandle: [],
  afterHandle: [],
  blockInvalidRequests: true,
  blockInvalidResponses: true,
  maxPageSize: 100,

  validators: {},
  logging: true,
  timeoutMs: 30000,
  retry: { attempts: 3, delayMs: 1000 },
  httpsOnly: false,
  maxBodyBytes: 5242880,
});
```

## createOcpiClient

```ts
import type { OcpiClient, OcpiClientConfig, VersionNumber } from "@evpanda/ocpikit";

declare function createOcpiClient<V extends VersionNumber>(config: OcpiClientConfig<V>): OcpiClient<V>;
```

Creates a client from one configuration object. `V` is the `ocpiVersion` that you set. It determines the types of `validators`, the hooks and the calls of [`client.party`](client.md#party).

- **Returns:** an [`OcpiClient`](client.md#ocpiclient).
- **Throws:** an [`OcpikitError`](errors.md#ocpikiterror) with the code `invalid_config`, in the same way as `createOcpiServer`.

Creating a client does not send a request or read the platform registry.

This example contains every setting. The optional settings have their default values:

```ts
const client = createOcpiClient({
  ocpiVersion: "2.2.1",
  identities,
  registry,

  middleware: [],
  beforeCall: [],
  afterCall: [],
  blockInvalidRequests: true,

  validators: {},
  logging: true,
  timeoutMs: 30000,
  retry: { attempts: 3, delayMs: 1000 },
  httpsOnly: false,
  maxBodyBytes: 5242880,
});
```

## Settings of both

The server and the client both accept these settings. Their type is `OcpiConfig`. Use the same `ocpiVersion`, `identities` and `registry` for a server and a client that work together. You can define these settings once, and add the settings of each object:

```ts
import { createOcpiClient, createOcpiServer, type OcpiConfig } from "@evpanda/ocpikit";

const config: OcpiConfig<"2.2.1"> = { ocpiVersion: "2.2.1", identities, registry };

const server = createOcpiServer({ ...config, baseUrl, handlers });
const client = createOcpiClient({ ...config, timeoutMs: 10_000 });
```

A setting applies only to the object that you set it on.

| Setting | Type | Default | Description |
|---|---|---|---|
| [`ocpiVersion`](#ocpiversion) | `"2.2.1"` or `"2.3.0"` | Required | The OCPI version that you use |
| [`identities`](#identities) | `Party[]`, or a function | Required | Your own parties: the companies you represent, one entry for each role |
| [`registry`](#registry) | `PlatformRegistry` | Required | Stores your platforms, their tokens and their parties |
| [`validators`](#validators) | `ocpi.Validators` | None | Your own validation rules |
| [`logging`](#logging) | `Logging` | `true` | One log line for each request |
| [`timeoutMs`](#timeoutms) | Whole number | `30000` | How long a call waits for a response |
| [`retry`](#retry) | Object | `{ attempts: 3, delayMs: 1000 }` | How a `GET` request is retried |
| [`httpsOnly`](#httpsonly) | `boolean` | `false` | Allows only HTTPS URLs on public addresses. Set it to `true` in production |
| [`maxBodyBytes`](#maxbodybytes) | Whole number | `5242880` | The largest body that is read, in bytes |

### ocpiVersion

- **Type:** `"2.2.1"` or `"2.3.0"`, the type `VersionNumber`
- **Default:** none. Required.

The OCPI version that you use with every partner. It is the only version in the versions list of the server. It determines the modules of `handlers` and `client.party(...)`, and the rules for validation.

If a platform was registered with the other version, its requests are refused, and a call to it throws `version_mismatch`. [Renew the credentials](server.md#updatecredentials) to change its version.

### identities

- **Type:** a list of [`Party`](platform-registry.md#party), or a function that returns such a list, directly or as a promise
- **Default:** none. Required.
- **Limits:** at least one party. Each party has a role and `business_details` with a name. A party with the same codes and role occurs once. A company with the role `HUB` is a hub and has no other role, and its registry needs [`listConnectedClients`](platform-registry.md#listconnectedclients). See [Act as a hub](../guides/hub.md).

Your own parties: for each company that you represent, one party for each of its roles. A company that is both a CPO and an eMSP is two entries, with the same codes and different roles. Each can have its own business details, as in OCPI's credentials, the object that two platforms exchange when they register.

```ts
const identities: Party[] = [
  { country_code: "IN", party_id: "ACM", role: "CPO", business_details: { name: "Acme Charging" } },
  { country_code: "IN", party_id: "ACM", role: "EMSP", business_details: { name: "Acme Charging" } },
];
```

Parties with the same codes are one company. Every platform is connected to one company, which is named by its codes, `{ country_code, party_id }`. If all entries have the same codes, you never name the company. Otherwise, pass `identity` to `createInvite`, `acceptInvite` and `client.party`.

ocpikit reads the identities from this setting for every request, call and registration, and never stores them. If you use a function, ocpikit calls it each time, so it must be fast.

If you remove a company, the requests of the platforms that are connected to it are refused with HTTP 401, as for a platform that is not registered. Such a platform can still delete its credentials, to end the connection.

ocpikit checks a list when it creates the server or the client, and throws `invalid_config` if the list is invalid. It checks the result of a function each time, and throws `invalid_identities` if the result is invalid. Country codes and party ids are converted to upper case.

[Define your identities](../guides/configure.md#define-your-identities) shows a company with two roles, and a CMS with several CPOs.

### registry

- **Type:** [`PlatformRegistry`](platform-registry.md#platformregistry)
- **Default:** none. Required.

Stores your platforms, their tokens and their parties in your database. [`memoryPlatformRegistry()`](platform-registry.md#memoryplatformregistry) is intended for development and tests, because it loses its data when the process ends.

Use the same registry for the server and the client. The server saves each connection there, and the client reads the partner's URL and token from it. See [Implement the platform registry](../guides/platform-registry.md).

### validators

- **Type:** `ocpi.Validators`, of the OCPI version
- **Default:** none. The built-in rules apply.

Your own validation rules, by object and rule name: `{ CDR: { my_rule: (cdr) => undefined } }`. A function adds a rule, or replaces the built-in rule with the same name. `false` turns a rule off. Use the same validators for the server and the client, unless the objects that you receive and the objects that you send have different rules.

[Your own validators](validation.md#your-own-validators) describes what a function receives and returns, and which objects do not accept validators. For an example, see [Add your own rules](../guides/objects.md#add-your-own-rules).

### logging

- **Type:** [`Logging`](request.md#logging): `true`, `false`, or a function that receives each line
- **Default:** `true`

One line for every request that you receive or send, including refused requests and the requests of a registration:

| Value | Result |
|---|---|
| `true` | Writes each line to the console with `console.info`: the HTTP method, the URL without its query, and the HTTP status |
| `false` | Writes no lines |
| A function | Receives each line as a [`LogLine`](request.md#logline). Nothing is written to the console. See [Use your own logger](../guides/middleware.md#use-your-own-logger) |

```text
ocpikit: received PUT /ocpi/2.2.1/locations/IN/ACM/LOC1, answered 200
ocpikit: sent GET https://cpo.example.com/ocpi/2.2.1/locations, got 200
ocpikit: sent GET https://cpo.example.com/ocpi/2.2.1/tariffs, no answer
```

- `received` is a request from a partner, with its path. `answered` is the HTTP status of your response.
- `sent` is a request to a partner, with its complete URL. `got` is the HTTP status of the partner's response. The requests that a server sends during a registration have the same format.
- `no answer` means that the partner did not send a readable response.
- A `GET` request and its retries are one line.

This setting has no effect on warnings and errors: ocpikit always writes them to the console.

### timeoutMs

- **Type:** whole number
- **Default:** `30000`
- **Limits:** 1 to 2147483647, the longest wait a timer takes: about 24 days.

How long a call waits for a response, in milliseconds. Each attempt of a `GET` request has the complete time. If no response arrives in time, the outcome of the call is `unreachable`. The server's own requests, such as a registration, throw a [`PlatformError`](errors.md#platformerror) with `answered: false`. To use another value for one call, set `timeoutMs` in its [options](client.md#calloptions).

> **Note:** A server also sends requests: during a registration, a renewal and the end of a connection, and to read the parties behind a hub. The `timeoutMs`, `retry` and `httpsOnly` of the server apply to these requests. They are logged, but your hooks and middleware do not run for them.

A server also waits `timeoutMs` for the body of a request that it receives. A body that does not arrive in time is refused with HTTP 408 and OCPI 2001.

### retry

- **Type:** `{ attempts?: number; delayMs?: number }`
- **Default:** `{ attempts: 3, delayMs: 1000 }`. If you set only one of the two values, the other keeps its default.
- **Limits:** whole numbers. `attempts` is 1 to 10, and `delayMs` is 0 to 2147483647.

How a `GET` request is retried after a network error, a timeout, HTTP 429 or HTTP 5xx.

| Property | Description |
|---|---|
| `attempts` | The total number of times that a `GET` request is sent. `1` turns retries off |
| `delayMs` | The time between two attempts, in milliseconds |

- If the partner sends a `Retry-After` header with HTTP 429 or 5xx, ocpikit uses it instead of `delayMs`, up to one minute.
- Only `GET` requests are retried. A partner may have processed another request even if you received no response. See [Decide whether to retry](../guides/send-requests.md#decide-whether-to-retry).
- Each retry has a new `X-Request-ID`, and emits a [`call.retried`](events.md#callretried) event.
- When a hub registers with you, the server reads its parties after your response. It tries up to `attempts` times, and waits `delayMs` before each attempt.

### httpsOnly

- **Type:** `boolean`
- **Default:** `false`

Set it to `true` in production. The client and the server then send requests only to HTTPS URLs on public addresses, and do not follow redirects. A partner gives you URLs that ocpikit calls, during a registration and afterwards, so this keeps a partner from pointing your server at an address inside your network. A URL is refused with an [`OcpikitError`](errors.md#ocpikiterror) with the code `unsafe_url` if:

- it does not use HTTPS;
- it contains a user name or a password;
- its host is `localhost` or ends in `.localhost`;
- its host is a private, loopback, link-local or reserved IPv4 or IPv6 address, the ranges set aside for documentation included;
- its host name resolves to such an address. ocpikit looks the name up before the request, and keeps the answer for a minute.

ocpikit also checks the address when it connects: fetch connects through ocpikit's own connection pool, whose lookup refuses a private or reserved address. So a host name that points somewhere else after the first check (DNS rebinding) still reaches no private address. The call is then `unreachable`, with a message that names the address.

If it is `false`, the default, ocpikit allows HTTP, `localhost` and private addresses, looks up no host names, uses fetch's own connection pool, and follows the redirects of `GET` requests. This is what local development needs.

> **Note:** with `httpsOnly`, a global dispatcher that you set with undici's `setGlobalDispatcher`, such as a proxy, is not used for ocpikit's requests. If your requests must go through a proxy, set `httpsOnly` to `false` and block private addresses at the proxy.

### maxBodyBytes

- **Type:** whole number
- **Default:** `5242880`, which is 5 MB
- **Limits:** 1 or more.

The largest body that ocpikit reads, in bytes. It applies to the requests that the server receives, and to the responses that the client receives.

- **For a larger request,** the partner receives HTTP 413 with OCPI status 2001.
- **For a larger response,** the outcome of the call is `unreadable`, or `refused` if its HTTP status is not 2xx. The response is not requested again. The server's own requests, such as a registration, throw a [`PlatformError`](errors.md#platformerror).

One more limit always applies: a body can have at most 20 levels of nested objects and lists. A CDR, OCPI's deepest object, has 7, and 9 in the response to a list.

## Settings of the server

These settings exist only on the server. `baseUrl` is required.

| Setting | Type | Default | Description |
|---|---|---|---|
| [`baseUrl`](#baseurl) | `string` | Required | The public URL of your server |
| [`handlers`](#handlers) | `ocpi.Handlers` | None | Your handlers, by module and side |
| [`authentication`](#authentication) | `Authentication` | Token lookup in the registry | Identifies the platform that sent a request |
| [`middleware`](#middleware-server) | `ServerMiddleware[]` | None | Functions that run around every request |
| [`beforeHandle`](#beforehandle) | `ocpi.BeforeHandle[]` | None | Hooks that run before a handler |
| [`afterHandle`](#afterhandle) | `ocpi.AfterHandle[]` | None | Hooks that run after a handler has succeeded |
| [`blockInvalidRequests`](#blockinvalidrequests-server) | `boolean` | `true` | Refuses a request with an invalid object |
| [`blockInvalidResponses`](#blockinvalidresponses) | `boolean` | `true` | Does not send an invalid object that your handler returns |
| [`maxPageSize`](#maxpagesize) | Whole number | `100` | The most objects on a page of the lists that you serve |

### baseUrl

- **Type:** `string`
- **Default:** none. Required.
- **Limits:** an `http` or `https` URL, without a query, a fragment, a user name or a space.

The public URL of your server, for example `https://emsp.example.com/ocpi`. Every URL that the server creates starts with it: the endpoints, the links to the next page of a list, the `Location` header of a CDR that you receive, and the result of [`responseUrl`](server.md#responseurl). Slashes at its end are removed. [Endpoints](server.md#endpoints) lists the URLs below it.

### handlers

- **Type:** `ocpi.Handlers`, of the OCPI version
- **Default:** none. The server then has only the built-in configuration modules.

Your handlers, by module and side: `{ locations: { receiver: locations } }`. Handlers implement OCPI's functional modules. A company with both roles can set both sides of a module.

A handler must have every method that the specification requires for its side. If the specification makes a method optional, implement it or set it to [`notImplemented`](request.md#notimplemented). [OCPI 2.2.1 modules](modules-2.2.1.md) and [OCPI 2.3.0 modules](modules-2.3.0.md) list the interfaces, and [Implement handlers](../guides/handlers.md) shows how to use them.

The server implements OCPI's [configuration modules](../concepts/ocpi-overview.md#two-kinds-of-modules) itself:

| Module | Handler |
|---|---|
| Versions, Credentials | Not accepted. Register with partners through the [methods of the server](server.md#register-with-partners) |
| Hub Client Info, sender side | Not accepted, because only a hub implements it |
| Hub Client Info, receiver side | Optional. The server saves the parties that a hub reports, and accepts these updates only from hubs. If you add a handler, the server still saves the parties, then calls your handler, and returns its result for `getClientInfo` |

### authentication

- **Type:** [`Authentication`](request.md#authentication)
- **Default:** finds the platform with [`getPlatformByToken`](platform-registry.md#getplatformbytoken) of the registry.

A function that identifies the platform that sent a request, and returns its id. You can replace authentication, but you cannot turn it off. See [Use custom authentication](../guides/middleware.md#use-custom-authentication).

### middleware (server)

- **Type:** [`ServerMiddleware[]`](request.md#servermiddleware)
- **Default:** none

Functions of the form `(req, next) => response`. They run around every request that you receive, in the order of the list: after logging and authentication, and before the body is read. See [Server middleware](../guides/middleware.md#server-middleware).

### beforeHandle

- **Type:** `ocpi.BeforeHandle[]`, of the OCPI version
- **Default:** none

[Hooks](request.md#hooks) of the form `(req) => void`. They run before your handler, in the order of the list, after the request has been validated. If a hook throws an [`OcpiError`](errors.md#ocpierror), the request is refused, and your handler is not called. See [Server hooks](../guides/middleware.md#server-hooks).

### afterHandle

- **Type:** `ocpi.AfterHandle[]`, of the OCPI version
- **Default:** none

[Hooks](request.md#hooks) of the form `(req) => void`. They run after your handler has succeeded, in the order of the list, before the response is validated and sent. `req.response` is the response, and a hook can change its data and headers. If your handler throws, these hooks do not run.

### blockInvalidRequests (server)

- **Type:** `boolean`
- **Default:** `true`

What happens if a request that you receive contains an invalid object. For the requests that you send, the client has [a setting with the same name](#blockinvalidrequests-client).

| Value | Result |
|---|---|
| `true` | The partner receives OCPI status 2001, and your hooks and your handler are not called. The same happens if a parameter in the path or the query has the wrong type |
| `false` | Your hooks and your handler receive the object, and its [issues](validation.md#issue) in `req.issues` |

In both cases, an [`object.flagged`](events.md#objectflagged) event contains the issues.

> **Note:** Three kinds of invalid objects are always refused: credentials, the Hub Client Info of a hub, and objects of a company that the partner does not represent.

### blockInvalidResponses

- **Type:** `boolean`
- **Default:** `true`

What happens if your handler returns an invalid object, or if an `afterHandle` hook makes it invalid.

| Value | Result |
|---|---|
| `true` | The object is not sent, and the partner receives OCPI status 3000 |
| `false` | The object is sent |

In both cases, an [`object.flagged`](events.md#objectflagged) event contains the [issues](validation.md#issue), and ocpikit writes a warning to the console.

### maxPageSize

- **Type:** whole number
- **Default:** `100`
- **Limits:** 1 or more.

The most objects on a page of the lists that you serve. A partner can request a page size with `limit`. If it requests more than `maxPageSize`, or sends no `limit`, the page has `maxPageSize` objects. Your handler receives the final number in `req.query.limit`, and the partner receives your maximum in the `X-Limit` header.

The client does not have this setting, because the partner determines the page size of its own lists. To request a page size, use [`limit`](client.md#list-calls) in the call.

## Settings of the client

These settings exist only on the client. All of them are optional.

| Setting | Type | Default | Description |
|---|---|---|---|
| [`middleware`](#middleware-client) | `ClientMiddleware[]` | None | Functions that run around every call |
| [`beforeCall`](#beforecall) | `ocpi.BeforeCall[]` | None | Hooks that run before a call |
| [`afterCall`](#aftercall) | `ocpi.AfterCall[]` | None | Hooks that run after a call whose outcome is `valid` or `invalid` |
| [`blockInvalidRequests`](#blockinvalidrequests-client) | `boolean` | `true` | Does not send an invalid object |

### middleware (client)

- **Type:** [`ClientMiddleware[]`](request.md#clientmiddleware)
- **Default:** none

Functions of the form `(call, next) => response`. They run around every call that you make with the client, in the order of the list, after logging starts. They do not run for the [requests that the server sends itself](#timeoutms). See [Client middleware](../guides/middleware.md#client-middleware).

### beforeCall

- **Type:** `ocpi.BeforeCall[]`, of the OCPI version
- **Default:** none

[Hooks](request.md#hooks) of the form `(call) => void`. They run before each call, in the order of the list: after the object has been validated, and before logging and middleware. If a hook throws, nothing is sent. The hooks run once for a `GET` request and its retries, and once for each page of a list. See [Client hooks](../guides/middleware.md#client-hooks).

### afterCall

- **Type:** `ocpi.AfterCall[]`, of the OCPI version
- **Default:** none

[Hooks](request.md#hooks) of the form `(call) => void`. They run after each call whose outcome is `valid` or `invalid`, in the order of the list, before your code receives the result. `call.response` is the response: copies of its headers, and the objects of the call's result, so a change to an object changes the result. For the outcomes `unreadable`, `refused` and `unreachable`, these hooks do not run.

### blockInvalidRequests (client)

- **Type:** `boolean`
- **Default:** `true`

What happens if you send an invalid object.

| Value | Result |
|---|---|
| `true` | The call throws an [`OcpikitError`](errors.md#ocpikiterror) with the code `invalid_object`, and nothing is sent |
| `false` | The object is sent |

In both cases, an [`object.flagged`](events.md#objectflagged) event contains the [issues](validation.md#issue).

There is no setting for the responses that you receive. See [Invalid objects in a response](client.md#invalid-objects-in-a-response).

## ClientSettings

The type of `client.config`. It contains the settings of the client, with the default values applied. The object is frozen: the settings are fixed once the client is made, and an assignment throws a `TypeError`.

```ts
import type { VersionNumber } from "@evpanda/ocpikit";

interface ClientSettings {
  ocpiVersion: VersionNumber;
  timeoutMs: number;
  retry: { attempts: number; delayMs: number };
  httpsOnly: boolean;
  maxBodyBytes: number;
  blockInvalidRequests: boolean;
}
```

## ServerSettings

The type of `server.config`. It contains the settings of the server, with the default values applied. The object is frozen: the settings are fixed once the server is made, and an assignment throws a `TypeError`.

```ts
import type { VersionNumber } from "@evpanda/ocpikit";

interface ServerSettings {
  ocpiVersion: VersionNumber;
  timeoutMs: number;
  retry: { attempts: number; delayMs: number };
  httpsOnly: boolean;
  maxBodyBytes: number;
  /** Without slashes at its end. */
  baseUrl: string;
  blockInvalidRequests: boolean;
  blockInvalidResponses: boolean;
  maxPageSize: number;
}
```

Neither type contains your identities, handlers, validators, registry, hooks or other functions. ocpikit does not change the object that you pass.

## Configuration errors

If a setting is missing, unknown or invalid, `createOcpiClient` and `createOcpiServer` throw an [`OcpikitError`](errors.md#ocpikiterror) with the code `invalid_config`. The message names the setting:

| Message | Cause |
|---|---|
| `config: unknown setting timeout (known: ocpiVersion, ...)` | The setting does not exist. The message lists the existing settings |
| `config.retry: unknown setting tries (known: attempts, delayMs)` | The property of `retry` does not exist |
| `config.registry is required`, `config.identities, config.registry are required` | Required settings are missing. The message lists all of them |
| `config.registry must be a platform registry: it has no ...` | The registry has no such method. This also happens if you pass a promise instead of a registry |
| `config.registry.listConnectedClients must be a function` | The registry has a `listConnectedClients` that is not a function |
| `config.registry has no listConnectedClients, which a hub needs` | A company of yours has the role `HUB`, and the registry cannot say what each platform reaches through it |
| `config.identities[1]: ... is a HUB and also ...` | A company of yours has the role `HUB` and another role |
| `config.timeoutMs must be integer` | The value has the wrong type |
| `config.retry.attempts must be >= 1`, `config.retry.attempts must be <= 10` | The number is outside its limits |
| `config.ocpiVersion must be one of 2.2.1, 2.3.0` | ocpikit does not support this version |
| `config.baseUrl must match format "http or https URL"` | `baseUrl` is not an HTTP or HTTPS URL |
| `config.identities...` | `identities` is not a list, is empty, or contains an invalid party. The message contains the reason |
| `config.authentication must be a function...` | `authentication` is `false`, or another value that is not a function |
| `config.middleware[0] must be a function` | An entry of `middleware`, or of a list of hooks such as `beforeHandle`, is not a function. The number is its position, starting at 0 |
| `config.logging must be true, false or a function...` | `logging` has another value |
| `handlers.cdrs takes { sender, receiver }, and postCdr is neither` | The handler is not under `sender` or `receiver` |
| `handlers: ...` or `handlers.<module>...` | The OCPI version does not have this module or side, or ocpikit implements it itself |
| `the OCPI <version> <module> <side> handler ...` | A required or optional method is missing, or only one command of a pair is set to `notImplemented` |
| `config.validators.<object>...` | The object does not accept validators, the value is neither a function nor `false`, or the rule that you turn off does not exist |

`only` and `onlyCalls` throw the same error when you call them. See [their messages](types.md#only-and-onlycalls).

[Troubleshooting](../troubleshooting.md#at-startup) contains the solution for each error.
