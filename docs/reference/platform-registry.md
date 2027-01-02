# Platform registry interface

This page lists the six methods of the `PlatformRegistry` interface, the seventh that a hub adds, and every field of a platform and a party. ocpikit calls the methods itself, during registration and for each request and call, and decides what to save: your implementation stores and finds the records.

For an introduction and an example, see [Implement the platform registry](../guides/platform-registry.md).

## PlatformRegistry

```ts
import type { Party, Platform } from "@evpanda/ocpikit";

type Found<T> = T | null | undefined | Promise<T | null | undefined>;

interface PlatformRegistry {
  getPlatformById(id: string): Found<Platform>;
  getPlatformByToken(incomingToken: string): Found<Platform>;
  getPlatformByParty(party: Party, identity: Pick<Party, "country_code" | "party_id">): Found<Platform>;
  savePlatform(platform: Platform): void | Promise<void>;
  listParties(platformId: string): Party[] | Promise<Party[]>;
  saveParties(platformId: string, parties: Party[]): void | Promise<void>;
  listConnectedClients?(platformId: string): Party[] | Promise<Party[]>;
}
```

The type of the [`registry`](configuration.md#registry) setting, which the server and the client both require. Use the same registry for both. Two tables are enough: platforms, by `id`, and parties.

- **Promises:** each method can return its result directly or as a promise.
- **No match:** a `get` method returns `null` or `undefined`, as databases do. `Found` is the type for this.
- **Nothing is deleted:** a platform or a party that has ended is saved as `SUSPENDED`. The interface has no method that deletes.
- **No list of all platforms:** ocpikit never needs one. If your own code needs one, such as a job that [sends an update to every partner](../guides/platform-registry.md#by-your-own-code), query your table.
- **Your identities are not stored:** they come from the `identities` setting. A platform stores only the codes of its identity.
- **Errors:** an error that the registry throws reaches the code that called the server or the client. In a request, the partner receives OCPI status 3000. A token in the message of an error from `getPlatformByToken` or `savePlatform` is replaced by `[token]`.

| Method | Returns | ocpikit calls it |
|---|---|---|
| [`getPlatformById`](#getplatformbyid) | The platform with this id | During registration, and after your own `authentication` |
| [`getPlatformByToken`](#getplatformbytoken) | The platform that sends this token | For every request to one of the server's endpoints |
| [`getPlatformByParty`](#getplatformbyparty) | The platform of a party | For every call, and before a new party of a platform is saved |
| [`savePlatform`](#saveplatform) | Nothing | During registration |
| [`listParties`](#listparties) | The parties of a platform | For requests, for some calls, and during registration |
| [`saveParties`](#saveparties) | Nothing | During registration, and when a hub reports its parties |
| [`listConnectedClients`](#listconnectedclients) | The parties that a platform reaches through your hub | Only for a hub of yours, which requires it |

### getPlatformById

```ts
declare function getPlatformById(id: string): Platform | null | undefined | Promise<Platform | null | undefined>;
```

Returns the platform with this `id`, with any status, or `null` or `undefined` if there is none.

Called by `updateCredentials`, `unregister` and `syncParties`, when a partner registers with you, and for every request if you set your own `authentication`.

### getPlatformByToken

```ts
declare function getPlatformByToken(incomingToken: string): Platform | null | undefined | Promise<Platform | null | undefined>;
```

Returns the platform whose `incomingToken` is this token: the token that the partner sends with its requests.

- Called for every request to one of the server's endpoints, before the body is read, unless you set your own `authentication`.
- It can be called twice for one request: with the token decoded from Base64, as OCPI 2.2.1 and 2.3.0 require, and with the token unchanged.
- Return the platform with any status. ocpikit refuses a `SUSPENDED` platform itself.
- If it throws, the partner receives HTTP 500 with OCPI status 3000.

### getPlatformByParty

```ts
import type { Party, Platform } from "@evpanda/ocpikit";

declare function getPlatformByParty(
  party: Party,
  identity: Pick<Party, "country_code" | "party_id">,
): Platform | null | undefined | Promise<Platform | null | undefined>;
```

Returns the platform of a party, among the platforms of one of your identities. The party is a `{ country_code, party_id, role }`, and the identity a `{ country_code, party_id }`, all in upper case.

- **Ignore `SUSPENDED` records:** both a suspended party and a suspended platform. There is then at most one match.
- **The identity matters with several identities,** such as a CMS with several CPOs: one partner party can then be on one platform for each of them. With one identity, it is always the same.
- Called for every call, to find its destination. Also called before a new party of a platform is saved: from its credentials, or from the Hub Client Info of a hub, the module in which a hub reports the parties behind it.
- If it returns another platform for a new party, the party is already taken, and is refused or skipped. See [A party is on one platform](#a-party-is-on-one-platform).

### savePlatform

```ts
declare function savePlatform(platform: Platform): void | Promise<void>;
```

Inserts the platform, or replaces the complete platform with the same `id`. If a field is missing, such as a token, clear the stored value.

Called by `createInvite`, `acceptInvite`, `updateCredentials` and `unregister`, and when a partner registers with you, renews its credentials or ends the connection.

### listParties

```ts
declare function listParties(platformId: string): Party[] | Promise<Party[]>;
```

Returns the parties of a platform, with any status, as they were saved.

Called for every request from a registered platform that is not a hub, during registration, by `unregister` and `syncParties`, and for the Hub Client Info of a hub. The client calls it only if a call has the `toParty` option, or if a response contains an object of another party.

### saveParties

```ts
declare function saveParties(platformId: string, parties: Party[]): void | Promise<void>;
```

Inserts each party of the platform, or replaces the complete party with the same platform id, `country_code`, `party_id` and `role`. Store the platform id with each party: `listParties` finds them by it.

ocpikit always sets `status` and `last_updated` on the parties that it saves. Store them, and return them unchanged.

Called during registration, by `unregister` and `syncParties`, and when a hub sends Hub Client Info. It is never called with an empty list.

### listConnectedClients

```ts
declare function listConnectedClients(platformId: string): Party[] | Promise<Party[]>;
```

Only for an identity of yours with the role `HUB`, and required then. Returns the hub's connected clients that this platform is told of in Hub Client Info, with any status, as they were saved: the parties of your other platforms that this one may exchange messages with, never its own. The name follows Hub Client Info, whose objects describe a hub's clients. Hub Client Info lists the `SUSPENDED` ones with that status, and ocpikit refuses requests and calls for them. A party with the role `HUB` is left out, because OCPI 2.3.0 has no such role. `putClientInfo` sends only the ClientInfo of a party in this list.

Called for a request or a call that names another party than the hub, for a list or a push of the hub itself that contains the objects of other parties, for the hub's Hub Client Info, and for its credentials in OCPI 2.3.0. A list of identities with a hub and a registry without this method throws `invalid_config` at creation. With an `identities` function, a call that needs the method throws it, and a request that needs it is answered with OCPI status 3000, with the error in the log. See [Act as a hub](../guides/hub.md).

## Platform

```ts
import type { Endpoint, VersionNumber } from "@evpanda/ocpikit";

interface Platform {
  id: string;
  name?: string;
  identity: { country_code: string; party_id: string };
  hub: boolean;
  status: "PENDING" | "REGISTERED" | "SUSPENDED";
  incomingToken?: string;
  outgoingToken?: string;
  versionsUrl?: string;
  version?: VersionNumber;
  hub_party_id?: string;
  endpoints: Endpoint[];
  last_updated: string;
}
```

A partner's platform: one connection between the partner and one of your identities, with a token for each direction and the partner's endpoints. Its parties are stored separately, one `Party` each. See [Platforms](../concepts/platforms-and-parties.md#platforms).

| Field | Type | Description |
|---|---|---|
| `id` | `string` | A UUID that ocpikit creates with the invite |
| `name` | `string`, optional | Your label, from the `name` option of the invite. ocpikit does not use it to find platforms |
| `identity` | `{ country_code, party_id }` | The codes of your company that the platform is connected to. See [Identities](configuration.md#identities) |
| `hub` | `boolean` | Whether the platform is a hub. See [How a hub is recognized](#how-a-hub-is-recognized) |
| `status` | `"PENDING"`, `"REGISTERED"` or `"SUSPENDED"` | The state of the connection. See [Status of a platform](#status-of-a-platform) |
| `incomingToken` | `string`, optional | The token that the partner sends with its requests to you |
| `outgoingToken` | `string`, optional | The token that you send with your requests to the partner |
| `versionsUrl` | `string`, optional | The partner's versions URL |
| `version` | `VersionNumber`, optional | The OCPI version of the registration |
| `hub_party_id` | `string`, optional | The party of a hub, as country code and party id together, such as `NLHBX`, in both versions |
| `endpoints` | `Endpoint[]` | The partner's endpoints, from its version details |
| `last_updated` | `string` | When the tokens last changed |

### Status of a platform

| `status` | Meaning |
|---|---|
| `PENDING` | Invited, or the registration is in progress. Its token can only read the versions and send credentials |
| `REGISTERED` | The registration is complete |
| `SUSPENDED` | One side ended the connection, or a registration that you started failed after your credentials were sent. It has no tokens |

A `SUSPENDED` platform never becomes active again. If the partner registers again, ocpikit creates a new platform with a new `id`.

### How a hub is recognized

ocpikit reads it from the partner's credentials during registration: the role `HUB` in OCPI 2.2.1, and a `hub_party_id` in 2.3.0. Afterwards, `hub` never changes.

- **A hub can act for parties that it does not list** in its credentials, but not for a party that another platform of the same identity has. Such a request is refused with OCPI status 2001.
- **A regular platform cannot become a hub later.** If its credentials say so in a renewal, ocpikit writes a warning, and refuses requests that it forwards for other parties. Unregister the platform and register it again.

### Endpoint

```ts
interface Endpoint {
  identifier: string;
  role: "SENDER" | "RECEIVER";
  url: string;
}
```

One of the partner's endpoints, from its version details.

| Field | Type | Description |
|---|---|---|
| `identifier` | `string` | The OCPI ModuleID, such as `locations` |
| `role` | `"SENDER"` or `"RECEIVER"` | The side of the module that the partner implements |
| `url` | `string` | The URL of the module |

## Party

```ts
import type { BusinessDetails, Role } from "@evpanda/ocpikit";

interface Party {
  country_code: string;
  party_id: string;
  role: Role;
  business_details?: BusinessDetails;
  status?: "CONNECTED" | "OFFLINE" | "PLANNED" | "SUSPENDED";
  last_updated?: string;
}
```

A company in one role. A company that is both a CPO and an eMSP is two parties, with the same codes. See [Parties](../concepts/platforms-and-parties.md#parties).

The same type is used everywhere:

| Where | What it contains |
|---|---|
| Your [`identities`](configuration.md#identities) | Your own parties, each with its `business_details` |
| [`client.party(...)`](client.md#party) | The partner's party that you send a request to: its codes, and its role if needed |
| [`req.toParty`](request.md#toparty) | Your party that a request is for |
| The platform registry | A partner's party, with its `status` and `last_updated` |

| Field | Type | Description |
|---|---|---|
| `country_code` | `string` | An ISO 3166-1 alpha-2 country code, such as `NL`. Converted to upper case |
| `party_id` | `string` | Three letters or digits, such as `EXA`. Converted to upper case |
| `role` | [`Role`](#role) | The role of the party |
| `business_details` | `BusinessDetails`, optional | The company details. Required in your identities. A partner's come from its credentials: Hub Client Info contains none |
| `status` | One of four strings, optional | In the platform registry: whether the party is available. See [Status of a party](#status-of-a-party) |
| `last_updated` | `string`, optional | In the platform registry: when the record last changed |

For a party from Hub Client Info, `last_updated` is the time that the hub reports. Otherwise, it is the time when ocpikit saved the party.

The party of a hub itself is saved with the role `HUB`, in both versions.

Where only a company is meant, without a role, a setting takes `{ country_code, party_id }`: the `identity` option, `platform.identity`, [`req.fromParty`](request.md#fromparty) and the [`toParty`](client.md#calloptions) option. A `Party` fits there too.

### Role

```ts
type Role = "CPO" | "EMSP" | "HUB" | "NAP" | "NSP" | "OTHER" | "SCSP";
```

The role of a party, as OCPI's `Role` enum of 2.2.1 has it. A role that you read from your database as a `string` needs `as Role`. [`client.party(...)`](client.md#party) checks it again, and accepts it in lower case.

### Status of a party

| `status` | Meaning |
|---|---|
| `CONNECTED` | Its platform lists it, or its hub reports it as connected |
| `OFFLINE` | Its hub reports it as offline |
| `PLANNED` | Its hub reports that it will be connected in the future |
| `SUSPENDED` | Its platform was unregistered or no longer lists it, or its hub reports it as suspended or no longer lists it |

A `SUSPENDED` party is not available: a request from it is refused, and a call to it throws `unknown_party`. The only exception is a request through a hub, because ocpikit relies on the hub. A party without a `status` is not treated as `SUSPENDED`.

### BusinessDetails

```ts
interface BusinessDetails {
  name: string;
  website?: string;
  logo?: { url: string; thumbnail?: string; category: string; type: string; width?: number; height?: number };
}
```

The company details of a party: OCPI's BusinessDetails, with its Image in `logo`.

## What is unique

| Record | Unique by |
|---|---|
| A platform | `id` |
| A platform | `incomingToken`, if it has one |
| A party | The platform id, `country_code`, `party_id` and `role` together |

Codes are saved and searched in upper case.

### A party is on one platform

For each of your identities, a party (its country code, party id and role) is on one platform, so that a call has one destination. Two of your identities can each be connected to the same party, through separate platforms. `SUSPENDED` platforms and parties do not count, so a suspended party can register again.

If a platform names a party that another platform of the same identity has:

| Where the party is named | Result |
|---|---|
| In the credentials of a partner that registers | The registration is refused, with `party_taken` or OCPI status 2000 |
| As a party behind a hub | The party is skipped, with a warning and a `party.refused` event. The other parties are kept |
| As a new party in a renewal that you started | The party is skipped, with a warning and a `party.refused` event |

To move a party to another platform, first unregister the platform that it is on.

## memoryPlatformRegistry

```ts
import type { Party, Platform, PlatformRegistry } from "@evpanda/ocpikit";

declare function memoryPlatformRegistry(platforms?: Platform[], parties?: Record<string, Party[]>): PlatformRegistry;
```

A platform registry in memory, for development and tests. It loses its data when the process ends. See [Test your handlers](../guides/production.md#test-your-handlers). As the registry of a hub, it lets each platform reach every party of the hub's other platforms that are not `SUSPENDED`.

```ts
const at = "2026-01-31T10:00:00Z";
const identity = { country_code: "IN", party_id: "VLT" };

const empty: PlatformRegistry = memoryPlatformRegistry();
const seeded: PlatformRegistry = memoryPlatformRegistry(
  [{ id: "p-1", identity, hub: false, status: "REGISTERED", incomingToken: "token-in", outgoingToken: "token-out", version: "2.2.1", endpoints: [], last_updated: at }],
  { "p-1": [{ country_code: "IN", party_id: "ACM", role: "CPO", status: "CONNECTED", last_updated: at }] },
);
```

- **`platforms`:** the platforms that it starts with. Default: none.
- **`parties`:** the parties that it starts with, by platform id. Default: none.
- **Copies:** it copies every object that it receives and returns, as a database does. Changing an object afterwards does not change the registry.

## The order of saves

ocpikit saves a platform before any party that refers to it, so a foreign key from the parties table to the platforms table is always valid.

| When | What is saved, in order |
|---|---|
| `createInvite` | The platform as `PENDING`, with the token of the invite as its `incomingToken` |
| A partner registers with your invite | Its parties, then the platform as `REGISTERED` |
| `acceptInvite` | The platform as `PENDING` with a new `incomingToken`, then its parties, then the platform as `REGISTERED` |
| `updateCredentials` | The platform with a new `incomingToken`, then its parties, then the platform with the exchanged details |
| A partner renews its credentials | Its parties, then the platform |
| `unregister`, or the partner ends the connection | The platform as `SUSPENDED`, without tokens, then its parties as `SUSPENDED` |
| A hub reports its parties | Only the parties |

- **`acceptInvite` saves nothing** until it has read the partner's versions and version details.
- **The new token is saved before the request is sent,** because the partner uses it to send requests to you while it responds.
- **If `acceptInvite` fails after that,** the platform is saved as `SUSPENDED`, then its parties. If `updateCredentials` fails, the platform is restored as it was.
- **Ending a connection saves the platform first,** so that its token stops working immediately.

> **Note:** ocpikit runs the registrations of an identity one at a time, but only within one process. If several instances share one registry, two registrations of the same partner at the same moment can both be saved, and the partner can keep a token that the registry does not. Registration is rare, so this is unlikely. To rule it out, send the requests to the credentials endpoint to one instance.
