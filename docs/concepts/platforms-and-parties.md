# Platforms, parties and identities

ocpikit describes every connection with three terms: your **identity**, the **platform** that you are connected to, and the **parties** on that platform. You define your identities, ocpikit records the platforms and their parties during registration, and your code names only the party that it wants to reach.

```text
        YOUR SIDE                                    PARTNER SIDE

  Identity  IN-ACM                               Platform  "Volt Mobility"
    │                        one connection      status: REGISTERED
    └── Party  IN-ACM  CPO <────────────────>    tokens, endpoints, version
                                                   │
                                                   └── Party  IN-VLT  EMSP
```

| Term | Definition | Where it comes from |
|---|---|---|
| Identity | A company you represent: your parties with the same codes | Your configuration |
| Platform | A partner's OCPI system, and your connection to it | Registration. Saved in your platform registry |
| Party | A company in one role: one of yours, or a partner's | Your configuration, or the partner's credentials or hub. A partner's are saved in your platform registry |

## Identities

An identity is a company that you represent in OCPI. You define it as your own [parties](#parties), one for each of its roles, each with a country code, a party id, the role and business details such as a name:

```ts
const identities: Party[] = [
  {
    country_code: "IN",
    party_id: "ACM",
    role: "CPO",
    business_details: { name: "Acme Charging" },
  },
];
```

You define your identities in the [configuration](../guides/configure.md#define-your-identities), and ocpikit never stores them. Parties with the same codes are one company. Most applications have one company. Its roles determine which of your modules partners can access.

### Supported setups

| Your company | Identities | Connections |
|---|---|---|
| A CPO | One party, with the role `CPO` | One for each eMSP or hub |
| An eMSP | One party, with the role `EMSP` | One for each CPO or hub |
| A company that is both | Two parties with the same codes, with the roles `CPO` and `EMSP` | One for each partner, whatever its roles |
| A charging management system (CMS) that hosts several CPOs | One party for each CPO | Separate connections for each CPO, each with its own tokens |
| A hub | One party, with the role `HUB` | One for each platform that it connects |

One client and one server are enough for each of these setups. In a CMS, the token of a request determines which CPO the request is for. See [Host several CPOs](../guides/configure.md#host-several-cpos).

## Platforms

A [platform](../reference/platform-registry.md#platform) is a partner's OCPI system. In ocpikit, the word always refers to the partner's side, never to your own.

ocpikit creates a platform when you invite a partner or accept its invite. A platform represents one connection between that partner and one of your identities. It stores:

- the identity it is connected to;
- its status;
- one token for each direction;
- the partner's versions URL, OCPI version and endpoints;
- whether it is a hub.

| Status | Meaning |
|---|---|
| `PENDING` | Registration has started but is not complete |
| `REGISTERED` | Registration is complete, and both sides can send requests |
| `SUSPENDED` | The connection has ended, or registration failed after your credentials were sent |

> **Note:** A `SUSPENDED` platform has no tokens, and never becomes active again. If the partner registers again, ocpikit creates a new platform with a new id.

## Parties

A [party](../reference/platform-registry.md#party) is a company in one role. It is identified by a country code, a party id and a [role](../reference/platform-registry.md#role), for example `IN`, `VLT` and `EMSP`. A company that is both a CPO and an eMSP is two parties. Your identities and your partners' parties are the same type, `Party`.

During registration, each side lists its parties in its credentials. ocpikit stores the partner's parties with the platform they belong to:

```text
 Regular platform                     Hub

 Acme Charging                        Hub X
   └── IN-ACM  CPO                      ├── NL-HBX  HUB    the hub itself
                                        ├── IN-ZAP  CPO    behind the hub
                                        └── IN-WAT  CPO    behind the hub
```

You send requests to a party, and ocpikit finds its platform:

```ts
const volt = client.party({ country_code: "IN", party_id: "VLT" });
await volt.sessions.putSession(session);
```

Your data already contains these values. For example, the token of a session contains the codes of the eMSP, and a location contains the codes of its CPO. ocpikit compares the codes without regard to case, as OCPI does. See [Data types](../guides/objects.md#data-types). The role is optional: ocpikit looks for the party in the roles that the operation goes to, and asks for the role only if the codes alone are ambiguous. See [Select the partner](../guides/send-requests.md#select-the-partner).

### Party status

| Status | Meaning |
|---|---|
| `CONNECTED` | The party is available |
| `OFFLINE` | The hub reports that the party is offline |
| `PLANNED` | The hub reports that the party will be connected in the future |
| `SUSPENDED` | The party is no longer available through this platform |

OCPI defines these values for parties behind a hub. ocpikit uses them for every party. A party on a regular platform is either `CONNECTED` or `SUSPENDED`.

## Registration

Two platforms register with each other once. OCPI calls this the credentials handshake. Registration starts with an **invite**: a versions URL and a one-time token, which one company sends to the other outside OCPI, for example by email.

```text
  Inviting platform                          Accepting platform
         │                                            │
         │  1. Invite: versions URL and token A       │
         │ ─────────────────────────────────────────> │
         │  2. GET versions and endpoints, token A    │
         │ <───────────────────────────────────────── │
         │  3. POST credentials, with token B         │
         │ <───────────────────────────────────────── │
         │  4. Response, with token C                 │
         │ ─────────────────────────────────────────> │
         │                                            │
  sends token B                              sends token C
```

Token A is valid only for registration. Afterwards, each side has its own token for its requests to the other. ocpikit stores them as the `incomingToken`, which the partner sends to you, and the `outgoingToken`, which you send to the partner.

You can send the invite or accept one from the partner. ocpikit runs every step after that, on both sides: it reads the versions and endpoints, exchanges the credentials, and saves the new tokens in your platform registry. [Register with a partner](../guides/registration.md) shows both ways to start.

## Hubs

A hub is a platform that forwards messages between many parties. You connect to it once, and can then reach every party behind it.

ocpikit recognizes a hub during registration, stores the parties behind it, and applies the status updates that the hub sends. You send requests to a party behind a hub in the same way as to any other party, so your code does not depend on how a partner is connected. See [Connect through a hub](../guides/registration.md#connect-through-a-hub).

### Your own hub

ocpikit can also act as a hub: an identity with the role `HUB`, and no other role. On each connection, the hub then has two sets of parties:

| Set | Comes from | A request or call |
|---|---|---|
| The platform's own parties | Its credentials, as for any partner | A request comes from one of them, and a call is for one of them |
| The parties that the platform reaches through the hub | Your registry's `listConnectedClients` | A request is for one of them, or for the hub itself, and a call comes from one of them, or from the hub itself |

ocpikit checks both, serves the hub's Hub Client Info, and announces the hub in its credentials. Your own code forwards each message with the client. See [Act as a hub](../guides/hub.md).

## One platform for each party

For each of your identities, a party belongs to one active platform, so a request always has exactly one destination. A `SUSPENDED` party does not count. If a second platform names the same party, the party stays where it is:

| Situation | Result |
|---|---|
| A partner registers with a party that another platform already has | Registration is refused, with `party_taken` |
| A hub's credentials list a party that you are connected to directly | That party is skipped. The hub's other parties are saved |
| A hub pushes the Hub Client Info of a party that you are connected to directly | The push is answered with OCPI status 2000, and nothing is saved |
| ocpikit reads a hub's list of parties, after registration or in `syncParties` | That party is skipped, with a warning and a `party.refused` event. The hub's other parties are saved |
| A hub sends a request for a party that you are connected to directly | The request is refused, with OCPI status 2001 |

The first connection keeps the party. If you joined a hub first, a party behind it that then registers with you directly is refused.

To move a party to another platform, [end its current connection](../guides/registration.md#end-a-connection) first. If the party is behind a hub, set only that party to `SUSPENDED` in your platform registry instead.

Ending a direct connection does not bring its party back to a hub that lists it. ocpikit skipped the party for the hub, and the hub sends the Hub Client Info of a party again only when something about it changes. After you end the direct connection, call [`server.syncParties(platformId)`](../reference/server.md#syncparties) with the hub's platform id. The hub's list is then read again, and the party is saved for the hub.

## Mapping to OCPI terms

OCPI has no name for some of these terms, and uses other names for the rest:

| ocpikit | OCPI |
|---|---|
| Identity | Your parties with the same codes: the `CredentialsRole` objects you send |
| Platform | A platform, together with the credentials exchanged with it |
| Party | A `CredentialsRole`, or a `ClientInfo` object behind a hub |
| `incomingToken`, `outgoingToken` | The `token` in each side's `Credentials` object |
| Invite | `CREDENTIALS_TOKEN_A` and a versions URL |
| Party status | `ConnectionStatus` |

[Platform registry interface](../reference/platform-registry.md) lists every field of a platform and a party. [Implement the platform registry](../guides/platform-registry.md) shows how to store them.
