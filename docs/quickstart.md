# Quickstart

In this tutorial, you run two OCPI platforms on your machine: a CPO that shares a charging location, and an eMSP that registers with the CPO and reads the location. Each platform is one file of under 100 lines, without a database, and ocpikit does the registration, the tokens and the paging between them. The end of the page lists the steps to a complete [CPO](#build-a-cpo) or [eMSP](#build-an-emsp).

## What you build

```text
   emsp.ts   Volt Mobility, IN-VLT                        cpo.ts   Acme Charging, IN-ACM
   http://localhost:4200/ocpi                             http://localhost:4100/ocpi
   ┌───────────────────────────┐   1. registration    ┌───────────────────────────┐
   │ accepts the invite        │ ───────────────────> │ creates the invite        │
   │ reads the CPO's locations │ <─────────────────── │ serves its locations      │
   └───────────────────────────┘   2. GET locations   └───────────────────────────┘
```

A CPO (charge point operator) operates chargers. An eMSP (eMobility service provider) provides charging to drivers. No prior knowledge of OCPI is needed. For background, see [OCPI overview](concepts/ocpi-overview.md).

## Prerequisites

You need Node.js 22.18 or later, which runs TypeScript files directly, and a copy of the repository:

```bash
git clone https://github.com/evpanda-labs/ocpikit-ts.git
cd ocpikit-ts
npm install
```

The two files are in [`examples/quickstart/`](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/quickstart). The code blocks in steps 1 to 4 are from `cpo.ts`, and those in steps 6 and 7 from `emsp.ts`.

> **Note:** This tutorial runs in the repository. To use the files in a project of your own, see [Run the files in your own project](#run-the-files-in-your-own-project).

## Step 1: Define the CPO's data

`cpo.ts` starts with one location. A real CPO reads its locations from a database.

```ts
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { CiString, createOcpiServer, DateTime, memoryPlatformRegistry, OcpiError } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import type * as ocpi from "@evpanda/ocpikit/v221";

const port = Number(process.env.CPO_PORT ?? 4100);

// Use your database in a real CPO.
const stations: ocpi.Location[] = [
  {
    country_code: "IN",
    party_id: CiString.of("ACM"),
    id: CiString.of("BLR-01"),
    publish: true,
    name: "Indiranagar Hub",
    address: "100 Feet Road, Indiranagar",
    city: "Bengaluru",
    country: "IND",
    coordinates: { latitude: "12.971599", longitude: "77.641151" },
    time_zone: "Asia/Kolkata",
    last_updated: DateTime.now(),
  },
];

function station(id: string): ocpi.Location {
  const found = stations.find((s) => CiString.equals(s.id, id));
  if (!found) throw OcpiError.notFound(); // the partner receives HTTP 404 and OCPI status 2003
  return found;
}
```

`ocpi` is OCPI 2.2.1, imported from `@evpanda/ocpikit/v221`, and `ocpi.Location` is the TypeScript type of its Location object. It uses these data types:

- [`CiString`](reference/types.md#cistring) is a string that OCPI compares without regard to case. Create one with `CiString.of`, and compare two with `CiString.equals`.
- [`DateTime`](reference/types.md#datetime) is a timestamp in OCPI's format.
- Coordinates are strings, as OCPI defines them. Numbers, such as prices, use the type [`Decimal`](reference/types.md#decimal). See [Data types](guides/objects.md#data-types).

If the location does not exist, the function throws [`OcpiError.notFound()`](reference/errors.md#ocpierror). ocpikit converts the error to an OCPI response.

## Step 2: Implement the Locations handler

Every OCPI module has two sides. The sender owns the objects, and the receiver gets a copy of them. A CPO owns its locations, so it implements the sender side, [`LocationsSender`](reference/modules-2.2.1.md#locationssender), which has four operations:

```ts
// A handler implements one side of a module. A CPO owns its locations, so it
// implements the sender side of Locations. eMSPs read the locations from it.
const locations: ocpi.LocationsSender = {
  listLocations: (req) => ({ items: stations.slice(req.query.offset, req.query.offset + req.query.limit), total: stations.length }),
  getLocation: (req) => station(req.params.location_id),
  getEvse(req) {
    const evse = station(req.params.location_id).evses?.find((e) => CiString.equals(e.uid, req.params.evse_uid));
    if (!evse) throw OcpiError.notFound();
    return evse;
  },
  getConnector(req) {
    const evse = station(req.params.location_id).evses?.find((e) => CiString.equals(e.uid, req.params.evse_uid));
    const connector = evse?.connectors.find((c) => CiString.equals(c.id, req.params.connector_id));
    if (!connector) throw OcpiError.notFound();
    return connector;
  },
};
```

ocpikit checks the token and validates the request before it calls your method, so each method holds only the lookup. `listLocations` receives `offset` and `limit`, always set, and returns one page of locations and the total number. ocpikit adds the pagination headers to the response. See [Implement handlers](guides/handlers.md).

## Step 3: Create the server

The server receives requests from partners, checks them and passes them to your handlers. It also registers partners.

```ts
const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  baseUrl: `http://localhost:${port}/ocpi`, // the URL that partners call
  identities: [{ country_code: "IN", party_id: "ACM", role: "CPO", business_details: { name: "Acme Charging" } }], // who you are
  registry: memoryPlatformRegistry(), // stores your connections; use your database in production
  handlers: { locations: { sender: locations } },
  httpsOnly: false, // only because everything is on this machine
});

createServer(toNodeHandler(server)).listen(port);
```

| Setting | Description |
|---|---|
| [`ocpiVersion`](reference/configuration.md#ocpiversion) | The OCPI version to use |
| [`baseUrl`](reference/configuration.md#baseurl) | The public URL of your OCPI server |
| [`identities`](reference/configuration.md#identities) | Your own party: its country code, party id, role and business details. A company with two roles lists two parties |
| [`registry`](reference/configuration.md#registry) | Stores your connections and their tokens. [`memoryPlatformRegistry()`](reference/platform-registry.md#memoryplatformregistry) loses them when the process ends |
| [`handlers`](reference/configuration.md#handlers) | Your handlers, by module and side |
| [`httpsOnly`](reference/configuration.md#httpsonly) | Allows only HTTPS URLs by default. It is turned off here, because both platforms run on `localhost` |

This CPO only receives requests, so it needs no client. The eMSP creates one in step 7 to send requests.

[`toNodeHandler`](reference/server.md#tonodehandler) connects the server to Node's `http` module. For other frameworks, see [Mount and start the server](guides/configure.md#mount-and-start-the-server).

## Step 4: Create an invite

Two OCPI platforms connect through [registration](concepts/platforms-and-parties.md#registration). It starts with a versions URL and a one-time token, which one company sends to the other outside OCPI, for example by email. In ocpikit, this is called an invite.

```ts
// An invite is your versions URL and a one-time token. You send it to the eMSP
// outside OCPI. Here, it is written to a file that only you can read.
const { versionsUrl, token } = await server.createInvite({ name: "Volt Mobility" });
writeFileSync(new URL("invite.json", import.meta.url), JSON.stringify({ versionsUrl, token }), { mode: 0o600 });
console.log(`CPO serving ${server.config.baseUrl}; the invite for Volt Mobility is in invite.json`);
```

`name` is an optional label for the partner. [`createInvite`](reference/server.md#createinvite) also returns a `platformId`, which you need later to manage the connection. The example writes the invite to a file that only you can read, because the token is a secret.

## Step 5: Run the CPO

```bash
node --conditions=ocpikit-source examples/quickstart/cpo.ts
```

```text
CPO serving http://localhost:4100/ocpi; the invite for Volt Mobility is in invite.json
```

Keep it running. The `--conditions` option is needed only in the repository, where it loads ocpikit from its source code.

> **Note:** If port 4100 or 4200 is in use, set `CPO_PORT` or `EMSP_PORT` to another port, for example `CPO_PORT=4101 node ...`.

Requests without a token are refused. To see this, run the following command in a second terminal:

```bash
curl -i http://localhost:4100/ocpi/versions
```

```http
HTTP/1.1 401 Unauthorized
content-type: application/json

{"status_code":2000,"status_message":"Unknown or missing token","timestamp":"2026-12-25T17:11:44.153Z"}
```

This is an OCPI response. It contains its own `status_code` in addition to the HTTP status. Some headers are omitted here.

## Step 6: Create the eMSP

`emsp.ts` has the same structure. An eMSP owns the tokens of its drivers, such as RFID cards, so it implements the sender side of the Tokens module:

```ts
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { OcpiConfig } from "@evpanda/ocpikit";
import { CiString, createOcpiClient, createOcpiServer, DateTime, memoryPlatformRegistry, notImplemented } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import type * as ocpi from "@evpanda/ocpikit/v221";

const port = Number(process.env.EMSP_PORT ?? 4200);

// Use your database in a real eMSP. These are the cards and app accounts of your drivers.
const cards: ocpi.Token[] = [
  {
    country_code: "IN",
    party_id: CiString.of("VLT"),
    uid: CiString.of("04A1B2C3D4E5F6"),
    type: "RFID",
    contract_id: CiString.of("IN-VLT-C00000001"),
    issuer: "Volt Mobility",
    valid: true,
    whitelist: "ALWAYS",
    last_updated: DateTime.now(),
  },
];

// An eMSP owns its tokens, so it implements the sender side of Tokens. CPOs read
// the tokens from it. authorizeToken is optional in OCPI. Implement an optional
// method or set it to notImplemented.
const tokens: ocpi.TokensSender = {
  listTokens: (req) => ({ items: cards.slice(req.query.offset, req.query.offset + req.query.limit), total: cards.length }),
  authorizeToken: notImplemented,
};
```

`authorizeToken` is optional in OCPI. You must either implement an optional method or set it to [`notImplemented`](reference/request.md#notimplemented), so that none is omitted by mistake.

The eMSP also needs a server, because the CPO sends requests to it during registration. The settings that the server has in common with the client of the next step are in one object, `config`:

```ts
// The settings that the server and the client have in common.
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities: [{ country_code: "IN", party_id: "VLT", role: "EMSP", business_details: { name: "Volt Mobility" } }],
  registry: memoryPlatformRegistry(),
  httpsOnly: false, // only because everything is on this machine
};

const server = createOcpiServer({
  ...config,
  baseUrl: `http://localhost:${port}/ocpi`,
  handlers: { tokens: { sender: tokens } },
});

// The CPO sends requests to the eMSP during registration, so the eMSP needs a server too.
const http = createServer(toNodeHandler(server)).listen(port);
```

## Step 7: Register and read the locations

```ts
// Accepting the CPO's invite performs the complete registration.
const invite = JSON.parse(readFileSync(new URL("invite.json", import.meta.url), "utf8"));
const platform = await server.acceptInvite(invite, { name: "Acme Charging" });
console.log(`${platform.name} is ${platform.status}, on OCPI ${platform.version}`);

// The client sends requests to partners.
const client = createOcpiClient(config);

// Read a list one page at a time. A call returns a result: its outcome says
// whether the answer was read. Then data holds the page's locations, and
// page.next is the next page, undefined on the last one. The other outcomes
// have no data, and their fields say why.
const cpo = client.party({ country_code: "IN", party_id: "ACM" });
let next: string | undefined;
do {
  const result = await cpo.locations.listLocations({ next });
  if (result.outcome === "unreachable") throw new Error(`unreachable: ${result.message}`);
  if (result.outcome === "unreadable") throw new Error(`unreadable: ${result.issues.map((i) => `${i.rule}: ${i.message}`).join("; ")}`);
  if (result.outcome === "refused")
    throw new Error(`refused: HTTP ${result.httpStatus}, OCPI ${result.ocpiStatus ?? "none"}${result.message ? `, ${result.message}` : ""}`);
  for (const location of result.data) console.log(`${location.id}: ${location.name}, ${location.city}`);
  next = result.page.next;
} while (next);

http.close();
```

[`acceptInvite`](reference/server.md#acceptinvite) registers the two platforms with each other, and returns the CPO's platform.

The client has the same platform registry as the server, so it finds the CPO that the server has registered. [`client.party`](reference/client.md#party) provides every OCPI operation as a method. You identify a partner by its country code and party id. Its role is optional, because the operation already says where the request goes.

Every call returns a [`ClientResult`](reference/types.md#clientresult). Its `outcome` is `valid` or `invalid` when the CPO answered and the answer was read: then `data` holds what the call reads, here one page of locations. An `invalid` result has issues, which are in `issues`. The other outcomes have no data, and the error that the example throws says why: the reason that there is no response (`unreachable`), the [rule](reference/validation.md#rules-of-a-response) that the response breaks, such as `not_json` (`unreadable`), or the HTTP status, the OCPI status and the message of the CPO (`refused`). See [Use the result](guides/send-requests.md#use-the-result).

`listLocations` returns one page. To read the complete list, repeat the call with `page.next` until it is `undefined`. All lists in ocpikit work this way. See [Read a list](guides/send-requests.md#read-a-list).

## Step 8: Run the eMSP

Run the eMSP in the second terminal, while the CPO is running:

```bash
node --conditions=ocpikit-source examples/quickstart/emsp.ts
```

```text
ocpikit: sent GET http://localhost:4100/ocpi/versions, got 200
ocpikit: sent GET http://localhost:4100/ocpi/2.2.1, got 200
ocpikit: received GET /ocpi/versions, answered 200
ocpikit: received GET /ocpi/2.2.1, answered 200
ocpikit: sent POST http://localhost:4100/ocpi/2.2.1/credentials, got 200
Acme Charging is REGISTERED, on OCPI 2.2.1
ocpikit: sent GET http://localhost:4100/ocpi/2.2.1/locations, got 200
BLR-01: Indiranagar Hub, Bengaluru
```

The lines that start with `ocpikit:` are the request log. `sent` is a request that the eMSP sends, and `received` is a request that it receives. Each line ends with the HTTP status.

| Lines | Description |
|---|---|
| 1 and 2 | The eMSP reads the CPO's versions and endpoints, with the token of the invite |
| 3 and 4 | The CPO reads the eMSP's versions and endpoints |
| 5 | The eMSP sends its credentials, and receives a new token |
| 6 | The registration is complete |
| 7 | The eMSP requests the locations |
| 8 | The location that was returned |

Neither file contains code for the five requests of the registration: ocpikit sends and answers them, and saves the new tokens in the platform registry of each side.

The terminal of the CPO shows the same requests from the other side:

```text
ocpikit: received GET /ocpi/versions, answered 200
ocpikit: received GET /ocpi/2.2.1, answered 200
ocpikit: sent GET http://localhost:4200/ocpi/versions, got 200
ocpikit: sent GET http://localhost:4200/ocpi/2.2.1, got 200
ocpikit: received POST /ocpi/2.2.1/credentials, answered 200
ocpikit: received GET /ocpi/2.2.1/locations, answered 200
```

It also contains the line `ocpikit: received GET /ocpi/versions, answered 401`, which is the `curl` request from step 5.

> **Note:** An invite can be used only once. To run the eMSP again, restart the CPO to create a new invite. Otherwise, `acceptInvite` throws a [`PlatformError`](reference/errors.md#platformerror) that ends with `answered 2000: Unknown or missing token`.

## Run the files in your own project

[Install ocpikit](installation.md) in your project, and set `"type": "module"` in your `package.json`. You can then run the files without the `--conditions` option:

```bash
node cpo.ts
```

## Build a CPO

The CPO in this tutorial serves one location from memory. A complete CPO uses a database, serves more modules, and sends updates to eMSPs. Build it in this order:

| Step | Guide | Example |
|---|---|---|
| 1. Store your connections in a database | [Implement the platform registry](guides/platform-registry.md) | [`registry.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/registry.ts) |
| 2. Serve your locations and tariffs | [Implement handlers](guides/handlers.md), [Generate EVSE and contract ids](guides/ids.md#make-an-evse-id-as-a-cpo), [Check a tariff](guides/check-tariffs.md) | [`handlers/locations.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/handlers/locations.ts), [`handlers/tariffs.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/handlers/tariffs.ts), [`cli/seed.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/cli/seed.ts) |
| 3. Receive the tokens of drivers who may charge | [Implement handlers](guides/handlers.md) | [`handlers/tokens.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/handlers/tokens.ts) |
| 4. Send the status of EVSEs and sessions as it changes | [Send requests](guides/send-requests.md) | [`push/locations.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/push/locations.ts), [`push/sessions.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/push/sessions.ts) |
| 5. Price each session and send its CDR | [Calculate CDR costs](guides/costs.md#price-a-cdr-as-a-cpo), [Send a CDR](guides/send-requests.md#send-a-cdr) | [`chargers.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/chargers.ts), [`push/cdrs.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/push/cdrs.ts), [`handlers/cdrs.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/handlers/cdrs.ts) |
| 6. Start and stop sessions on request | [Send and receive commands](guides/commands.md) | [`handlers/commands.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/handlers/commands.ts), [`push/commands.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/push/commands.ts) |
| 7. Prepare for production | [Production checklist](guides/production.md) |  |

The complete application is in [`examples/cpo/`](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/cpo). It uses SQLite.

## Build an eMSP

The eMSP in this tutorial reads the locations once. A complete eMSP keeps its copy up to date, shares its drivers' tokens, and receives sessions and CDRs. Build it in this order:

| Step | Guide | Example |
|---|---|---|
| 1. Store your connections in a database | [Implement the platform registry](guides/platform-registry.md) | [`registry.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/registry.ts) |
| 2. Read the locations and tariffs of each CPO | [Read a list](guides/send-requests.md#read-a-list) | [`pull.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/pull.ts) |
| 3. Receive their updates | [Implement handlers](guides/handlers.md) | [`handlers/locations.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/handlers/locations.ts), [`handlers/tariffs.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/handlers/tariffs.ts) |
| 4. Share your drivers' tokens | [Send requests](guides/send-requests.md), [Generate EVSE and contract ids](guides/ids.md#make-a-contract-id-as-an-emsp) | [`handlers/tokens.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/handlers/tokens.ts), [`push/tokens.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/push/tokens.ts), [`cli/seed.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/cli/seed.ts) |
| 5. Receive sessions and CDRs | [Implement handlers](guides/handlers.md), [Check a CDR as an eMSP](guides/costs.md#check-a-cdr-as-an-emsp) | [`handlers/sessions.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/handlers/sessions.ts), [`handlers/cdrs.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/handlers/cdrs.ts) |
| 6. Start and stop sessions from your app | [Send and receive commands](guides/commands.md) | [`push/commands.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/push/commands.ts), [`handlers/commands.ts`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/handlers/commands.ts) |
| 7. Prepare for production | [Production checklist](guides/production.md) |  |

The complete application is in [`examples/emsp/`](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/emsp). It uses MongoDB.

> **Note:** Serve only the modules you support. When you add one later, [renew the credentials](guides/registration.md#renew-credentials) so that connected partners receive the new endpoint.

## Next steps

| Goal | Page |
|---|---|
| Understand the main concepts | [Platforms, parties and identities](concepts/platforms-and-parties.md) |
| Host several CPOs on one system | [Host several CPOs](guides/configure.md#host-several-cpos) |
| Reach many partners through one connection | [Connect through a hub](guides/registration.md#connect-through-a-hub) |
| Find the method for an OCPI operation | [Modules and methods](reference/methods.md) |
