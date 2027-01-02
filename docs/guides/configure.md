# Configure the client and server

An OCPI integration built with ocpikit has two objects, each created from one configuration object: the **server** receives requests from your partners, and the **client** sends requests to them. You give both your identities and your platform registry, and they take care of OCPI's URLs, tokens and headers, so that your code names only a partner and an operation.

```text
        Your application                                       Your partner

 ┌──────────────────────────┐    ┌──────────────┐    requests to you
 │ Handlers                 │ <─ │    Server    │ <──────────────────────
 └──────────────────────────┘    └──────┬───────┘
                                 ┌──────┴───────┐
                                 │   Platform   │    your connections
                                 │   registry   │    to partners
                                 └──────┬───────┘
 ┌──────────────────────────┐    ┌──────┴───────┐    requests to the partner
 │ Your services and jobs   │ ─> │    Client    │ ──────────────────────>
 └──────────────────────────┘    └──────────────┘
```

## Why you need both

OCPI works in both directions: your partner sends requests to you, and you send requests to your partner. Each direction has its own object:

| | Server | Client |
|---|---|---|
| Role | Receives requests from partners | Sends requests to partners |
| As a CPO | An eMSP reads your locations | You send a CDR to the eMSP |
| As an eMSP | A CPO sends you a session | You ask a CPO to start charging |
| Your code | [Handlers](handlers.md), which ocpikit runs for each request | [Calls](send-requests.md), which you make from anywhere in your application |

- **You always need a server.** It registers you with partners, and receives their requests during [registration](registration.md), even if your application only sends data afterwards.
- **You need a client to send requests.** Only a platform that waits for its partners to read its data can work without one.

The two objects are independent, and each has its own configuration. They work together through the [platform registry](platform-registry.md): the server saves a connection there when a partner registers, and the client reads the partner's URL and token from it.

## Create the server

Use [`createOcpiServer`](../reference/configuration.md#createocpiserver). This example creates the server of a CPO that shares its locations and receives tokens:

```ts
const server = createOcpiServer({
  ocpiVersion: "2.2.1", // or "2.3.0"
  baseUrl: "https://cpo.example.com/ocpi",
  identities: [
    {
      country_code: "IN",
      party_id: "ACM",
      role: "CPO",
      business_details: { name: "Acme Charging" },
    },
  ],
  registry,
  handlers: {
    locations: { sender: locations },
    tokens: { receiver: tokens },
  },
});
```

| Setting | Description |
|---|---|
| [`ocpiVersion`](../reference/configuration.md#ocpiversion) | Required. The OCPI version that you use with your partners |
| [`baseUrl`](../reference/configuration.md#baseurl) | Required. The public URL where partners reach your server. ocpikit adds the OCPI paths, such as `/versions` and `/2.2.1/locations` |
| [`identities`](../reference/configuration.md#identities) | Required. The companies you represent. See [Define your identities](#define-your-identities) |
| [`registry`](../reference/configuration.md#registry) | Required. Your platform registry, which keeps the connections to your partners in your database. See [Implement the platform registry](platform-registry.md) |
| [`handlers`](../reference/configuration.md#handlers) | Your implementation of each functional module that you support. Versions and Credentials are built in. See [Implement handlers](handlers.md) |

These settings are optional:

| Setting | Description |
|---|---|
| [`middleware`](../reference/configuration.md#middleware-server), [`beforeHandle`](../reference/configuration.md#beforehandle), [`afterHandle`](../reference/configuration.md#afterhandle) | Your own code around each request that you receive. See [Add middleware and hooks](middleware.md) |
| [`authentication`](../reference/configuration.md#authentication) | Your own way to identify a partner. By default, ocpikit looks up the token in your platform registry. See [How authentication works](platform-registry.md#how-authentication-works) |
| [`blockInvalidRequests`](../reference/configuration.md#blockinvalidrequests-server) | Refuses a request that you receive if it contains an invalid object. The default is `true` |
| [`blockInvalidResponses`](../reference/configuration.md#blockinvalidresponses) | Does not send a response if your handler returns an invalid object. The default is `true` |
| [`maxPageSize`](../reference/configuration.md#maxpagesize) | The most objects that you return on one page of a list. The default is 100, and a partner can ask for fewer |

[Invalid objects](objects.md#invalid-objects) explains the two validation settings. The server and the client have some more [optional settings in common](#optional-settings-of-both).

### Define your identities

Your [identities](../concepts/platforms-and-parties.md#identities) are your own parties: the company that you represent, once for each of its roles. Partners see the country code, party id, role and name of each when they register with you. The reference describes [every field of a party](../reference/platform-registry.md#party).

A company that is both a CPO and an eMSP is two parties, with the same codes and different roles:

```ts
const identities: Party[] = [
  {
    country_code: "IN",
    party_id: "EXA",
    role: "CPO",
    business_details: { name: "Example Energy" },
  },
  {
    country_code: "IN",
    party_id: "EXA",
    role: "EMSP",
    business_details: { name: "Example Energy" },
  },
];
```

Parties with the same codes are one company, with one connection to each partner.

### Host several CPOs

A charging management system (CMS) lists one party for each CPO:

```ts
const identities: Party[] = [
  {
    country_code: "IN",
    party_id: "ACM",
    role: "CPO",
    business_details: { name: "Acme Charging" },
  },
  {
    country_code: "IN",
    party_id: "ZAP",
    role: "CPO",
    business_details: { name: "Zap Point" },
  },
];
```

Each CPO has its own connection to each partner. In a handler, [`req.toParty`](../reference/request.md#toparty) is the CPO that the request is for. When you register with a partner or send a request, state which CPO you mean:

```ts
const zap = { country_code: "IN", party_id: "ZAP" };

await server.createInvite({ name: "Volt Mobility", identity: zap });
await client.party(volt, { identity: zap }).locations.putLocation(location);
```

If your CPOs are stored in a database, `identities` can also be [a function](../reference/configuration.md#identities). [A CMS that hosts several CPOs](../concepts/platforms-and-parties.md#a-cms-that-hosts-several-cpos) shows the platforms that each CPO gets.

### Mount and start the server

Creating the server does not open a port. You mount it on your HTTP server or web framework, at the path of your `baseUrl`. For Node.js and Express, use [`toNodeHandler`](../reference/server.md#tonodehandler):

```ts
import { createServer } from "node:http";
import { toNodeHandler } from "@evpanda/ocpikit/node";

// Node.js
createServer(toNodeHandler(server)).listen(8080);

// Express, and NestJS on Express
app.use("/ocpi", toNodeHandler(server)); // before express.json()
app.listen(8080);
```

For frameworks that use the web-standard `Request` and `Response`, use [`server.fetch`](../reference/server.md#fetch):

```ts
app.all("/ocpi/*", (c) => server.fetch(c.req.raw)); // Hono
Bun.serve({ fetch: server.fetch }); // Bun
Deno.serve(server.fetch); // Deno
```

> **Note:** Mount the server before any JSON body parser. A parser such as `express.json()` changes exact numbers, so ocpikit has to read the body itself.

To check that the server is running, request its versions endpoint without a token. The correct result is HTTP 401 with an OCPI response:

```bash
curl -i https://cpo.example.com/ocpi/versions
```

## Create the client

The client sends the requests of your application: it sends objects, reads lists and sends commands. Use [`createOcpiClient`](../reference/configuration.md#createocpiclient). This example creates the client of the same CPO:

```ts
const client = createOcpiClient({
  ocpiVersion: "2.2.1",
  identities: [
    {
      country_code: "IN",
      party_id: "ACM",
      role: "CPO",
      business_details: { name: "Acme Charging" },
    },
  ],
  registry,
});
```

All three settings are required. Give them the same values as on the server, so that the client finds the connections that the server has saved. [Define the common settings once](#define-the-common-settings-once) shows how to keep these values in one place.

These settings are optional:

| Setting | Description |
|---|---|
| [`middleware`](../reference/configuration.md#middleware-client), [`beforeCall`](../reference/configuration.md#beforecall), [`afterCall`](../reference/configuration.md#aftercall) | Your own code around each request that you send. See [Add middleware and hooks](middleware.md) |
| [`blockInvalidRequests`](../reference/configuration.md#blockinvalidrequests-client) | Does not send your request if it contains an invalid object. The default is `true` |

There is no setting for the responses that you receive: the client returns an invalid object as the partner sent it. See [Invalid objects](objects.md#invalid-objects).

### Send requests with the client

Select a partner with [`client.party`](../reference/client.md#party), and call the method of the operation. Each call returns a result whose `outcome` says how it went: a refusal or no response does not throw. The client finds the partner's URL and token in your platform registry, validates the object and sets the OCPI headers. [Send requests](send-requests.md) covers results, lists and retries.

The partner must be registered first. Registration is a task of the server, because the partner sends requests to it during the process. See [Register with a partner](registration.md).

### Use the client in a background job

A separate process that only sends requests, such as a job that sends CDRs, needs no server. Create a client with the same settings and the same platform registry.

## Optional settings of both

The server and the client both accept these settings:

| Setting | Description |
|---|---|
| [`validators`](../reference/configuration.md#validators) | Your own validation rules. See [Add your own rules](objects.md#add-your-own-rules) |
| [`httpsOnly`](../reference/configuration.md#httpsonly) | Allows only HTTPS URLs on public addresses. It is off by default, so that `http://localhost` works during development. Set it to `true` in production |
| [`logging`](../reference/configuration.md#logging) | One log line for each request. See [Use your own logger](middleware.md#use-your-own-logger) |
| [`timeoutMs`](../reference/configuration.md#timeoutms) | How long a request that you send waits for a response. The default is 30 seconds |
| [`retry`](../reference/configuration.md#retry) | How many times a `GET` request is tried, and the delay between attempts. The default is 3 attempts. Other requests are sent once |
| [`maxBodyBytes`](../reference/configuration.md#maxbodybytes) | The largest body read from a partner, in a request or a response. The default is 5 MB |

A setting applies only to the object that you set it on. [Define the common settings once](#define-the-common-settings-once) shows how to give the same settings to both. The server uses `timeoutMs`, `retry`, `httpsOnly` and `maxBodyBytes` too, for the requests that it sends during registration.

[Configuration options](../reference/configuration.md) describes every setting, with its default value and limits.

## Use both in your application

### Define the common settings once

Define the settings that the server and the client have in common in one object. Its type is [`OcpiConfig`](../reference/configuration.md#settings-of-both):

```ts
// config.ts
export const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities: [
    {
      country_code: "IN",
      party_id: "ACM",
      role: "CPO",
      business_details: { name: "Acme Charging" },
    },
  ],
  registry,
};
```

Create both objects from it, and add the settings that belong to only one of them:

```ts
// server.ts
export const server = createOcpiServer({
  ...config,
  baseUrl: "https://cpo.example.com/ocpi",
  handlers,
  middleware: [rateLimit],
});
```

```ts
// client.ts
export const client = createOcpiClient({
  ...config,
  middleware: [gatewayKey],
});
```

This table shows where each setting belongs:

| Place | Settings |
|---|---|
| The common object | `ocpiVersion`, `identities`, `registry`, and the [optional settings of both](#optional-settings-of-both) |
| Only the server | `baseUrl`, `handlers`, `authentication`, `middleware`, `beforeHandle`, `afterHandle`, `blockInvalidRequests`, `blockInvalidResponses`, `maxPageSize` |
| Only the client | `middleware`, `beforeCall`, `afterCall`, `blockInvalidRequests` |

`middleware` and `blockInvalidRequests` are set on each object separately. On the server they apply to the requests that you receive, and on the client to the requests that you send.

To use another value for one of the objects, set it after `...config`. For example, this client waits 10 seconds for a response, and the server keeps the common value:

```ts
const client = createOcpiClient({ ...config, timeoutMs: 10_000 });
```

### Check the configuration at startup

`createOcpiServer` and `createOcpiClient` check their configuration before they return. If a required setting is missing, or a setting is unknown or has an invalid value, they throw an [`OcpikitError`](../reference/errors.md#ocpikiterror) with the code `invalid_config`. The message names the setting. These are examples, and the reference lists [every message](../reference/configuration.md#configuration-errors):

```text
config.identities, config.registry are required
config.baseUrl must match format "http or https URL"
config.identities[0] is not valid: party_id: is required
```

Do not catch this error. Your application then stops at startup with a clear message, and never runs with an incomplete configuration.

If `identities` is a function, ocpikit checks its result each time it calls the function. A server without handlers for one of your roles starts, and writes a warning to the console.

### Create each object once

Create one server and one client when your application starts, and import them wherever you need them, including in your handlers:

```ts
// sessions.ts, with: import { client } from "./client.ts";
export async function sessionChanged(session: ocpi.Session) {
  await client.party(volt).sessions.putSession(session);
}
```

Node.js runs each file only once, so every import uses the same server and the same client. Keep them in separate files, as shown above, so that a handler can import the client without importing the server.

> **Note:** ocpikit does not prevent you from creating a second client or server. Each one has its own middleware, hooks and [event listeners](../reference/events.md), so the code that you added to the first does not run for the second. Create another one only for a separate process, or for a second OCPI version.

### Choose the right object

| Task | Use | Guide |
|---|---|---|
| Serve data, and store what partners send | [`handlers`](../reference/configuration.md#handlers) on the server | [Implement handlers](handlers.md) |
| Register with a partner | [`server.createInvite`](../reference/server.md#createinvite) or [`server.acceptInvite`](../reference/server.md#acceptinvite) | [Register with a partner](registration.md) |
| Run code around requests that you receive | `middleware` and hooks on the server | [Add middleware and hooks](middleware.md) |
| Send data to a partner, or read it | [`client.party(...)`](../reference/client.md#party) | [Send requests](send-requests.md) |
| Run code around requests that you send | `middleware` and hooks on the client | [Add middleware and hooks](middleware.md) |

## Support both OCPI versions

A server and a client each use one OCPI version. To support partners on both, create a second server and client, with their own `baseUrl` and platform registry. This example is the 2.3.0 server and client of an eMSP, next to its 2.2.1 ones. It also receives bookings, a module that only 2.3.0 has:

```ts
import { createServer } from "node:http";
import type { OcpiConfig } from "@evpanda/ocpikit";
import { createOcpiClient, createOcpiServer } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import type * as ocpi from "@evpanda/ocpikit/v230";

// The same identities, and a platform registry of its own: a partner registers with one version.
const config: OcpiConfig<"2.3.0"> = { ocpiVersion: "2.3.0", identities, registry: db.registryFor("2.3.0") };

const bookings: ocpi.BookingsReceiver = {
  putBooking: (req, booking) => db.bookings.save(req.fromParty, booking),
  getBooking: (req) => db.bookings.find(req.fromParty, req.params.booking_id),
  // ...
};

// A base URL of its own, so that each version has its own versions endpoint.
const server = createOcpiServer({ ...config, baseUrl: "https://emsp.example.com/ocpi-230", handlers: { bookings: { receiver: bookings } } });
createServer(toNodeHandler(server)).listen(8081);

const client = createOcpiClient(config);
const result = await client.party(acme).bookings.listBookingLocations();
```

A partner on 2.2.1 registers with the first server, and a partner on 2.3.0 with the second. [What differs from 2.2.1](../reference/modules-2.3.0.md#what-differs-from-221) lists the changes between the two versions.
