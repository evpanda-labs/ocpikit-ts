# Introduction

ocpikit is a TypeScript framework for building the OCPI side of a CPO or an eMSP. You write handlers that take and return typed OCPI objects, and ocpikit does the rest of the protocol: the endpoints, registration, tokens, validation, pagination and routing.

## What is OCPI?

OCPI (Open Charge Point Interface) is the protocol that EV charging companies use to exchange data. A CPO (charge point operator) shares its locations, tariffs, charging sessions and billing records. An eMSP (eMobility service provider) shares its drivers' tokens, and starts charging sessions for them. [OCPI overview](concepts/ocpi-overview.md) introduces the protocol.

Much of an OCPI implementation is the same for every company: endpoints, registration, authentication, validation, pagination and routing. ocpikit provides these parts. OCPI's configuration modules, Versions, Credentials and Hub Client Info, which connect two platforms, are built in. You implement only the functional modules that carry your data, such as Locations, Sessions and CDRs. See [Configuration and functional modules](concepts/ocpi-overview.md#two-kinds-of-modules).

## How it works

```text
          Your code                        ocpikit                      Partner platform
 ┌─────────────────────────┐    ┌──────────────────────────┐    ┌──────────────────────┐
 │ Handlers                │ <─ │ Server                   │ <─ │ OCPI client          │
 │ Hooks and middleware    │    │ endpoints, tokens,       │    │                      │
 │                         │    │ validation, responses    │    │                      │
 │ Calls                   │ ─> │ Client                   │ ─> │ OCPI server          │
 │                         │    │ URLs, headers,           │    │                      │
 │ Platform registry       │ <─ │ validation, pagination   │    │                      │
 └─────────────────────────┘    └──────────────────────────┘    └──────────────────────┘
```

You provide four parts:

| Part | Description |
|---|---|
| [Identities](concepts/platforms-and-parties.md#identities) | The companies you represent: one party for each role, with its country code, party id and business details |
| [Handlers](guides/handlers.md) | One object for each functional module you serve, with a method for each operation. A method receives a validated request and returns your data |
| [Platform registry](guides/platform-registry.md) | Six methods that store your connections to partners in your database |
| [Calls](guides/send-requests.md) | Requests to partners, such as `client.party(cpo).locations.listLocations()`, from anywhere in your application |

A handler method receives an object that ocpikit has already checked. This one stores each CDR that a CPO sends:

```ts
const cdrs: ocpi.CDRsReceiver = {
  postCdr: (_req, cdr) => db.cdrs.save(cdr),
  // ...
};
```

You can also add your own code around every request, with [middleware and hooks](guides/middleware.md). ocpikit handles everything else:

- **Registration:** it runs the credentials handshake in both directions, and saves each partner's tokens and endpoints in your platform registry.
- **Tokens:** it checks the token of every request that you receive, and sends the right token with every request that you send.
- **Validation:** it checks every object that arrives or leaves against the OCPI 2.2.1 or 2.3.0 schemas and rules. What is wrong comes back as a list of issues, each with the field and the rule.
- **Lists:** your list handler returns one page and a total, and ocpikit sets `X-Total-Count`, `X-Limit` and the `Link` to the next page. When you read a partner's list, each call returns one page and the link to the next.
- **Failures:** every request that you send has a timeout, and a `GET` is retried after a network error, HTTP 429 or HTTP 5xx. A call returns how it went as a result, and does not throw when the partner refuses or does not respond.

It also calculates the cost of a session, checks tariffs and charging periods, and makes EVSE and contract ids. [Architecture and scope](concepts/architecture.md) contains the complete list.

## What ocpikit does not do

- **It does not store your data.** Locations, sessions and CDRs remain in your own database.
- **It does not schedule jobs.** You decide when to read a list or renew your credentials.
- **It does not route for a hub.** It can connect to one, and act as one: it checks each message, and your code decides where it goes.
- **It does not support OCPI 2.1.1 or OCPP.** OCPP is the protocol between a CPO's platform and its chargers.

## Who should use it

ocpikit is for teams that build the OCPI interface of a CPO, an eMSP, or a charging management system (CMS) that hosts several CPOs. You need experience with TypeScript and HTTP. Prior knowledge of OCPI is not required.

## Next steps

| Goal | Page |
|---|---|
| Try ocpikit on your machine | [Quickstart](quickstart.md) |
| Plan an implementation | [Build a CPO](quickstart.md#build-a-cpo) or [Build an eMSP](quickstart.md#build-an-emsp) |
| Understand the main concepts | [Platforms, parties and identities](concepts/platforms-and-parties.md) |
| Find the method for an OCPI operation | [Modules and methods](reference/methods.md) |

## Versions and stability

ocpikit supports OCPI 2.2.1 and 2.3.0. Each client and server uses one of them.

From 1.1.0, ocpikit follows semantic versioning: only a major release changes the API in a way that breaks your code. A minor release adds features, and a patch release contains only fixes.
