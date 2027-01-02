# OCPI 2.3.0 modules

This page lists every module of OCPI 2.3.0 that ocpikit supports, its two sides, and every operation of each side. As in 2.2.1, you write one handler method for each operation, and ocpikit serves its URL, checks the token and validates the body before the method runs.

It follows the second edition of 2.3.0, which added Invoice Reconciliation. A client and a server use one version: set `ocpiVersion: "2.3.0"`, and import the types from `@evpanda/ocpikit/v230`.

The tables have the same format as on the page for 2.2.1. [How to read this page](modules-2.2.1.md#how-to-read-this-page) explains the columns, the lists and the calls.

## What differs from 2.2.1

The eight modules of 2.2.1 keep every operation, with the same paths. OCPI 2.3.0 adds or changes:

| Change | In 2.3.0 |
|---|---|
| New modules | [Bookings](#bookings), [Payments](#payments) and [Invoice Reconciliation](#invoice-reconciliation), with 31 operations between them |
| New role in a module | The sender of Payments is a payment terminal provider, `PTP`, which has no `Role` value. See [Roles](../concepts/ocpi-overview.md#roles) for the role a PTP registers with |
| Hubs | `Role` no longer has `HUB`. A hub identifies itself with `hub_party_id` in its `Credentials`, and is still the sender of Hub Client Info |
| `Price` | `before_taxes` and `taxes` replace `excl_vat` and `incl_vat` |
| `Location` | Adds `parking_places` and `help_phone` |
| `EVSE` | Adds `parking` and `accepted_service_providers` |
| `Connector` | Adds `capabilities` |
| `Tariff` | Adds `preauthorize_amount` and the required `tax_included`. `TariffRestrictions` adds `booking` |
| `Tariff` limits | `min_price` and `max_price` are a `PriceLimit`, with `before_taxes` and `after_taxes`, not a `Price` |
| `CDR` | Adds `booking_id` |
| `TokenType` | Adds `EMAID` |
| `ConnectorType` | Adds `MCS` and `SAE_J3400` |
| `ParkingRestriction` | Adds `EMPLOYEES`, `TAXIS` and `TENANTS` |
| `CdrDimensionType` | Adds `RESERVATION_EXPIRES` and `RESERVATION_OVERTIME` |
| Open enums | 13 enums, such as `ConnectorType` and `Facility`, are open to values that OCPI does not list. ocpikit keeps them closed on purpose: see [Closed enums](validation.md#closed-enums) |

The two versions have separate types. A `v221.Tariff` is not a `v230.Tariff`, and a client or a server validates only against its own version.

```ts
import { OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v230";

const terminals = new Map<string, ocpi.Terminal>();

// A CPO on 2.3.0 receives the payment terminals that a terminal provider creates.
export const payments: ocpi.PaymentsReceiver = {
  getTerminal(req) {
    const terminal = terminals.get(req.params.terminal_id);
    if (!terminal) throw OcpiError.notFound();
    return terminal;
  },
  postTerminal(_req, terminal) {
    terminals.set(terminal.terminal_id, terminal);
  },
  getFinancialAdviceConfirmation() {
    throw OcpiError.notFound();
  },
  postFinancialAdviceConfirmation() {},
};
```

## The modules of 2.3.0

Every module in this table is a functional module, implemented with handlers, except Hub Client Info, a configuration module that ocpikit implements. See [Configuration and functional modules](../concepts/ocpi-overview.md#two-kinds-of-modules).

| Module | ModuleID | Sender side | Receiver side |
|---|---|---|---|
| [Locations](#locations) | `locations` | `LocationsSender`, for `CPO`, `NAP` | `LocationsReceiver`, for `EMSP`, `NSP`, `NAP` |
| [Sessions](#sessions) | `sessions` | `SessionsSender`, for `CPO` | `SessionsReceiver`, for `EMSP`, `SCSP` |
| [CDRs](#cdrs) | `cdrs` | `CDRsSender`, for `CPO` | `CDRsReceiver`, for `EMSP` |
| [Tariffs](#tariffs) | `tariffs` | `TariffsSender`, for `CPO`, `NAP` | `TariffsReceiver`, for `EMSP`, `NSP`, `NAP` |
| [Tokens](#tokens) | `tokens` | `TokensSender`, for `EMSP` | `TokensReceiver`, for `CPO` |
| [Commands](#commands) | `commands` | `CommandsSender`, for `EMSP` | `CommandsReceiver`, for `CPO` |
| [Charging Profiles](#charging-profiles) | `chargingprofiles` | `ChargingProfilesSender`, for `EMSP`, `SCSP` | `ChargingProfilesReceiver`, for `CPO` |
| [Hub Client Info](#hub-client-info), a configuration module | `hubclientinfo` | `HubClientInfoSender`, for `HUB` | `HubClientInfoReceiver`, for `CPO`, `EMSP`, `NAP`, `NSP`, `OTHER`, `SCSP` |
| [Bookings](#bookings) | `bookings` | `BookingsSender`, for `CPO` | `BookingsReceiver`, for `EMSP` |
| [Payments](#payments) | `payments` | `PaymentsSender`, for `PTP` | `PaymentsReceiver`, for `CPO` |
| [Invoice Reconciliation](#invoice-reconciliation) | `invoicereconciliation` | `InvoiceReconciliationSender`, for `CPO`, `EMSP` | `InvoiceReconciliationReceiver`, for `CPO`, `EMSP` |

## Versions and credentials

These two configuration modules are built in. They have no sides and no handlers. Call `createInvite`, `acceptInvite`, `updateCredentials` and `unregister` on the server, and ocpikit does the rest. See [Register with a partner](../guides/registration.md).

| Endpoint | Method | URL | Result |
|---|---|---|---|
| Versions | GET | `{baseUrl}/versions` | The versions of this server: one, `2.3.0` |
| Version details | GET | `{baseUrl}/2.3.0` | Each module side that you implement, with its URL |
| Credentials | GET | `{baseUrl}/2.3.0/credentials` | The credentials of the partner |
| Credentials | POST | `{baseUrl}/2.3.0/credentials` | Registers the partner, and returns a new token for it |
| Credentials | PUT | `{baseUrl}/2.3.0/credentials` | Renews the tokens of a registered partner |
| Credentials | DELETE | `{baseUrl}/2.3.0/credentials` | Ends the connection |

## Locations

ModuleID `locations`, at the URL `{baseUrl}/2.3.0/locations`.

### LocationsSender

The sender side, implemented by `CPO`, `NAP`. Add it to the server as `handlers: { locations: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listLocations` | GET | `/` | none | list of `Location`, in pages | required | Get list of Locations. |
| `getLocation` | GET | `/{location_id}` | none | `Location` | required | Get a Location. |
| `getEvse` | GET | `/{location_id}/{evse_uid}` | none | `EVSE` | required | Get an EVSE. |
| `getConnector` | GET | `/{location_id}/{evse_uid}/{connector_id}` | none | `Connector` | required | Get a Connector. |

### LocationsReceiver

The receiver side, implemented by `EMSP`, `NSP`, `NAP`. Add it to the server as `handlers: { locations: { receiver: yourHandler } }`. It depends on `tariffs`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getLocation` | GET | `/{country_code}/{party_id}/{location_id}` | none | `Location` | required | Get a Location. |
| `putLocation` | PUT | `/{country_code}/{party_id}/{location_id}` | `Location` | nothing | required | Create or replace a Location. |
| `patchLocation` | PATCH | `/{country_code}/{party_id}/{location_id}` | `LocationPatch` | nothing | required | Partially update a Location. |
| `getEvse` | GET | `/{country_code}/{party_id}/{location_id}/{evse_uid}` | none | `EVSE` | required | Get an EVSE. |
| `putEvse` | PUT | `/{country_code}/{party_id}/{location_id}/{evse_uid}` | `EVSE` | nothing | required | Create or replace an EVSE. |
| `patchEvse` | PATCH | `/{country_code}/{party_id}/{location_id}/{evse_uid}` | `EVSEPatch` | nothing | required | Partially update an EVSE. |
| `getConnector` | GET | `/{country_code}/{party_id}/{location_id}/{evse_uid}/{connector_id}` | none | `Connector` | required | Get a Connector. |
| `putConnector` | PUT | `/{country_code}/{party_id}/{location_id}/{evse_uid}/{connector_id}` | `Connector` | nothing | required | Create or replace a Connector. |
| `patchConnector` | PATCH | `/{country_code}/{party_id}/{location_id}/{evse_uid}/{connector_id}` | `ConnectorPatch` | nothing | required | Partially update a Connector. |

## Sessions

ModuleID `sessions`, at the URL `{baseUrl}/2.3.0/sessions`.

### SessionsSender

The sender side, implemented by `CPO`. Add it to the server as `handlers: { sessions: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listSessions` | GET | `/` | none | list of `Session`, in pages | required | Get list of Sessions. |
| `putChargingPreferences` | PUT | `/{session_id}/charging_preferences` | `ChargingPreferences` | `ChargingPreferencesResponse` | conditional | Set Charging Preferences. Needed when an EVSE of the session has the CHARGING_PREFERENCES_CAPABLE capability. |

### SessionsReceiver

The receiver side, implemented by `EMSP`, `SCSP`. Add it to the server as `handlers: { sessions: { receiver: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getSession` | GET | `/{country_code}/{party_id}/{session_id}` | none | `Session` | required | Get a Session. |
| `putSession` | PUT | `/{country_code}/{party_id}/{session_id}` | `Session` | nothing | required | Create or replace a Session. |
| `patchSession` | PATCH | `/{country_code}/{party_id}/{session_id}` | `SessionPatch` | nothing | required | Partially update a Session. |

## CDRs

ModuleID `cdrs`, at the URL `{baseUrl}/2.3.0/cdrs`.

### CDRsSender

The sender side, implemented by `CPO`. Add it to the server as `handlers: { cdrs: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listCdrs` | GET | `/` | none | list of `CDR`, in pages | required | Get list of CDRs. |

### CDRsReceiver

The receiver side, implemented by `EMSP`. Add it to the server as `handlers: { cdrs: { receiver: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `postCdr` | POST | `/` | `CDR` | nothing | required | Create a new CDR. |
| `getCdr` | GET | `/{cdr_id}` | none | `CDR` | required | Retrieve an existing CDR. Asked for at your CDRs URL with its id, or with its owner before its id: country_code and party_id are set then. |
| `getCdr` | GET | `/{country_code}/{party_id}/{cdr_id}` | none | `CDR` | required | Retrieve an existing CDR. Asked for at your CDRs URL with its id, or with its owner before its id: country_code and party_id are set then. |

## Tariffs

ModuleID `tariffs`, at the URL `{baseUrl}/2.3.0/tariffs`.

### TariffsSender

The sender side, implemented by `CPO`, `NAP`. Add it to the server as `handlers: { tariffs: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listTariffs` | GET | `/` | none | list of `Tariff`, in pages | required | Get list of Tariffs. |

### TariffsReceiver

The receiver side, implemented by `EMSP`, `NSP`, `NAP`. Add it to the server as `handlers: { tariffs: { receiver: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getTariff` | GET | `/{country_code}/{party_id}/{tariff_id}` | none | `Tariff` | required | Retrieve a Tariff. |
| `putTariff` | PUT | `/{country_code}/{party_id}/{tariff_id}` | `Tariff` | nothing | required | Create or update a Tariff. |
| `deleteTariff` | DELETE | `/{country_code}/{party_id}/{tariff_id}` | none | nothing | required | Delete a Tariff. |

## Tokens

ModuleID `tokens`, at the URL `{baseUrl}/2.3.0/tokens`.

### TokensSender

The sender side, implemented by `EMSP`. Add it to the server as `handlers: { tokens: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listTokens` | GET | `/` | none | list of `Token`, in pages | required | Get list of Tokens. |
| `authorizeToken` | POST | `/{token_uid}/authorize` | `LocationReferences` | `AuthorizationInfo` | conditional | Real-time authorization request. Needed when the eMSP has Tokens whose whitelist is not ALWAYS (real-time authorization). |

Query parameters:

- `authorizeToken`: `type`

### TokensReceiver

The receiver side, implemented by `CPO`. Add it to the server as `handlers: { tokens: { receiver: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getToken` | GET | `/{country_code}/{party_id}/{token_uid}` | none | `Token` | required | Retrieve a Token. |
| `putToken` | PUT | `/{country_code}/{party_id}/{token_uid}` | `Token` | nothing | required | Create or update a Token. |
| `patchToken` | PATCH | `/{country_code}/{party_id}/{token_uid}` | `TokenPatch` | nothing | required | Partially update a Token. |

Query parameters:

- `getToken`: `type`
- `putToken`: `type`
- `patchToken`: `type`

## Commands

ModuleID `commands`, at the URL `{baseUrl}/2.3.0/commands`.

### CommandsSender

The sender side, implemented by `EMSP`. Add it to the server as `handlers: { commands: { sender: yourHandler } }`. It depends on `locations` and `sessions`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `postCommandResult` | POST | `/` | `CommandResult` | nothing | required | Receive asynchronous command result. |

The `ref` of [`responseUrl`](server.md#responseurl) follows the path of `postCommandResult`, in `req.params.ref`.

### CommandsReceiver

The receiver side, implemented by `CPO`. Add it to the server as `handlers: { commands: { receiver: yourHandler } }`. It depends on `locations` and `sessions`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `sendCancelReservation` | POST | `/CANCEL_RESERVATION` | `CancelReservation` | `CommandResponse` | optional | Cancel a reservation. Optional. |
| `sendReserveNow` | POST | `/RESERVE_NOW` | `ReserveNow` | `CommandResponse` | optional | Reserve an EVSE. Optional. |
| `sendStartSession` | POST | `/START_SESSION` | `StartSession` | `CommandResponse` | optional | Start a session. Optional. |
| `sendStopSession` | POST | `/STOP_SESSION` | `StopSession` | `CommandResponse` | optional | Stop a session. Optional. |
| `sendUnlockConnector` | POST | `/UNLOCK_CONNECTOR` | `UnlockConnector` | `CommandResponse` | optional | Unlock a connector. Optional. |

## Charging Profiles

ModuleID `chargingprofiles`, at the URL `{baseUrl}/2.3.0/chargingprofiles`.

### ChargingProfilesSender

The sender side, implemented by `EMSP`, `SCSP`. Add it to the server as `handlers: { chargingprofiles: { sender: yourHandler } }`. It depends on `sessions`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `postChargingProfileResult` | POST | `/response` | one of `ActiveChargingProfileResult`, `ChargingProfileResult`, `ClearProfileResult` | nothing | required | Receive asynchronous charging profile result. |
| `putActiveChargingProfile` | PUT | `/{session_id}` | `ActiveChargingProfile` | nothing | required | Receive updated ActiveChargingProfile. |

The `ref` of [`responseUrl`](server.md#responseurl) follows the path of `postChargingProfileResult`, in `req.params.ref`.

### ChargingProfilesReceiver

The receiver side, implemented by `CPO`. Add it to the server as `handlers: { chargingprofiles: { receiver: yourHandler } }`. It depends on `sessions`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getActiveChargingProfile` | GET | `/{session_id}` | none | `ChargingProfileResponse` | required | Get the ActiveChargingProfile for a session. |
| `putChargingProfile` | PUT | `/{session_id}` | `SetChargingProfile` | `ChargingProfileResponse` | required | Create or update a ChargingProfile for a session. |
| `deleteChargingProfile` | DELETE | `/{session_id}` | none | `ChargingProfileResponse` | required | Clear a ChargingProfile for a session. |

Query parameters:

- `getActiveChargingProfile`: `duration` (required), `response_url` (required)
- `deleteChargingProfile`: `response_url` (required)

## Hub Client Info

ModuleID `hubclientinfo`, at the URL `{baseUrl}/2.3.0/hubclientinfo`.

### HubClientInfoSender

The sender side, implemented by `HUB`. ocpikit implements it for a hub of yours, from your registry's [`listConnectedClients`](platform-registry.md#listconnectedclients), so `handlers` does not accept a handler for this side. You call it on a hub, yourself or with [`syncParties`](server.md#syncparties). See [Act as a hub](../guides/hub.md).

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listClientInfos` | GET | `/` | none | list of `ClientInfo`, in pages | required | Get list of ClientInfo objects. |

### HubClientInfoReceiver

The receiver side, implemented by `CPO`, `EMSP`, `NAP`, `NSP`, `OTHER`, `SCSP`. ocpikit implements it: it saves the parties that a hub reports. A handler of your own is optional: add it as `handlers: { hubclientinfo: { receiver: yourHandler } }`. ocpikit calls `putClientInfo` after it has saved the party, and `getClientInfo` in place of its own lookup. A hub of yours calls `putClientInfo` on its platforms, and does not serve this side.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getClientInfo` | GET | `/{country_code}/{party_id}` | none | `ClientInfo` | required | Get a ClientInfo object. |
| `putClientInfo` | PUT | `/{country_code}/{party_id}` | `ClientInfo` | nothing | required | Push new/updated ClientInfo object to the connect client. |

## Bookings

ModuleID `bookings`, at the URL `{baseUrl}/2.3.0/bookings`. OCPI's text also writes the identifier `Booking`; ocpikit announces and looks for `bookings`.

### BookingsSender

The sender side, implemented by `CPO`. Add it to the server as `handlers: { bookings: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listBookingLocations` | GET | `/booking_locations` | none | list of `BookingLocation`, in pages | required | Get list of BookingLocations. |
| `getBookingLocation` | GET | `/booking_locations/{booking_location_id}` | none | `BookingLocation` | required | Get a BookingLocation. |
| `getCalendar` | GET | `/booking_locations/{booking_location_id}/{calendar_id}` | none | `Calendar` | required | Get a Calendar. |
| `listBookings` | GET | `/` | none | list of `Booking`, in pages | required | Get list of Bookings. |
| `postBooking` | POST | `/` | `BookingRequest` | `Booking` | required | Create a new Booking. |

Query parameters:

- `listBookingLocations`: `timeslot_from`, `timeslot_to`

### BookingsReceiver

The receiver side, implemented by `EMSP`. Add it to the server as `handlers: { bookings: { receiver: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getBookingLocation` | GET | `/{country_code}/{party_id}/booking_locations/{booking_location_id}` | none | `BookingLocation` | required | Retrieve a BookingLocation. |
| `putBookingLocation` | PUT | `/{country_code}/{party_id}/booking_locations/{booking_location_id}` | `BookingLocation` | nothing | required | Push new or updated BookingLocation. |
| `patchBookingLocation` | PATCH | `/{country_code}/{party_id}/booking_locations/{booking_location_id}` | `BookingLocationPatch` | nothing | required | Partial update of BookingLocation. |
| `getCalendar` | GET | `/{country_code}/{party_id}/booking_locations/{booking_location_id}/{calendar_id}` | none | `Calendar` | required | Retrieve a Calendar. |
| `putCalendar` | PUT | `/{country_code}/{party_id}/booking_locations/{booking_location_id}/{calendar_id}` | `Calendar` | nothing | required | Push new or updated Calendar. |
| `patchCalendar` | PATCH | `/{country_code}/{party_id}/booking_locations/{booking_location_id}/{calendar_id}` | `CalendarPatch` | nothing | required | Partial update of Calendar. |
| `getBooking` | GET | `/{country_code}/{party_id}/{booking_id}` | none | `Booking` | required | Retrieve a Booking. |
| `putBooking` | PUT | `/{country_code}/{party_id}/{booking_id}` | `Booking` | nothing | required | Push new or updated Booking. |
| `patchBooking` | PATCH | `/{country_code}/{party_id}/{booking_id}` | `BookingPatch` | nothing | required | Partial update of Booking. |

## Payments

ModuleID `payments`, at the URL `{baseUrl}/2.3.0/payments`.

### PaymentsSender

The sender side, implemented by `PTP`. Add it to the server as `handlers: { payments: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listTerminals` | GET | `/terminals` | none | list of `Terminal`, in pages | required | Get list of Terminals. |
| `getTerminal` | GET | `/terminals/{terminal_id}` | none | `Terminal` | required | Get a Terminal. |
| `putTerminal` | PUT | `/terminals/{terminal_id}` | `Terminal` | nothing | required | Update a Terminal. |
| `patchTerminal` | PATCH | `/terminals/{terminal_id}` | `TerminalPatch` | nothing | required | Partially update a Terminal. |
| `activateTerminal` | POST | `/terminals/activate` | `TerminalActivation` | nothing | required | Activate a Terminal. |
| `deactivateTerminal` | POST | `/terminals/{terminal_id}/deactivate` | none | nothing | required | Deactivate a Terminal. |
| `listFinancialAdviceConfirmations` | GET | `/financial-advice-confirmations` | none | list of `FinancialAdviceConfirmation`, in pages | required | Get list of Financial Advice Confirmations. |
| `getFinancialAdviceConfirmation` | GET | `/financial-advice-confirmations/{financial_advice_confirmation_id}` | none | `FinancialAdviceConfirmation` | required | Get a Financial Advice Confirmation. |

### PaymentsReceiver

The receiver side, implemented by `CPO`. Add it to the server as `handlers: { payments: { receiver: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getTerminal` | GET | `/terminals/{terminal_id}` | none | `Terminal` | required | Retrieve a Terminal. |
| `postTerminal` | POST | `/terminals` | `Terminal` | nothing | required | Create a Terminal. |
| `getFinancialAdviceConfirmation` | GET | `/financial-advice-confirmations/{financial_advice_confirmation_id}` | none | `FinancialAdviceConfirmation` | required | Retrieve a Financial Advice Confirmation. |
| `postFinancialAdviceConfirmation` | POST | `/financial-advice-confirmations` | `FinancialAdviceConfirmation` | nothing | required | Create a Financial Advice Confirmation. |

## Invoice Reconciliation

ModuleID `invoicereconciliation`, at the URL `{baseUrl}/2.3.0/invoicereconciliation`. A record names an invoice and the CDRs that it bills, so that the party that receives the invoice can check its amounts against those CDRs. The party that sends the invoice is the sender: the CPO with direct billing, the eMSP with reverse billing. A record is its sender's own, so a posted record must name one of the caller's parties in its `country_code` and `party_id`.

### InvoiceReconciliationSender

The sender side, implemented by `CPO`, `EMSP`. Add it to the server as `handlers: { invoicereconciliation: { sender: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `listInvoiceReconciliationRecords` | GET | `/` | none | list of `InvoiceReconciliationRecord`, in pages | required | Get list of InvoiceReconciliationRecords. |

### InvoiceReconciliationReceiver

The receiver side, implemented by `CPO`, `EMSP`. Add it to the server as `handlers: { invoicereconciliation: { receiver: yourHandler } }`.

| Operation | Method | Path | Request body | Result | Need | Description |
|---|---|---|---|---|---|---|
| `getInvoiceReconciliationRecord` | GET | `/{country_code}/{party_id}/{id}` | none | `InvoiceReconciliationRecord` | required | Retrieve an existing InvoiceReconciliationRecord. |
| `postInvoiceReconciliationRecord` | POST | `/` | `InvoiceReconciliationRecord` | nothing | required | Send a new InvoiceReconciliationRecord. |
| `putInvoiceReconciliationRecord` | PUT | `/{country_code}/{party_id}/{id}` | `InvoiceReconciliationRecord` | nothing | required | Update an existing InvoiceReconciliationRecord. |
| `deleteInvoiceReconciliationRecord` | DELETE | `/{country_code}/{party_id}/{id}` | none | nothing | required | Delete an existing InvoiceReconciliationRecord. |
