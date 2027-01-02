# OCPI 2.2.1 modules

This page lists every module of OCPI 2.2.1, its two sides, and every operation of each side. The name of an operation is the name of the handler method that implements it, and of the call that sends it: you write the method, and ocpikit serves its URL, checks the token and validates the body before the method runs.

For OCPI 2.3.0, see [OCPI 2.3.0 modules](modules-2.3.0.md). The objects, such as `Location`, `Session` and `CDR`, are TypeScript types generated from the specification. [Types](types.md) shows how to import them.

## How to read this page

A module has a sender side, which owns the objects, and a receiver side, which receives them. You implement the side of your role, or both sides if you are both a CPO and an eMSP. For each side, you implement the handler interface named here, with one method for each operation, and add it to the server as `handlers: { locations: { sender: yourHandler } }`. Import them from `@evpanda/ocpikit/v221` as `ocpi`, and use them as `ocpi.LocationsSender`. See [Implement handlers](../guides/handlers.md).

Each row of a table is one operation:

| Column | Description |
|---|---|
| Operation | The name of the handler method and of the call |
| Method, Path | The HTTP request, after the URL of the module. Each part in braces is in `req.params` with that name |
| Request body | The object that your handler receives as its second argument, after it has been validated |
| Result | The return value of your handler. "nothing" means that it returns no value. A `PUT` or `POST` handler may also return `{ created: true }`, see [Stored](request.md#stored) |
| Need | `required`, `optional` or `conditional`, as defined by OCPI |
| Description | The specification's summary of the operation |

### Required, optional and conditional

Implement every `required` method. Implement an `optional` or `conditional` method too, or set it to [`notImplemented`](request.md#notimplemented), so that no method is missing by mistake. A partner that calls a method that is `notImplemented` receives the response that OCPI defines. [Required and optional methods](../guides/handlers.md#required-and-optional-methods) explains the rules, and the two pairs of commands that belong together.

### Lists

An operation with the result "in pages" is a paginated list. Your handler receives `req.query` with `offset` and `limit`, which are always set, and `date_from` and `date_to` if the partner sent them. It returns one page and the total number, `{ items, total }`, and ocpikit sets the pagination headers. If a list accepts other filters, or none, the text below its table says so. See [Return a list](../guides/handlers.md#return-a-list).

### Calling an operation

The calls of `client.party(...)` have the same names. A call does not name the side. See [Send requests](../guides/send-requests.md).

```ts
await party(volt).locations.putLocation(location);
const one = await party(acme).locations.getLocation({ location_id: "BLR-01" });
const changed = await party(acme).sessions.listSessions({ date_from: lastRun });
```

- The arguments are the parameters of the path and the query in one object, then the body. Leave out the arguments that an operation does not have.
- A `put` call reads the ids of its path from the object.
- `country_code` and `party_id` in a path are those of the owner, your identity, so you never pass them.
- Every call returns a [`ClientResult`](client.md#the-result-of-a-call). Its `data` is the object, when the `outcome` is `valid` or `invalid`.
- A list call returns one page: the objects in `data`, and the page in `page`.
- `getCdr` takes the URL that `postCdr` returned. `postCommandResult` and `postChargingProfileResult` take the `response_url` of the original request, then the result.

[Arguments of a call](client.md#arguments-of-a-call) describes the parameters of each call.

## The modules of 2.2.1

Every module in this table is a functional module, implemented with handlers, except Hub Client Info, a configuration module that ocpikit implements. See [Configuration and functional modules](../concepts/ocpi-overview.md#two-kinds-of-modules).

Roles are written as in OCPI's `Role` enum: `EMSP` is an eMSP.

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

## Versions and credentials

These two configuration modules are built in. They have no sides and no handlers. Call `createInvite`, `acceptInvite`, `updateCredentials` and `unregister` on the server, and ocpikit does the rest. See [Register with a partner](../guides/registration.md).

| Endpoint | Method | URL | Result |
|---|---|---|---|
| Versions | GET | `{baseUrl}/versions` | The versions of this server: one, `2.2.1` |
| Version details | GET | `{baseUrl}/2.2.1` | Each module side that you implement, with its URL |
| Credentials | GET | `{baseUrl}/2.2.1/credentials` | The credentials of the partner |
| Credentials | POST | `{baseUrl}/2.2.1/credentials` | Registers the partner, and returns a new token for it |
| Credentials | PUT | `{baseUrl}/2.2.1/credentials` | Renews the tokens of a registered partner |
| Credentials | DELETE | `{baseUrl}/2.2.1/credentials` | Ends the connection |

## Locations

ModuleID `locations`, at the URL `{baseUrl}/2.2.1/locations`.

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

ModuleID `sessions`, at the URL `{baseUrl}/2.2.1/sessions`.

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

ModuleID `cdrs`, at the URL `{baseUrl}/2.2.1/cdrs`.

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

ModuleID `tariffs`, at the URL `{baseUrl}/2.2.1/tariffs`.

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

ModuleID `tokens`, at the URL `{baseUrl}/2.2.1/tokens`.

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

ModuleID `commands`, at the URL `{baseUrl}/2.2.1/commands`.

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
| `sendCancelReservation` | POST | `/CANCEL_RESERVATION` | `CancelReservation` | `CommandResponse` | optional | Send a CANCEL_RESERVATION command. Optional. |
| `sendReserveNow` | POST | `/RESERVE_NOW` | `ReserveNow` | `CommandResponse` | optional | Send a RESERVE_NOW command. Optional. |
| `sendStartSession` | POST | `/START_SESSION` | `StartSession` | `CommandResponse` | optional | Send a START_SESSION command. Optional. |
| `sendStopSession` | POST | `/STOP_SESSION` | `StopSession` | `CommandResponse` | optional | Send a STOP_SESSION command. Optional. |
| `sendUnlockConnector` | POST | `/UNLOCK_CONNECTOR` | `UnlockConnector` | `CommandResponse` | optional | Send an UNLOCK_CONNECTOR command. Optional. |

## Charging Profiles

ModuleID `chargingprofiles`, at the URL `{baseUrl}/2.2.1/chargingprofiles`.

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

ModuleID `hubclientinfo`, at the URL `{baseUrl}/2.2.1/hubclientinfo`.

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
