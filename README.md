# ocpikit

[![Build](https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml/badge.svg)](https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/evpanda-labs/ocpikit-ts?include_prereleases&sort=semver&label=release)](https://github.com/evpanda-labs/ocpikit-ts/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**[ocpikit.com](https://ocpikit.com)** | **[Documentation](https://ocpikit.com/docs/)**

The open-source TypeScript framework for OCPI.

OCPI (Open Charge Point Interface) is the protocol that connects EV charging networks. With it, a driver of one company can charge at another company's chargers, and the companies exchange charging locations, prices, sessions and billing records.

**Who it is for:** developers who build the OCPI side of an EV charging business: a charge point operator (CPO) that runs chargers, an eMobility service provider (eMSP) that runs a driver app or charging card, or a charging management system that serves several CPOs.

**What it does:** the endpoints, registration, authentication, validation and routing that OCPI requires. You write handlers for the OCPI modules that you support, and keep the data in your own database.

**Where to start:** new to OCPI? Read the [OCPI overview](docs/concepts/ocpi-overview.md), then the [Quickstart](docs/quickstart.md), which runs a CPO and an eMSP on your machine.

Supports OCPI 2.2.1 and 2.3.0. Requires Node.js 22 or later.

## What it covers

| OCPI version | Modules |
|---|---|
| 2.2.1 | Locations, Sessions, CDRs, Tariffs, Tokens, Commands, Charging Profiles and Hub Client Info |
| 2.3.0 | The modules of 2.2.1, Bookings (the Booking 1.1 extension) and Payments. Not Invoice Reconciliation |

- **Roles:** you act as a CPO, an eMSP, an NAP, an NSP, an SCSP or `OTHER`, and one company can have several roles. ocpikit connects to hubs, but does not act as one.
- **Built in:** the versions and credentials endpoints, registration in both directions, routing headers, pagination, and validation of every object that is sent or received.
- **One version for each server:** to offer 2.2.1 and 2.3.0, run a server and a client for each. OCPI 2.1.1 and earlier are not supported.

[OCPI 2.2.1 modules](docs/reference/modules-2.2.1.md) and [OCPI 2.3.0 modules](docs/reference/modules-2.3.0.md) list every operation.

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
  getCdr: (req) => db.cdrs.find(req.fromParty, req.params.cdr_id),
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

## Documentation

- [Documentation](docs/README.md): every page, in reading order
- [Quickstart](docs/quickstart.md): a CPO and an eMSP on your machine, and the steps to build your own
- [API reference](docs/README.md#api-reference): every method, setting, type and error
- [Examples](examples/README.md): a complete CPO on SQLite and a complete eMSP on MongoDB
- [`llms.txt`](llms.txt): the essentials for coding agents. See [Set up your coding agent](docs/installation.md#set-up-your-coding-agent)

From 1.1.0, ocpikit follows semantic versioning: only a major release changes the API in a way that breaks your code. Report a bug in the [issues](https://github.com/evpanda-labs/ocpikit-ts/issues), and a security problem as [`SECURITY.md`](SECURITY.md) says. To send a change, see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

Copyright 2026 PandaGrid Inc. Licensed under the [Apache License, Version 2.0](LICENSE). OCPI is published by the [EVRoaming Foundation](https://evroaming.org).
