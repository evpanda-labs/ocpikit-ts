# Modules and methods

This page lists the method of every OCPI operation, and how its name is formed. Each operation has one name, which you implement in a [handler](../guides/handlers.md) and call on a partner, and ocpikit turns it into the HTTP method and the URL on both sides.

Handlers implement the functional modules, which carry your data, such as Locations and CDRs. The [configuration modules](../concepts/ocpi-overview.md#two-kinds-of-modules), Versions, Credentials and Hub Client Info, are built in: see [Hub Client Info](#hub-client-info) and [Versions and Credentials](#versions-and-credentials).

## One name for both directions

An eMSP that receives locations implements `putLocation`. A CPO that sends a location calls `putLocation`:

```ts
// eMSP: implement the operation
const locations: ocpi.LocationsReceiver = {
  async putLocation(req, location) {
    await db.locations.save(location);
  },
  // ...with the other methods of the interface
};

// CPO: call the operation
const volt = client.party({ country_code: "IN", party_id: "VLT" });
await volt.locations.putLocation(location);
```

Each module has a sender and a receiver interface. **You implement the interface of your own role, and call the interface of your partner's role.** For the Locations module, that means:

| Your role | You implement | You call |
|---|---|---|
| CPO | The sender interface, such as `listLocations` | The receiver interface, such as `putLocation` |
| eMSP | The receiver interface, such as `putLocation` | The sender interface, such as `listLocations` |

## Naming convention

| OCPI operation | Method name | Examples |
|---|---|---|
| `GET` one object | `get` and the object | `getLocation`, `getSession` |
| `GET` a paginated list | `list` and the objects | `listLocations`, `listCdrs` |
| `PUT`, `PATCH`, `POST`, `DELETE` an object | The HTTP method and the object | `putTariff`, `patchSession`, `postCdr`, `deleteTariff` |
| Send a command | `send` and the command | `sendStartSession` |
| Return the result of a command or a charging profile | `post` and the result | `postCommandResult` |
| `POST` that performs an action | The action and the object | `authorizeToken`, `activateTerminal` |

In the tables below, the last two columns show which interface has the method, and which role implements it. A few methods are in both.

## Locations

| Operation | HTTP | Sender (CPO) | Receiver (eMSP) |
|---|---|---|---|
| Read the list of locations | `GET` | `listLocations` | |
| Read a location | `GET` | `getLocation` | `getLocation` |
| Create or replace a location | `PUT` | | `putLocation` |
| Update fields of a location | `PATCH` | | `patchLocation` |
| Read an EVSE | `GET` | `getEvse` | `getEvse` |
| Create or replace an EVSE | `PUT` | | `putEvse` |
| Update fields of an EVSE, such as its status | `PATCH` | | `patchEvse` |
| Read a connector | `GET` | `getConnector` | `getConnector` |
| Create or replace a connector | `PUT` | | `putConnector` |
| Update fields of a connector | `PATCH` | | `patchConnector` |

## Sessions

| Operation | HTTP | Sender (CPO) | Receiver (eMSP) |
|---|---|---|---|
| Read the list of sessions | `GET` | `listSessions` | |
| Set the driver's charging preferences | `PUT` | `putChargingPreferences` | |
| Read a session | `GET` | | `getSession` |
| Create or replace a session | `PUT` | | `putSession` |
| Update fields of a session | `PATCH` | | `patchSession` |

## CDRs

| Operation | HTTP | Sender (CPO) | Receiver (eMSP) |
|---|---|---|---|
| Read the list of CDRs | `GET` | `listCdrs` | |
| Send a CDR | `POST` | | `postCdr` |
| Read a CDR that was sent | `GET` | | `getCdr` |

## Tariffs

| Operation | HTTP | Sender (CPO) | Receiver (eMSP) |
|---|---|---|---|
| Read the list of tariffs | `GET` | `listTariffs` | |
| Read a tariff | `GET` | | `getTariff` |
| Create or replace a tariff | `PUT` | | `putTariff` |
| Delete a tariff | `DELETE` | | `deleteTariff` |

## Tokens

| Operation | HTTP | Sender (eMSP) | Receiver (CPO) |
|---|---|---|---|
| Read the list of tokens | `GET` | `listTokens` | |
| Request real-time authorization | `POST` | `authorizeToken` | |
| Read a token | `GET` | | `getToken` |
| Create or replace a token | `PUT` | | `putToken` |
| Update fields of a token | `PATCH` | | `patchToken` |

## Commands

| Operation | HTTP | Sender (eMSP) | Receiver (CPO) |
|---|---|---|---|
| `START_SESSION` | `POST` | | `sendStartSession` |
| `STOP_SESSION` | `POST` | | `sendStopSession` |
| `RESERVE_NOW` | `POST` | | `sendReserveNow` |
| `CANCEL_RESERVATION` | `POST` | | `sendCancelReservation` |
| `UNLOCK_CONNECTOR` | `POST` | | `sendUnlockConnector` |
| Return the result of a command | `POST` | `postCommandResult` | |

An eMSP calls `sendStartSession`, and the CPO implements it. When the charger responds, the CPO calls `postCommandResult`, and the eMSP implements it. See [Send and receive commands](../guides/commands.md).

## Charging Profiles

| Operation | HTTP | Sender (eMSP, SCSP) | Receiver (CPO) |
|---|---|---|---|
| Set a charging profile | `PUT` | | `putChargingProfile` |
| Request the active charging profile | `GET` | | `getActiveChargingProfile` |
| Clear a charging profile | `DELETE` | | `deleteChargingProfile` |
| Return the result of one of these requests | `POST` | `postChargingProfileResult` | |
| Report a change of the active charging profile | `PUT` | `putActiveChargingProfile` | |

## Hub Client Info

| Operation | HTTP | Sender (hub) | Receiver (all others) |
|---|---|---|---|
| Read the list of parties behind a hub | `GET` | `listClientInfos` | |
| Read the status of a party | `GET` | | `getClientInfo` |
| Report the status of a party | `PUT` | | `putClientInfo` |

Hub Client Info is a configuration module: a hub, a platform that connects many companies, uses it to report the parties behind it. ocpikit implements the receiver interface for you, and reads the list with [`server.syncParties()`](server.md#syncparties). A receiver handler is optional: ocpikit calls it after it has saved the parties.

## Bookings

OCPI 2.3.0 only.

| Operation | HTTP | Sender (CPO) | Receiver (eMSP) |
|---|---|---|---|
| Read the list of booking locations | `GET` | `listBookingLocations` | |
| Read a booking location | `GET` | `getBookingLocation` | `getBookingLocation` |
| Create or replace a booking location | `PUT` | | `putBookingLocation` |
| Update fields of a booking location | `PATCH` | | `patchBookingLocation` |
| Read a calendar | `GET` | `getCalendar` | `getCalendar` |
| Create or replace a calendar | `PUT` | | `putCalendar` |
| Update fields of a calendar | `PATCH` | | `patchCalendar` |
| Read the list of bookings | `GET` | `listBookings` | |
| Request a booking | `POST` | `postBooking` | |
| Read a booking | `GET` | | `getBooking` |
| Create or replace a booking | `PUT` | | `putBooking` |
| Update fields of a booking | `PATCH` | | `patchBooking` |

## Payments

OCPI 2.3.0 only. The sender is a PTP, a payment terminal provider.

| Operation | HTTP | Sender (PTP) | Receiver (CPO) |
|---|---|---|---|
| Read the list of terminals | `GET` | `listTerminals` | |
| Read a terminal | `GET` | `getTerminal` | `getTerminal` |
| Replace a terminal | `PUT` | `putTerminal` | |
| Update fields of a terminal | `PATCH` | `patchTerminal` | |
| Create a terminal | `POST` | | `postTerminal` |
| Activate a terminal | `POST` | `activateTerminal` | |
| Deactivate a terminal | `POST` | `deactivateTerminal` | |
| Read the list of financial advice confirmations | `GET` | `listFinancialAdviceConfirmations` | |
| Read a financial advice confirmation | `GET` | `getFinancialAdviceConfirmation` | `getFinancialAdviceConfirmation` |
| Send a financial advice confirmation | `POST` | | `postFinancialAdviceConfirmation` |

## Invoice Reconciliation

OCPI 2.3.0 only. The sender is the party that sends the invoice: the CPO with direct billing, the eMSP with reverse billing.

| Operation | HTTP | Sender (CPO or eMSP) | Receiver (the other) |
|---|---|---|---|
| Read the list of records | `GET` | `listInvoiceReconciliationRecords` | |
| Read a record | `GET` | | `getInvoiceReconciliationRecord` |
| Send a new record | `POST` | | `postInvoiceReconciliationRecord` |
| Replace a record | `PUT` | | `putInvoiceReconciliationRecord` |
| Delete a record | `DELETE` | | `deleteInvoiceReconciliationRecord` |

## Versions and Credentials

These two configuration modules are built in. You write no handlers for them, and use these methods of the server:

| Operation | HTTP | ocpikit |
|---|---|---|
| Read versions and version details | `GET` | Automatic |
| Create an invite for a partner | None | `server.createInvite()` |
| Register with a partner | `POST` | `server.acceptInvite()` |
| Renew the credentials | `PUT` | `server.updateCredentials()` |
| End the connection | `DELETE` | `server.unregister()` |

The same operations are handled automatically when the partner starts them. See [Register with a partner](../guides/registration.md).

## Paths, parameters and types

The reference lists the path, parameters, request body and response of every method: [OCPI 2.2.1 modules](modules-2.2.1.md) and [OCPI 2.3.0 modules](modules-2.3.0.md).
