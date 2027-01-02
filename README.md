<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/evpanda-labs/ocpikit-ts/master/.github/logo-dark.svg">
    <img src="https://raw.githubusercontent.com/evpanda-labs/ocpikit-ts/master/.github/logo-light.svg" alt="ocpikit" height="72">
  </picture>
</p>

<p align="center">
The open-source TypeScript framework for OCPI.
</p>

<p align="center">
  <a href="https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml"><img src="https://github.com/evpanda-labs/ocpikit-ts/actions/workflows/build.yml/badge.svg" alt="Build"></a>
  <a href="https://github.com/evpanda-labs/ocpikit-ts/releases"><img src="https://img.shields.io/github/v/release/evpanda-labs/ocpikit-ts?include_prereleases&sort=semver&label=release" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License"></a>
</p>

<p align="center">
  <a href="https://ocpikit.com">Website</a> | <a href="https://ocpikit.com/docs/">Documentation</a> | <a href="https://ocpikit.com/docs/quickstart">Quickstart</a>
</p>

OCPI connects EV charging networks, so that a driver of one company can charge at another company's chargers. ocpikit gives you the OCPI side of your platform: you write handlers for the modules that you support, and it does the protocol work, for OCPI 2.2.1 and 2.3.0.

## Features

<table>
  <tr>
    <td width="50%"><strong>OCPI 2.2.1 and 2.3.0</strong><br>Every module of 2.2.1, and Bookings, Payments and Invoice Reconciliation in 2.3.0. Typed for both sides.</td>
    <td width="50%"><strong>Server and client in one</strong><br>Serve your endpoints and call other platforms. URLs, headers and paging are handled.</td>
  </tr>
  <tr>
    <td><strong>Built-in handshake and auth</strong><br>Connect a platform with an invite. Tokens are exchanged, then checked on every request.</td>
    <td><strong>Validated against the spec</strong><br>Every object is checked, coming in and going out. Each issue names the field and the rule.</td>
  </tr>
  <tr>
    <td><strong>CDR cost calculator</strong><br>Price a session from its tariff and charging periods, and catch the errors in either.</td>
    <td><strong>Open to your own code</strong><br>Plug in middleware, hooks, rules and your logger. A correlation id follows each flow.</td>
  </tr>
</table>

## Install

- **Node.js** 22 or later; 22, 24 and 26 are tested
- **ES modules**, or CommonJS as [Use ocpikit from CommonJS](docs/installation.md#use-ocpikit-from-commonjs) shows
- **TypeScript** 5.6 or later, if you use TypeScript

```bash
npm install @evpanda/ocpikit
```

## Example

A CPO that serves its tariffs to eMSPs, and sends them CDRs. `config` holds your OCPI version, your company and your database.

```ts
import { createServer } from "node:http";
import { createOcpiClient, createOcpiServer } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";

// Partners call you: one handler for each module that you serve.
const server = createOcpiServer({
  ...config,
  baseUrl,
  handlers: { tariffs: { sender: { listTariffs: (req) => db.tariffs.page(req.query) } } },
});
createServer(toNodeHandler(server)).listen(8080);

// You call your partners: send the CDR when a session ends.
const client = createOcpiClient(config);
await client.party(volt).cdrs.postCdr(cdr);
```

Two complete apps, a CPO on SQLite and an eMSP on MongoDB, are in [`examples/`](examples/README.md).

## Guides by role

- A CPO or an eMSP: [A CPO and an eMSP](docs/concepts/platforms-and-parties.md#a-cpo-and-an-emsp), and the [example apps](examples/README.md)
- A company that is both: [A company that is both](docs/concepts/platforms-and-parties.md#a-company-that-is-both)
- A CMS that hosts several CPOs: [A CMS that hosts several CPOs](docs/concepts/platforms-and-parties.md#a-cms-that-hosts-several-cpos)
- A roaming hub: [Act as a hub](docs/guides/hub.md)
- New to OCPI: the [OCPI overview](docs/concepts/ocpi-overview.md), then the [Quickstart](docs/quickstart.md)

## With a coding agent

The package includes its docs and [`llms.txt`](llms.txt), so Claude Code, Codex or Cursor read the pages of the version you installed. [Set up your coding agent](docs/installation.md#set-up-your-coding-agent) gives the lines to add to your `AGENTS.md`.

To also give your agent OCPI itself, add the [OCPI skill](https://github.com/evpanda-labs/ocpi-skill): the protocol's rules and flows, and every module's endpoints, objects and enums, for 2.2.1 and 2.3.0. In Claude Code:

```text
/plugin marketplace add evpanda-labs/ocpi-skill
/plugin install ocpi@ocpi-skill
```

It also works in Codex, Cursor, GitHub Copilot and other agents that read skills. Its [README](https://github.com/evpanda-labs/ocpi-skill#install) shows how to add it there.

## Documentation

- [Every page](docs/README.md), in reading order, and the [API reference](docs/README.md#api-reference)
- [Troubleshooting](docs/troubleshooting.md): each error, and what to do

## License

Copyright 2027 PandaGrid Inc. Licensed under the [Apache License, Version 2.0](LICENSE). OCPI is published by the [EVRoaming Foundation](https://evroaming.org).
