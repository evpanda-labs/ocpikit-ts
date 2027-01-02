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

You define your identities in the [configuration](../guides/configure.md#define-your-identities), and ocpikit never stores them. Parties with the same codes are one company. Most applications have one company. Its roles determine which of your modules partners can access. [Topologies](#topologies) shows the identities of each kind of company, with the platforms and parties that it gets.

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

## Topologies

Every topology uses the same server, client and platform registry. What differs is the identities in your configuration, and the platforms and parties that registration saves. On your side, a connection belongs to one company of yours. On the partner's side, it can carry several parties.

| Topology | Your identities | Platforms | Parties of a platform |
|---|---|---|---|
| [A CPO and an eMSP](#a-cpo-and-an-emsp) | One party, with the role `CPO` or `EMSP` | One for each partner | The partner's party |
| [A company that is both](#a-company-that-is-both) | Two parties with the same codes, with the roles `CPO` and `EMSP` | One for each partner, whatever its roles | The partner's parties, in each of its roles |
| [A partner with several parties](#a-partner-with-several-parties) | Any of these | One for the partner | Every party in its credentials |
| [A CMS that hosts several CPOs](#a-cms-that-hosts-several-cpos) | One party for each CPO | One for each CPO and partner | The partner's party |
| [Through a hub](#through-a-hub) | Any of these | One for the hub | The hub, and the parties behind it |
| [A hub of yours](#a-hub-of-yours) | One party, with the role `HUB` | One for each platform that it connects | The platform's own parties |
| [Both OCPI versions](#both-ocpi-versions) | The same identities | One for each partner, in the registry of its version | As in the other topologies |

One server and one client for each OCPI version are enough for each topology. The tables below show the records that your [platform registry](../reference/platform-registry.md) holds: a platform, with its `identity` and `hub` fields, and its parties. The ids, such as `p1`, are examples.

### A CPO and an eMSP

```text
 Your identity                          Platform p1
 IN-ACM  CPO  <──── one connection ────>  NL-EMS  EMSP
```

| Platform | `identity` | `hub` | Parties |
|---|---|---|---|
| `p1` | IN-ACM | `false` | NL-EMS `EMSP` |

The operation decides the side: your CPO sends `putLocation` and receives `putToken`. You never name your own party, because you have one, and `client.party(emsp)` finds `p1`. An eMSP is the same, with each module on the other side.

### A company that is both

```text
 Your identities                        Platform p1
 IN-ACM  CPO   ──┐
                 ├── one connection ────>  NL-VLT  CPO
 IN-ACM  EMSP  ──┘                         NL-VLT  EMSP
```

| Platform | `identity` | `hub` | Parties |
|---|---|---|---|
| `p1` | IN-ACM | `false` | NL-VLT `CPO`, NL-VLT `EMSP` |

- Your two parties have the same codes, so they are one company, with one connection to each partner.
- The operation decides which of your roles speaks: `putLocation` is sent as your CPO, and `putToken` as your eMSP. A request to your Tokens receiver is for your CPO, and [`req.toParty.role`](../reference/request.md#toparty) says so.
- If the partner is also both, its two parties are on one platform, as above, or on two, if it registered each role on its own.
- An operation that both sides have, such as `getLocation`, needs the role of a partner that is both: `client.party({ ...volt, role: "CPO" })` reads its location, and `role: "EMSP"` reads its copy of yours. Without the role, the call throws `missing_party`. See [Select the partner](../guides/send-requests.md#select-the-partner).

### A partner with several parties

A partner's credentials can list several parties, such as the eMSP brands of one group. It is one platform, with a record for each party:

```text
 Your identity                          Platform p1
 IN-ACM  CPO  <──── one connection ────>  NL-EMS  EMSP
                                          NL-FLT  EMSP
```

| Platform | `identity` | `hub` | Parties |
|---|---|---|---|
| `p1` | IN-ACM | `false` | NL-EMS `EMSP`, NL-FLT `EMSP` |

In a handler, [`req.fromParty`](../reference/request.md#fromparty) is the party that sent the request. A call names the party that it is for, and ocpikit sends it to `p1`, with that party in the routing headers.

### A CMS that hosts several CPOs

A charging management system (CMS) lists one party for each CPO that it hosts. Each CPO registers with each partner on its own, with its own invite and tokens:

```text
 Your identities                        Platforms
 IN-ACM  CPO  <──── connection p1 ─────>  NL-EMS  EMSP
 IN-ZAP  CPO  <──── connection p2 ─────>  NL-EMS  EMSP
```

| Platform | `identity` | `hub` | Parties |
|---|---|---|---|
| `p1` | IN-ACM | `false` | NL-EMS `EMSP` |
| `p2` | IN-ZAP | `false` | NL-EMS `EMSP` |

- The same partner party is on one platform for each CPO of yours. This is why [`getPlatformByParty(party, identity)`](../reference/platform-registry.md#getplatformbyparty) takes the identity: NL-EMS with IN-ACM is `p1`, and with IN-ZAP it is `p2`.
- `createInvite`, `acceptInvite` and `client.party` take the CPO as the `identity` option, and throw `missing_identity` without it. See [Host several CPOs](../guides/configure.md#host-several-cpos).
- In a handler, `req.toParty` is the CPO that the request is for, the identity of the platform that the token belongs to. A list handler returns only the objects of that CPO.

### Through a hub

When you connect to a hub, the hub is one platform. Its parties are the hub itself and the parties behind it, from its credentials and its Hub Client Info:

```text
 Your identity                          Platform p1, a hub
 IN-ACM  CPO  <──── one connection ────>  NL-HBX  HUB    the hub itself
                                          NL-EMS  EMSP   behind the hub
                                          NL-FLT  EMSP   behind the hub
```

| Platform | `identity` | `hub` | Parties |
|---|---|---|---|
| `p1` | IN-ACM | `true` | NL-HBX `HUB`, NL-EMS `EMSP`, NL-FLT `EMSP` |

- You send a request to a party behind the hub as to any other party. To reach every party at once, you send it to the hub itself. See [Connect through a hub](../guides/registration.md#connect-through-a-hub).
- ocpikit keeps the parties up to date from the hub's pushes, and [`syncParties`](../reference/server.md#syncparties) reads the hub's whole list again.
- You can join several hubs. Each one is a platform of its own.

### Direct and through a hub

For one company of yours, a partner party is reached one way only, so that every call has one destination. A hub that lists a party that you are connected to directly is skipped for that party. Another company of yours can still reach the party through the hub:

```text
 IN-ACM  ──── direct, p1 ─────────── NL-EMS   p1 keeps NL-EMS
 IN-ACM  ──── hub NL-HBX, p2 ─────── NL-EMS   skipped for p2: p1 has it
 IN-ZAP  ──── hub NL-HBX, p3 ─────── NL-EMS   saved for p3: another company of yours
```

[One platform for each party](#one-platform-for-each-party) lists every case, and how to move a party to another connection.

### A hub of yours

Your hub is one party with the role `HUB`, and no other role. Each platform that registers with it is a regular platform, with its own parties:

```text
 Platform p1                 Your identity                 Platform p2
 IN-CPO  CPO  <──── p1 ────>  DE-HUB  HUB  <──── p2 ────>  NL-EMS  EMSP
```

| Platform | `identity` | `hub` | Parties | Connected clients |
|---|---|---|---|---|
| `p1` | DE-HUB | `false` | IN-CPO `CPO` | NL-EMS `EMSP` |
| `p2` | DE-HUB | `false` | NL-EMS `EMSP` | IN-CPO `CPO` |

- `hub` is `false` on both records. It says whether the partner is a hub, and neither platform is one.
- ocpikit does not store the connected clients. Your registry's `listConnectedClients` returns them, from the parties that it already holds and from rules of your own, such as agreements between parties. See [Decide who reaches whom](../guides/hub.md#decide-who-reaches-whom).
- Each platform sees your hub as in [Through a hub](#through-a-hub): one platform, with the hub and the parties that it reaches.
- [Your own hub](#your-own-hub) explains the two sets of parties, and [Act as a hub](../guides/hub.md) what your code does.

### Both OCPI versions

A server and a client each use one OCPI version. To support partners on 2.2.1 and on 2.3.0, create a second server and client with the same identities, and with their own base URL and platform registry. A partner registers on one version, so its platform is in the registry of that version. Each topology above applies in each registry. See [Support both OCPI versions](../guides/configure.md#support-both-ocpi-versions).

### Not supported

ocpikit does not support two topologies that OCPI allows or does not describe:

- **One connection for several companies of yours.** OCPI lets one set of credentials list several parties in the same role, for example when a CPO provides white-label services for other CPOs. In ocpikit, a connection belongs to one company of yours, so a CMS registers each CPO with each partner. A partner's credentials can still list several parties, as in [A partner with several parties](#a-partner-with-several-parties).
- **A hub of yours connected to another hub.** ocpikit is built for a hub whose platforms are CPOs, eMSPs and other parties, not other hubs.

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
