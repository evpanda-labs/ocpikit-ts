# ocpikit

[![Build](https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml/badge.svg)](https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/evpanda-labs/ocpikit-ts?include_prereleases&sort=semver&label=release)](https://github.com/evpanda-labs/ocpikit-ts/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**[ocpikit.com](https://ocpikit.com)** | **[Documentation](https://ocpikit.com/docs/)**

The open-source TypeScript framework for OCPI.

ocpikit provides the endpoints, registration, authentication, validation and routing. You write handlers for the OCPI modules that you support.

Supports OCPI 2.2.1 and 2.3.0. Requires Node.js 22 or later.

## Install

```bash
npm install @evpanda/ocpikit
```

## Example

An eMSP that receives CDRs from CPOs, and reads their locations:

```ts
import { createServer } from "node:http";
import type { OcpiConfig, v221 } from "@evpanda/ocpikit";
import { createOcpiClient, createOcpiServer, memoryPlatformRegistry } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";

// The settings that the server and the client have in common.
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities: [{ country_code: "IN", party_id: "VLT", role: "EMSP", business_details: { name: "Volt Mobility" } }],
  registry: memoryPlatformRegistry(), // use your database in production
};

// The server receives requests from partners, and passes them to your handlers.
const cdrs: v221.CDRsReceiver = {
  postCdr: (_req, cdr) => db.cdrs.save(cdr),
  getCdr: (req) => db.cdrs.find(req.fromParty, req.params.cdr_id),
};
const server = createOcpiServer({ ...config, baseUrl: "https://emsp.example.com/ocpi", handlers: { cdrs: { receiver: cdrs } } });
createServer(toNodeHandler(server)).listen(8080);

// Register with a CPO from its invite. The client then sends requests to it.
await server.acceptInvite({ versionsUrl: "https://cpo.example.com/ocpi/versions", token: "token-from-the-cpo" });
const client = createOcpiClient(config);
const { items } = await client.party({ country_code: "IN", party_id: "ACM" }).locations.listLocations();
```

## Documentation

- [Documentation](docs/README.md): every page, in reading order
- [Quickstart](docs/quickstart.md): a CPO and an eMSP on your machine, and the steps to build your own
- [API reference](docs/README.md#api-reference): every method, setting, type and error
- [Examples](examples/README.md): a complete CPO on SQLite and a complete eMSP on MongoDB
- [`llms.txt`](llms.txt): the essentials for coding agents. See [Set up your coding agent](docs/installation.md#set-up-your-coding-agent)

ocpikit follows semantic versioning: only a major release changes the API in a way that breaks your code. Report a bug in the [issues](https://github.com/evpanda-labs/ocpikit-ts/issues), and a security problem as [`SECURITY.md`](SECURITY.md) says. To send a change, see [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

Copyright 2026 PandaGrid Inc. Licensed under the [Apache License, Version 2.0](LICENSE). OCPI is published by the [EVRoaming Foundation](https://evroaming.org).
