# Installation

This page installs ocpikit and checks that it runs, with one command and one short file. It also lists the import paths, and shows how to point your coding agent at the documentation that ships with the package. Install the package from npm:

```bash
npm install @evpanda/ocpikit
```

## Requirements

| Requirement | Details |
|---|---|
| Node.js | Version 22 or later. Versions 22, 24 and 26 are tested |
| Module system | ES modules. Set `"type": "module"` in your `package.json`, or use the file extension `.mjs` or `.mts`. For CommonJS, see [Use ocpikit from CommonJS](#use-ocpikit-from-commonjs) |
| TypeScript | Optional. Version 5.6 or later, with `"moduleResolution"` set to `"NodeNext"` or `"Bundler"` |
| Node.js types | For TypeScript projects, `@types/node`. TypeScript 6 and later also require `"types": ["node"]` in your `tsconfig.json` |

ocpikit has three dependencies, which are installed automatically: `ajv` and `ajv-formats`, which validate objects, and `undici`, whose connection pool lets ocpikit check every address that it connects to.

> **Note:** Bun and Deno work through [`server.fetch`](reference/server.md#fetch), but are not part of the test suite. Cloudflare Workers and other edge runtimes are not supported.

## Import paths

| Import path | Contents |
|---|---|
| `@evpanda/ocpikit` | [`createOcpiClient`](reference/configuration.md#createocpiclient), [`createOcpiServer`](reference/configuration.md#createocpiserver), [`memoryPlatformRegistry`](reference/platform-registry.md#memoryplatformregistry), [`notImplemented`](reference/request.md#notimplemented), [`evseId`](reference/ids.md#evseid) and [`contractId`](reference/ids.md#contractid), `Issue`, the error classes, the data types [`CiString`](reference/types.md#cistring), [`DateTime`](reference/types.md#datetime), [`Decimal`](reference/types.md#decimal) and [`UrlString`](reference/types.md#urlstring), and both OCPI versions as `v221` and `v230` |
| `@evpanda/ocpikit/v221` | OCPI 2.2.1: all objects, enums and handler interfaces as types, and the functions [`validate`](reference/types.md#validate), [`decode`](reference/types.md#decode), [`patch`](reference/types.md#patch), [`withEvse`](reference/types.md#withevse), [`withConnector`](reference/types.md#withconnector), [`only` and `onlyCalls`](reference/types.md#only-and-onlycalls), [`calculateCost`](reference/pricing.md#calculatecost), [`checkTariff`](reference/tariff-checks.md#checktariff) and [`checkChargingPeriods`](reference/charging-period-checks.md#checkchargingperiods) |
| `@evpanda/ocpikit/v230` | The same for OCPI 2.3.0, and [`withCalendar`](reference/types.md#withcalendar) |
| `@evpanda/ocpikit/node` | [`toNodeHandler`](reference/server.md#tonodehandler), which connects a server to Node's `http`, Express or NestJS |

```ts
import { createOcpiServer, memoryPlatformRegistry, OcpiError } from "@evpanda/ocpikit";
import { toNodeHandler } from "@evpanda/ocpikit/node";
import type * as ocpi from "@evpanda/ocpikit/v221";
```

Import the OCPI version that you use as `ocpi`, as every page of this documentation does: `ocpi.Location` is then the Location of OCPI 2.2.1, and the rest of your code names no version. For OCPI 2.3.0, import `@evpanda/ocpikit/v230` as `ocpi`. You can also import the types by name from the same path, or use `v221` and `v230` from `@evpanda/ocpikit`. [Types](reference/types.md) lists all exports.

## Verify the installation

Save this code as `check.mjs` and run it with `node check.mjs`:

```ts
import { createOcpiServer, memoryPlatformRegistry } from "@evpanda/ocpikit";

const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  baseUrl: "https://cpo.example.com/ocpi",
  identities: [{ country_code: "IN", party_id: "ACM", role: "CPO", business_details: { name: "Acme Charging" } }],
  registry: memoryPlatformRegistry(),
  handlers: { tariffs: { sender: { listTariffs: () => ({ items: [], total: 0 }) } } },
  logging: false,
});

// No network is needed: server.fetch takes a Request and returns a Response.
const response = await server.fetch(new Request("https://cpo.example.com/ocpi/versions"));
console.log(response.status, await response.json());
```

The server responds to a request without a token:

```text
401 {
  status_code: 2000,
  status_message: 'Unknown or missing token',
  timestamp: '2026-12-22T13:53:59.478Z'
}
```

## Use ocpikit from CommonJS

`require("@evpanda/ocpikit")` works with Node 22.12 or later. Earlier versions of Node 22 fail with `ERR_REQUIRE_ESM`.

A TypeScript project that compiles to CommonJS, such as many NestJS projects, needs TypeScript 5.8 or later and `"module": "nodenext"`. The settings `node16` and `node18` do not support the import.

## Set up your coding agent

The package includes its documentation, so that a coding agent such as Claude Code, Codex or Cursor can read the pages for the installed version. Add these lines to your project's `AGENTS.md`, or to the file your agent uses, such as `CLAUDE.md`:

```text
## OCPI

This project uses ocpikit for OCPI, the Open Charge Point Interface.
Before you write or change OCPI code, read node_modules/@evpanda/ocpikit/llms.txt,
then the pages it lists for your task, under node_modules/@evpanda/ocpikit/docs/.
They match the installed version. Follow them, not what you remember.
```

`llms.txt` contains the most important information, and lists the page for each topic. It is updated together with the package.

## Install an unreleased version

To use a change that is not released yet, build the package from the repository:

```bash
git clone https://github.com/evpanda-labs/ocpikit-ts.git
cd ocpikit-ts
npm install
npm pack
```

`npm pack` creates the file `evpanda-ocpikit-<version>.tgz`. Install it in your project:

```bash
npm install ../ocpikit-ts/evpanda-ocpikit-1.0.0.tgz
```

> **Note:** Working in the repository requires Node 22.18 or later, because it runs TypeScript directly.

## Next steps

Continue with the [Quickstart](quickstart.md), which registers two platforms with each other on your machine.
