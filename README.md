# ocpikit

[![Build](https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml/badge.svg)](https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/evpanda-labs/ocpikit-ts?include_prereleases&sort=semver&label=release)](https://github.com/evpanda-labs/ocpikit-ts/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**[ocpikit.com](https://ocpikit.com)** | **[Documentation](https://ocpikit.com/docs/)**

The open-source TypeScript framework for OCPI.

You write handlers that take and return typed OCPI objects, and ocpikit does the protocol work around them: the endpoints, the credentials handshake that connects two platforms, tokens, validation, pagination and routing.

OCPI (Open Charge Point Interface) is the protocol that connects EV charging networks. With it, a driver of one company can charge at another company's chargers, and the companies exchange charging locations, prices, sessions and billing records.

**Who it is for:** developers who build the OCPI side of an EV charging business: a charge point operator (CPO) that runs chargers, an eMobility service provider (eMSP) that runs a driver app or charging card, or a charging management system that serves several CPOs.

**What you write:** one handler for each OCPI module that you support, and a platform registry of six methods that keeps your connections. Your data stays in your own database.

**What ocpikit does for you:** it serves the Versions and Credentials endpoints, registers with partners in both directions, checks the token of every request, and validates every object that is sent or received against the OCPI 2.2.1 or 2.3.0 schemas and rules. It answers in OCPI's envelope, sets the routing and pagination headers, and finds the partner's platform from the party you name.

**Where to start:** new to OCPI? Read the [OCPI overview](docs/concepts/ocpi-overview.md), then the [Quickstart](docs/quickstart.md), which runs a CPO and an eMSP on your machine.

Supports OCPI 2.2.1 and 2.3.0. Requires Node.js 22 or later.

## What it covers

| OCPI version | Modules |
|---|---|
| 2.2.1 | Locations, Sessions, CDRs, Tariffs, Tokens, Commands, Charging Profiles and Hub Client Info |
| 2.3.0 | The modules of 2.2.1, Bookings (the Booking 1.1 extension), Payments and Invoice Reconciliation |

- **Roles:** you act as a CPO, an eMSP, an NAP, an NSP, an SCSP or `OTHER`, and one company can have several roles. ocpikit connects to hubs, and can act as one: it checks what each platform sends and reaches, and your code forwards it. See [Act as a hub](docs/guides/hub.md).
- **Closed enums:** ocpikit accepts only the values that OCPI lists, also in the 13 enums that OCPI 2.3.0 leaves open to new values, so that both platforms exchange only values that they both know. See [Closed enums](docs/reference/validation.md#closed-enums).
- **One version for each server:** to offer 2.2.1 and 2.3.0, run a server and a client for each. OCPI 2.1.1 and earlier are not supported.

[OCPI 2.2.1 modules](docs/reference/modules-2.2.1.md) and [OCPI 2.3.0 modules](docs/reference/modules-2.3.0.md) list every operation.

## Features

### Protocol

<details>
<summary><b>Server</b>: one handler for each module that you support.</summary>

ocpikit routes each URL to its operation, checks the token, validates the body, pages lists with the `Link`, `X-Total-Count` and `X-Limit` headers, and answers in OCPI's envelope. It runs on Node.js, Express, Hono, Bun and Deno.

See [Implement handlers](docs/guides/handlers.md).

</details>

<details>
<summary><b>Client</b>: one typed method for each OCPI operation.</summary>

You name a partner by its codes, and each call returns an outcome (`valid`, `invalid`, `unreadable`, `refused` or `unreachable`) with the data and its issues. Lists come one page at a time, a `GET` is retried, and every call has a timeout.

See [Send requests](docs/guides/send-requests.md).

</details>

<details>
<summary><b>Registration</b>: the credentials handshake in both directions.</summary>

It starts from an invite that you create or accept, and covers the renewal and end of a connection. Behind a hub, the parties that it lists are kept up to date.

See [Register with a partner](docs/guides/registration.md).

</details>

<details>
<summary><b>Commands</b>: send a command with one call, and receive its result in a handler.</summary>

ocpikit creates the `response_url` and brings the result to you.

See [Send and receive commands](docs/guides/commands.md).

</details>

### Objects

<details>
<summary><b>Typed objects and validation</b>: a TypeScript type for every object, checked in both directions.</summary>

The types cover both versions. Every object that you send or receive is checked against the OCPI 2.2.1 or 2.3.0 schemas and the rules that OCPI states across fields, and you can add rules of your own. Each issue has a path, a rule and a message.

See [Create and validate objects](docs/guides/objects.md) and [Validation rules](docs/reference/validation.md).

</details>

<details>
<summary><b>Updates by OCPI's rules</b>: <code>patch</code> applies a <code>PATCH</code> to the object you have.</summary>

`withEvse`, `withConnector` and `withCalendar` change one part of it.

See [Update objects](docs/guides/objects.md#update-objects).

</details>

<details>
<summary><b>Costs and checks</b>: price a charging session, and find the problems in its tariff and charging periods.</summary>

`calculateCost` prices a charging session from its charging periods and tariffs, in both versions, and returns the totals of the CDR. `checkTariff` finds the problems in a tariff that its schema cannot see, and `checkChargingPeriods` those in a list of charging periods.

See [Calculate CDR costs](docs/guides/costs.md), [Check a tariff](docs/guides/check-tariffs.md) and [Check charging periods](docs/guides/check-charging-periods.md).

</details>

<details>
<summary><b>Ids</b>: <code>evseId</code> and <code>contractId</code> make ids with the check digit.</summary>

They make EVSE ids and contract ids in the E-mobility ID format.

See [Generate EVSE and contract ids](docs/guides/ids.md).

</details>

### Production

<details>
<summary><b>Middleware and hooks</b>: your own code around every request that you receive or send.</summary>

A rate limit, tracing or an audit log, for example, written once for all handlers.

See [Add middleware and hooks](docs/guides/middleware.md).

</details>

<details>
<summary><b>Logging and events</b>: one log line for every request, without your credentials tokens.</summary>

Each line can go to your own logger instead. You get an event for each refused request, invalid object, retried `GET` and change of a registration.

See [`logging`](docs/reference/configuration.md#logging) and [Events](docs/reference/events.md).

</details>

<details>
<summary><b>Safe in production</b>: with <code>httpsOnly</code>, requests go only to HTTPS URLs on public addresses.</summary>

Bodies have limits on size and depth, every wait has a timeout, and every loop has an end. `httpsOnly` is off by default, for local development.

See the [Production checklist](docs/guides/production.md).

</details>

<details>
<summary><b>Your database</b>: your connections live in a platform registry of six methods that you write.</summary>

You write it for your own database, and your OCPI data stays in your own tables. `memoryPlatformRegistry` is for development and tests.

See [Implement the platform registry](docs/guides/platform-registry.md).

</details>

## Install

```bash
npm install @evpanda/ocpikit
```

## Example

An eMSP that receives CDRs from CPOs, and reads their locations:

```ts
import { createServer } from "node:http";
import type { OcpiConfig } from "@evpanda/ocpikit";
import { createOcpiClient, createOcpiServer, memoryPlatformRegistry } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import type * as ocpi from "@evpanda/ocpikit/v221";

// The settings that the server and the client have in common.
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities: [{ country_code: "IN", party_id: "VLT", role: "EMSP", business_details: { name: "Volt Mobility" } }],
  registry: memoryPlatformRegistry(), // use your database in production
};

// The server receives requests from partners, and passes them to your handlers.
const cdrs: ocpi.CDRsReceiver = {
  postCdr: (_req, cdr) => db.cdrs.save(cdr),
  // The URL can name the CDR's owner before its id. Without it, the owner is the party that asks.
  getCdr: (req) => {
    const { country_code, party_id, cdr_id } = req.params;
    return db.cdrs.find(country_code && party_id ? { country_code, party_id } : req.fromParty, cdr_id);
  },
};
const server = createOcpiServer({ ...config, baseUrl: "https://emsp.example.com/ocpi", handlers: { cdrs: { receiver: cdrs } } });
createServer(toNodeHandler(server)).listen(8080);

// Register with a CPO from its invite. The client then sends requests to it.
await server.acceptInvite({ versionsUrl: "https://cpo.example.com/ocpi/versions", token: "token-from-the-cpo" });
const client = createOcpiClient(config);
const result = await client.party({ country_code: "IN", party_id: "ACM" }).locations.listLocations();
// The outcome says whether the CPO answered and the answer was read: valid, invalid, unreadable, refused or unreachable.
if (result.outcome === "valid") for (const location of result.data) console.log(location.id);
```

The handlers hold only your own logic. ocpikit serves `/ocpi/versions` and the credentials endpoint, checks the CPO's token, validates each CDR before `postCdr` receives it, and answers with OCPI's envelope and the CDR's `Location` header. The client finds the CPO's platform from its codes, sends the token, and validates the locations it reads.

## Documentation

- [Documentation](docs/README.md): every page, in reading order
- [Quickstart](docs/quickstart.md): a CPO and an eMSP on your machine, and the steps to build your own
- [API reference](docs/README.md#api-reference): every method, setting, type and error
- [Examples](examples/README.md): a complete CPO on SQLite and a complete eMSP on MongoDB
- [`llms.txt`](llms.txt): the essentials for coding agents. See [Set up your coding agent](docs/installation.md#set-up-your-coding-agent)

From 1.1.0, ocpikit follows semantic versioning: only a major release changes the API in a way that breaks your code. Report a bug in the [issues](https://github.com/evpanda-labs/ocpikit-ts/issues), and a security problem as [`SECURITY.md`](SECURITY.md) says. To send a change, see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

Copyright 2026 PandaGrid Inc. Licensed under the [Apache License, Version 2.0](LICENSE). OCPI is published by the [EVRoaming Foundation](https://evroaming.org).
