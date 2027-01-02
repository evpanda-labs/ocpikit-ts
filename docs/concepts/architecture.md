# Architecture and scope

ocpikit is the OCPI layer of your application: you write the handlers and calls that carry your data, and ocpikit does the protocol work between them and your partners. This page describes where it sits in your stack, what it handles, what you provide, and what is out of scope.

## Where ocpikit fits

```text
 ┌──────────────────────────────────────────────────────────────┐
 │  Your application                                            │
 │  charger management, driver accounts, pricing, billing       │
 ├──────────────────────────────────────────────────────────────┤
 │  Your OCPI integration                                       │
 │  handlers, calls, hooks, middleware, platform registry       │
 ├──────────────────────────────────────────────────────────────┤
 │  ocpikit                                                     │
 │  registration, authentication, routing, validation           │
 ├──────────────────────────────────────────────────────────────┤
 │  HTTP server                                                 │
 │  Node http, Express, NestJS, Hono                            │
 └──────────────────────────────────────────────────────────────┘
                               ▲
                               │  OCPI 2.2.1 or 2.3.0 over HTTPS
                               ▼
              Partner platforms: CPOs, eMSPs and hubs
```

ocpikit is a library that runs inside your Node.js process. It needs no separate service, no configuration file and no database of its own. You mount it on the web framework that you already use. It stores your connections through an interface that you implement on your database.

## Client and server

An OCPI platform both receives and sends requests, so ocpikit has two objects:

| Object | Created with | Responsibility |
|---|---|---|
| Server | [`createOcpiServer`](../reference/configuration.md#createocpiserver) | Receives requests from partners, passes them to your handlers, and manages registration |
| Client | [`createOcpiClient`](../reference/configuration.md#createocpiclient) | Sends requests to partners |

Each one has its own configuration. They work together through the platform registry: the server saves the connections to your partners there, and the client reads them. The client can also be used alone, for example in a background job that sends CDRs. See [Configure the client and server](../guides/configure.md).

## What ocpikit handles

None of these needs code of yours. Each link leads to the page that explains it.

| Area | Responsibility |
|---|---|
| [Configuration modules](ocpi-overview.md#two-kinds-of-modules) | Versions, Credentials and Hub Client Info: registration in both directions, and the parties behind a hub |
| [Authentication](request-lifecycle.md#authentication) | Checking the token of every request that you receive, and sending the correct token with every request that you send |
| [Routing](request-lifecycle.md#sender-and-recipient) | URLs, OCPI's routing headers, and finding the platform of a party |
| [Ownership](request-lifecycle.md#authentication) | Refusing objects that do not belong to the partner that sent them |
| [Validation](request-lifecycle.md#validation) | Checking every object that you send or receive against the OCPI schemas and rules |
| Responses | The [response format](ocpi-overview.md#response-format), status codes and HTTP headers |
| Pagination | The headers `Link`, `X-Total-Count` and `X-Limit`, for the lists that you serve and the lists that you [read](../guides/send-requests.md#read-a-list) |
| Failures | [Timeouts](../reference/configuration.md#timeoutms), and [retries](../reference/configuration.md#retry) of `GET` requests |
| [Hubs](platforms-and-parties.md#hubs) | Recognizing a hub, and storing the parties behind it |
| Monitoring | A [request log](../reference/request.md#logging), [events](../reference/events.md), request ids and [correlation ids](../guides/production.md#correlation-ids) |
| Helpers | [Session costs](../guides/costs.md), [tariff checks](../guides/check-tariffs.md), [charging period checks](../guides/check-charging-periods.md) and [EVSE and contract ids](../guides/ids.md) |

## What you provide

| You provide | Purpose |
|---|---|
| [Identities](platforms-and-parties.md#identities) | The companies you represent: one party for each role |
| [Handlers](../guides/handlers.md) | Your implementation of each functional module that you serve, such as Locations or CDRs |
| [Platform registry](../guides/platform-registry.md) | Six methods that store your connections to partners in your database |
| [Calls](../guides/send-requests.md) | The requests that your application sends, and when it sends them |
| [Middleware and hooks](../guides/middleware.md) | Optional. Your own code around each request |

Some decisions depend on your business, and ocpikit leaves them to you:

- **Storage.** Locations, sessions, CDRs and all other data stay in your database.
- **Scheduling.** You decide when to read a list, send a failed request again or renew your credentials.
- **Data visibility.** You decide which sessions and CDRs each partner can read. See [Return a list](../guides/handlers.md#return-a-list).
- **Business rules.** You decide about prices, the authorization of drivers and disputed CDRs.

## Out of scope

- **Routing for a hub.** ocpikit can act as a hub: it registers platforms, serves Hub Client Info and checks what each platform sends and reaches. Forwarding, broadcasting and merging lists are your code. See [Act as a hub](../guides/hub.md).
- **Two topologies.** One connection for several companies of yours, and a hub of yours connected to another hub. See [Not supported](platforms-and-parties.md#not-supported).
- **OCPP.** Communication with chargers is a separate protocol.
- **OCPI 2.1.1 and earlier.** The supported versions are 2.2.1 and 2.3.0.

## Design principles

OCPI leaves several decisions to the implementer. ocpikit makes these choices, and the rest of the documentation builds on them:

| Principle | What this means for you |
|---|---|
| A server and a client use one OCPI version | To support both versions, create a server and a client for each. See [Support both OCPI versions](../guides/configure.md#support-both-ocpi-versions) |
| A connection belongs to one identity | A system that hosts several CPOs has separate connections, and separate tokens, for each. See [Identities](platforms-and-parties.md#identities) |
| A party is reached through one platform | Every call has one destination. See [One platform for each party](platforms-and-parties.md#one-platform-for-each-party) |
| You send a request to a party, not to a platform | Your code does not change when a partner moves behind a hub. See [Hubs](platforms-and-parties.md#hubs) |
| Invalid objects are refused by default | There are no warnings: an object is valid or it is not. See [Validation](request-lifecycle.md#validation) |
| Connections are never deleted | A connection that has ended has the status `SUSPENDED`, so your history stays complete. See [Platforms](platforms-and-parties.md#platforms) |
| Only `GET` requests are retried | A partner may have processed another request even if you received no response, so your code decides whether to send it again. See [Handle errors](../guides/send-requests.md#handle-errors) |
| Tokens stay secret | They do not appear in logs, events, errors or handlers. See [Authentication](request-lifecycle.md#authentication) |
