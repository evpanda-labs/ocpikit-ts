# OCPI overview

OCPI (Open Charge Point Interface) is the protocol that EV charging companies use to exchange data. This page explains the parts of the specification that you need to build with ocpikit, and which of them ocpikit handles for you. If you already know OCPI, continue with [Architecture and scope](architecture.md).

## Roles

Two roles account for most OCPI traffic:

- A **CPO** (charge point operator) operates charging stations.
- An **eMSP** (eMobility service provider) provides drivers with an app or a card to charge with.

With roaming, the drivers of one eMSP can charge at the stations of many CPOs. For this, the two companies exchange station data, prices, tokens, charging sessions and billing records. OCPI defines how.

```text
 driver ── app or card ──> eMSP platform <──── OCPI ────> CPO platform ── OCPP ──> chargers
```

OCPI connects platforms to each other. It is separate from OCPP, which connects a CPO's platform to its chargers.

OCPI defines further roles:

| Role | Description |
|---|---|
| NSP | Navigation service provider. Shows charging locations to drivers |
| NAP | National access point. A national database of charging locations |
| SCSP | Smart charging service provider |
| Hub | Forwards messages between many platforms. See [Hubs](platforms-and-parties.md#hubs) |
| PTP | Payment terminal provider, introduced with the Payments module in 2.3.0 |

> **Note:** OCPI has no `Role` value for a PTP. ocpikit lets a party in any role implement the sender side of Payments, so a company that is only a PTP registers with the role `OTHER`.

## Modules

OCPI groups its data into modules. Each module has two interfaces, or sides. The party that owns the data implements the **sender** interface, and the party that receives it implements the **receiver** interface.

### Two kinds of modules

OCPI has two kinds of modules:

| Kind | Modules | Purpose | In ocpikit |
|---|---|---|---|
| Configuration modules | Versions, Credentials and Hub Client Info | Connect platforms to each other: versions and endpoints, registration and tokens, and the parties behind a hub | Built in |
| Functional modules | Every other module, such as Locations, Sessions and CDRs | Exchange the data of charging | You implement them with [handlers](../guides/handlers.md) |

ocpikit implements the configuration modules completely, so they need no code of yours: it serves them, performs the registration in both directions, and saves the parties that a hub reports. You implement only the functional modules that you support. Requests to configuration modules are never forwarded by a hub, so they carry no routing headers.

You can still extend or replace parts of the configuration modules:

| Part | What you can do |
|---|---|
| Registration | Start it, renew it and end it with the methods of the server. See [Register with a partner](../guides/registration.md) |
| Authentication | Replace the token lookup with your own function. See [Use custom authentication](../guides/middleware.md#use-custom-authentication) |
| Hub Client Info | Add your own receiver handler. ocpikit still saves the parties, and then calls your handler. See [`handlers`](../reference/configuration.md#handlers) |

These are the functional modules:

| Module | Purpose | Sender | Receiver |
|---|---|---|---|
| Locations | Charging stations, their EVSEs and connectors, and live availability | CPO, NAP | eMSP, NSP, NAP |
| Tariffs | Prices | CPO, NAP | eMSP, NSP, NAP |
| Tokens | The cards and app accounts of drivers | eMSP | CPO |
| Sessions | Charging sessions in progress | CPO | eMSP, SCSP |
| CDRs | Charge detail records: the final, billable record of each session | CPO | eMSP |
| Commands | Starting and stopping sessions remotely, reservations, and unlocking connectors | eMSP | CPO |
| Charging Profiles | Limits for smart charging | eMSP, SCSP | CPO |
| Bookings (2.3.0) | Reservations of chargers for a time slot | CPO | eMSP |
| Payments (2.3.0) | Payment terminals at stations | PTP | CPO |
| Invoice Reconciliation (2.3.0) | The CDRs that each invoice bills | CPO or eMSP, whoever sends the invoice | The other |

An EVSE is the part of a station that charges one vehicle at a time. A location has one or more EVSEs, and an EVSE has one or more connectors.

In the configuration module Hub Client Info, a hub is the sender, and every other party can be a receiver.

[Modules and methods](../reference/methods.md) lists every operation of each module.

### Modules in a typical charging session

1. **Locations and Tariffs.** The CPO publishes its stations and prices, and the eMSP shows them in its app.
2. **Tokens.** The eMSP shares its drivers' tokens, so that the CPO knows who may charge.
3. **Commands.** The driver starts charging in the app, and the eMSP asks the CPO to start the session. If the driver uses a card at the charger, no command is needed.
4. **Sessions.** The CPO sends updates while the vehicle charges.
5. **CDRs.** The CPO sends the final record, which both companies use for billing.

## Communication model

Each platform is both a server and a client. A CPO provides its locations for eMSPs to read, and sends its sessions and CDRs to the eMSP. All communication is REST with JSON over HTTPS.

```text
     eMSP platform                                 CPO platform
 ┌───────────────────┐   tokens, commands     ┌───────────────────┐
 │ OCPI server       │ ─────────────────────> │ OCPI server       │
 │ OCPI client       │ <───────────────────── │ OCPI client       │ ── OCPP ──> chargers
 └───────────────────┘   locations, tariffs,  └───────────────────┘
                         sessions, CDRs
```

Data moves in two ways:

- **Push.** The owner sends each change to the receiver as it happens, with `PUT`, `PATCH` or `POST`. See [Send an update](../guides/send-requests.md#send-an-update).
- **Pull.** The receiver reads a paginated list with `GET`, optionally filtered by `date_from` and `date_to`. See [Read a list](../guides/send-requests.md#read-a-list).

Most platforms use both: push for immediate updates, and a regular pull to find the updates that were lost.

OCPI pages a list with the query parameters `offset` and `limit`, and the headers `Link` and `X-Total-Count`. ocpikit reads and writes them for you: a list handler returns one page and a total, and a list call returns one page with the link to the next.

## Response format

Every OCPI response has the same format. The requested object or list is in `data`:

```json
{
  "data": [{ "version": "2.2.1", "url": "http://localhost:4100/ocpi/2.2.1" }],
  "status_code": 1000,
  "status_message": "Success",
  "timestamp": "2026-12-22T13:38:45.501Z"
}
```

The result of a request is in `status_code`, which is separate from the HTTP status:

| `status_code` | Meaning | Examples |
|---|---|---|
| 1000 to 1999 | Success | 1000 success |
| 2000 to 2999 | Client error: the request cannot be processed as sent | 2001 invalid or missing parameters, 2003 unknown location, 2004 unknown token |
| 3000 to 3999 | Server error: the request was valid, but the server could not process it | 3000 generic server error, 3002 unsupported version |
| 4000 to 4999 | Hub error: the hub could not deliver the request | 4001 unknown receiver, 4002 timeout, 4003 receiver not connected |

If the server can read a request, the response has HTTP status 200, even if the result is an error. Other HTTP statuses are used only for specific cases, such as 400 for malformed JSON, 401 for an unknown credentials token and 404 for an object that does not exist.

ocpikit writes this envelope on your server: your handler returns the object, and an [`OcpiError`](../reference/errors.md#ocpierror) that it throws sets `status_code` and the HTTP status. ocpikit also checks `status_code` for you: the outcome of a call is `refused` if the request did not succeed, and `ocpiStatus` holds the code. See [Handle errors](../guides/send-requests.md#handle-errors), and [OCPI status codes](../reference/errors.md#ocpi-status-codes) for every code.

## Versions and endpoints

Each platform has a **versions URL**, which returns the OCPI versions that it supports. Each version has a URL for its **version details**, which list the platform's **endpoints**: the URL of every module interface that it implements.

Platforms read each other's endpoints during [registration](platforms-and-parties.md#registration). ocpikit serves your versions URL and version details from the handlers that you configure, and saves the partner's endpoints in your platform registry.

## The specification

OCPI is published by the [EVRoaming Foundation](https://evroaming.org). The full text is available in [the specification's repository](https://github.com/ocpi/ocpi).
