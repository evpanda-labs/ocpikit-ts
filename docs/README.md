# Documentation

The documentation of ocpikit for TypeScript, in reading order: how to build a CPO or an eMSP with it, and every method, setting and type. If you are new to ocpikit, start with the Introduction and the Quickstart, which runs a CPO and an eMSP on your machine. The code on these pages imports OCPI 2.2.1 as `ocpi`, as [Import paths](installation.md#import-paths) shows.

## Getting started

| Page | Description |
|---|---|
| [Introduction](introduction.md) | What ocpikit is, how it works and what you provide |
| [Installation](installation.md) | Requirements, installation and import paths |
| [Quickstart](quickstart.md) | Run a CPO and an eMSP on your machine, and see the steps to build your own |

## Concepts

| Page | Description |
|---|---|
| [OCPI overview](concepts/ocpi-overview.md) | Roles, modules, a typical charging session, and the message format |
| [Architecture and scope](concepts/architecture.md) | Where ocpikit sits in your stack, what it handles and what it does not |
| [Platforms, parties and identities](concepts/platforms-and-parties.md) | How ocpikit models companies, connections, registration and hubs, and each topology |
| [Request lifecycle](concepts/request-lifecycle.md) | Every step of a request, with authentication and validation |

## Guides

| Page | Description |
|---|---|
| [Configure the client and server](guides/configure.md) | What each one does, and how to create, start and use them |
| [Implement the platform registry](guides/platform-registry.md) | Store your connections, and authenticate partners |
| [Implement handlers](guides/handlers.md) | Serve your data, and store what partners send |
| [Register with a partner](guides/registration.md) | Create or accept an invite, renew credentials, end a connection, and use a hub |
| [Act as a hub](guides/hub.md) | Connect many platforms, and forward, broadcast and list what they send |
| [Send requests](guides/send-requests.md) | Send objects, read lists and handle errors |
| [Send and receive commands](guides/commands.md) | Start and stop sessions remotely, and handle the result that arrives later |
| [Create and validate objects](guides/objects.md) | Create, validate, update and store OCPI objects, and add your own rules |
| [Add middleware and hooks](guides/middleware.md) | Run your own code around requests and calls, and use your own logger or authentication |
| [Generate EVSE and contract ids](guides/ids.md) | Make the `evse_id` of an EVSE and the `contract_id` of a token in OCPI's format, with a chosen or random instance |
| [Check a tariff](guides/check-tariffs.md) | Find the problems in a tariff that validation cannot see, before you publish it |
| [Check charging periods](guides/check-charging-periods.md) | Find the problems in the charging periods of a session or a CDR, before you send or price it |
| [Calculate CDR costs](guides/costs.md) | Every step of the calculation, rounding, assumptions, options, examples and use in production |
| [Follow the OCPI rules for your data](guides/ocpi-rules.md) | The basic OCPI rules that ocpikit cannot check for you: times, `last_updated`, `PUT` and `PATCH`, ids, objects taken out of use, CDRs, the order of lists and missed updates |
| [Production checklist](guides/production.md) | What to check before you go live, how to monitor events, and how to test your handlers |

## API reference

| Page | Description |
|---|---|
| [Modules and methods](reference/methods.md) | The method name for every OCPI operation |
| [Configuration options](reference/configuration.md) | Every setting of `createOcpiClient` and `createOcpiServer` |
| [Client API](reference/client.md) | Every call, with its arguments, result and errors |
| [Server API](reference/server.md) | Every method of the server |
| [Request and handler types](reference/request.md) | The types of handlers, middleware, hooks, authentication and logging |
| [Platform registry interface](reference/platform-registry.md) | The six methods, the one a hub adds, and the fields of a platform and a party |
| [Types](reference/types.md) | OCPI types, and everything you can import |
| [OCPI 2.2.1 modules](reference/modules-2.2.1.md) | Every handler interface and operation of OCPI 2.2.1 |
| [OCPI 2.3.0 modules](reference/modules-2.3.0.md) | Every handler interface and operation of OCPI 2.3.0 |
| [Validation rules](reference/validation.md) | Every built-in rule, and the format of an issue |
| [Ids](reference/ids.md) | `evseId` and `contractId`: the format of an EVSE id and a contract id, and every option |
| [Cost calculation](reference/pricing.md) | `calculateCost`: its input, its result, its issues and its errors |
| [Tariff checks](reference/tariff-checks.md) | `checkTariff`: every rule, and what is not reported |
| [Charging period checks](reference/charging-period-checks.md) | `checkChargingPeriods`: every rule, what `calculateCost` does with each, and what is not reported |
| [Events](reference/events.md) | Every event and its fields |
| [Errors and error codes](reference/errors.md) | Every error class and code |
| [Troubleshooting](troubleshooting.md) | Common errors, their causes and solutions |

Two complete example applications are available in [`examples/`](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/README.md): a CPO on SQLite and an eMSP on MongoDB.

To contribute to ocpikit, read about [the design that all languages share](https://github.com/evpanda-labs/ocpikit-ts/blob/master/design/framework.md), and [how OCPI is described in OpenAPI](https://github.com/evpanda-labs/ocpikit-ts/blob/master/design/openapi.md).
