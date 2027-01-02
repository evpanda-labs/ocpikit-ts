# Act as a hub

A hub connects many platforms, and passes on what each one sends to the others. With ocpikit, your hub is an identity with the role `HUB`. ocpikit registers each platform, tells it which parties it reaches through you, and checks every request and call. Your own code decides where each message goes.

## How a hub works

On each connection, your hub has two sets of parties:

| Set | What it is | Where ocpikit reads it |
|---|---|---|
| The platform's own parties | The parties in the platform's credentials, as for any partner | [`listParties`](../reference/platform-registry.md#listparties) |
| The parties it reaches through you | The parties of your other platforms that this platform may exchange messages with | [`listConnectedClients`](../reference/platform-registry.md#listconnectedclients) |

A request from a platform comes from one of its own parties. It is for a party that the platform reaches, or for the hub itself. A call that you send to a platform is for one of its own parties. It comes from a party that the platform reaches, or from the hub itself.

```text
 CPO platform             your hub, DE-HUB              eMSP platform
 IN-CPO  -- request --->  your handler  --- call --->   NL-EMS
         OCPI-from IN-CPO               OCPI-from IN-CPO
         OCPI-to   NL-EMS               OCPI-to   NL-EMS
```

## What ocpikit does

- **Registration.** Platforms register with your hub as with any partner, with an [invite](registration.md#create-an-invite). The hub announces itself as OCPI defines. In 2.2.1, its credentials contain one role, `HUB`. In 2.3.0, they contain `hub_party_id` and the parties that the platform reaches, those with business details. A 2.3.0 hub that reaches nobody yet announces itself with the role `OTHER`, because OCPI requires one role.
- **Hub Client Info.** ocpikit serves the sender side: the parties that the platform reaches, with their `status` and `last_updated`, filtered by `date_from` and `date_to`, in pages. A party without a status is `CONNECTED`. A `SUSPENDED` party stays in the list with that status, because OCPI never deletes a ClientInfo, and the platform no longer reaches it. The version details list this side, and not the receiver side.
- **Routing headers of a request.** `OCPI-to` may name the hub, or a party that the platform reaches through it, in a role on that side of the module. [`req.toParty`](../reference/request.md#toparty) is that party, or the hub itself when `OCPI-to` is missing. Any other party is answered with OCPI status 4001, Unknown receiver. The response has the routing headers of the request, swapped. For a request without `OCPI-to`, set them as [Answer an open routing request](#answer-an-open-routing-request) shows.
- **Owners in a response.** What your sender handler returns must belong to `req.toParty`. When the request is for the hub itself, it may also contain the objects of the parties that the platform reaches, as a list for the hub does. Anything else is not sent: the platform receives OCPI status 3000, and the server logs the error.
- **Your company's codes.** Nobody else may use the hub's country code and party id, in any role: a platform that lists them as its own is left without them, and a request that names them as its sender or as an owner is refused with OCPI status 2001.
- **Calls.** A call is from the hub itself, or, with the [`fromParty`](../reference/client.md#calloptions) option, from a party that the platform reaches. The object that you send must belong to that party. A call from the hub itself may send the object of any party that the platform reaches, as a Broadcast Push does.

## What you do

- Decide which platforms reach which parties, and return them from `listConnectedClients`. See [Decide who reaches whom](#decide-who-reaches-whom).
- Forward a request to the platform of the party it is for, and return the answer.
- Send a push for the hub itself on to every platform that should receive it.
- Tell each platform when a party that it reaches changes, with `putClientInfo`.
- Decide what each platform may see.

## Configure the hub

A hub is one party with the role `HUB`, and no other role:

```ts
const identities: Party[] = [
  {
    country_code: "DE",
    party_id: "HUB",
    role: "HUB",
    business_details: { name: "Example Hub" },
  },
];
```

Your [platform registry](platform-registry.md) needs a seventh method, `listConnectedClients`. It returns the hub's connected clients that a platform may deal with, the same list that the platform gets in Hub Client Info: the parties of your other platforms, with their status and business details, never the platform's own. ocpikit leaves out a party with the role `HUB`. [`memoryPlatformRegistry`](../reference/platform-registry.md#memoryplatformregistry) lets every party reach every other:

```ts
const hubRegistry: PlatformRegistry = {
  ...registry,
  listConnectedClients: (platformId) => db.parties.clientsFor(platformId),
};
```

ocpikit calls it for requests and calls that name another party than the hub, for a list or a push of the hub itself that contains the objects of other parties, for Hub Client Info, and for the credentials in OCPI 2.3.0. Keep it quick.

## Decide who reaches whom

ocpikit does not store which platform reaches which party. `listConnectedClients(platformId)` works it out from the records that your registry already holds, with rules of your own where you need them, and ocpikit uses only what it returns.

For example, two platforms are registered with your hub: `p1` for the CPO IN-CPO, and `p2` for the eMSP NL-EMS. [A hub of yours](../concepts/platforms-and-parties.md#a-hub-of-yours) shows their records. When every platform reaches the parties of all the others, as with `memoryPlatformRegistry`, the method reads the parties of the hub's other platforms that are not `SUSPENDED`. Each party keeps its own status:

```sql
-- The column names are examples: platforms.identity holds your hub's codes.
SELECT pa.*
FROM parties pa
JOIN platforms pl ON pl.id = pa.platform_id
WHERE pl.identity = (SELECT identity FROM platforms WHERE id = :platformId)
  AND pl.status <> 'SUSPENDED'
  AND pa.platform_id <> :platformId;
```

| Platform | Its parties | Connected clients |
|---|---|---|
| `p1` | IN-CPO `CPO` | NL-EMS `EMSP` |
| `p2` | NL-EMS `EMSP` | IN-CPO `CPO` |

When a party reaches only the partners that it has an agreement with, keep the agreements in a table of your own, with one row for each platform and each party that it reaches. An agreement in both directions is two rows:

| `platform_id` | `country_code` | `party_id` | `role` |
|---|---|---|---|
| `p1` | NL | EMS | `EMSP` |
| `p2` | IN | CPO | `CPO` |

Then join it in the same query:

```sql
SELECT pa.*
FROM parties pa
JOIN platforms pl ON pl.id = pa.platform_id
JOIN agreements ag ON ag.platform_id = :platformId
  AND ag.country_code = pa.country_code
  AND ag.party_id = pa.party_id
  AND ag.role = pa.role
WHERE pl.identity = (SELECT identity FROM platforms WHERE id = :platformId)
  AND pl.status <> 'SUSPENDED'
  AND pa.platform_id <> :platformId;
```

The agreements are your hub's own data, and ocpikit never reads them. When one changes, tell the platforms that it concerns, as [Tell a platform of a change](#tell-a-platform-of-a-change) shows.

## Forward a request

A handler of the hub sends the request on with the client, as from the party that sent it, and returns the answer. [`OcpiError.forwarded`](../reference/errors.md#ocpierror) turns a call that did not succeed into the error that OCPI has a hub return:

```ts
function forwarded<T>(result: ClientResult<T, unknown>): T {
  if (result.outcome === "valid" || result.outcome === "invalid") return result.data;
  throw OcpiError.forwarded(result);
}

const hubLocations: v221.LocationsSender = {
  // ...
  getLocation: async (req) =>
    forwarded(await client.party(req.toParty).locations.getLocation(req.params, { fromParty: req.fromParty })),
};
```

| Result of the forwarded call | Error for the platform |
|---|---|
| `refused`, with an OCPI status from 2000 to 4999 | The same status and message. HTTP 404 stays 404, and 2000 with HTTP 404 becomes 2003 in Locations and 2004 in Tokens, as with `OcpiError.notFound()` |
| `refused`, with HTTP 401 | 4003, `Connection problem: the receiving party is not connected` |
| `refused`, any other | 4000, `The receiving party answered HTTP`, with the HTTP status that it answered |
| `unreachable`, after the timeout | 4002, `Timeout on forwarded request` |
| `unreachable`, any other | 4003, `Connection problem: the receiving party is not connected` |
| `unreadable` | 4000, `The receiving party's answer could not be used` |

## Send on a push for the hub itself

A push that names the hub in `OCPI-to` is for every party that should have it, as OCPI's Broadcast Push. The hub answers the sender, and then sends the push on from the hub itself: the URL keeps the owner of the object. What a receiver answers stays with the hub. Do not pass it back with `OcpiError.forwarded`, which OCPI allows only for a request that is not a broadcast. A push without `OCPI-to` leaves it to the hub to find the party, and this example sends it to everyone as well:

```ts
const hubReceiver: v221.LocationsReceiver = {
  // ...
  putLocation: async (req, location) => {
    if (req.toParty.role !== "HUB") {
      forwarded(await client.party(req.toParty).locations.putLocation(location, { fromParty: req.fromParty }));
      return;
    }
    // Sent after the answer, one receiver at a time: a receiver that fails does not stop the others.
    for (const emsp of await db.emspsReachedBy(req.fromParty)) {
      queue.add(() => client.party(emsp).locations.putLocation(location));
    }
  },
};
```

## Return a list for the hub itself

A list that names the hub, or no party, contains the objects of every party that the platform reaches, as OCPI's GET All via Hubs. A hub usually keeps copies of what it forwards, and returns a page of them:

```ts
const hubList: v221.LocationsSender = {
  // ...
  listLocations: async (req) =>
    req.toParty.role === "HUB"
      ? db.locations.pageFor(req.platform.id, req.query)
      : forwarded(await client.party(req.toParty).locations.listLocations(req.query, { fromParty: req.fromParty })),
};
```

## Answer an open routing request

A request without `OCPI-to`, other than a list, is OCPI's Open Routing Request: the platform leaves it to the hub to find the party, and `req.toParty` is the hub. Find the party, forward the request to it, and name it in the `OCPI-from` headers of the response, as OCPI asks. ocpikit names the hub there unless you set them, for example with an [`afterHandle`](../reference/configuration.md#afterhandle) hook that reads what the handler kept in `req.values`:

```ts
const hubSender: v221.LocationsSender = {
  // ...
  getLocation: async (req) => {
    const cpo = req.toParty.role === "HUB" ? await db.ownerOfLocation(req.params.location_id) : req.toParty;
    req.values.set("answeredBy", cpo);
    return forwarded(await client.party(cpo).locations.getLocation(req.params, { fromParty: req.fromParty }));
  },
};

const answeredBy: v221.AfterHandle = ({ values, response }) => {
  const party = values.get("answeredBy") as Pick<Party, "country_code" | "party_id"> | undefined;
  if (!party) return;
  response.headers.set("OCPI-from-country-code", party.country_code);
  response.headers.set("OCPI-from-party-id", party.party_id);
};
```

## Tell a platform of a change

When a party joins, leaves or changes its status, push its ClientInfo to every platform that reaches it. The URL contains the party's codes, and the call has no routing headers:

```ts
await client.party(acme).hubclientinfo.putClientInfo({
  country_code: "NL",
  party_id: CiString.of("EMS"),
  role: "EMSP",
  status: "CONNECTED",
  last_updated: DateTime.now(),
});
```

A platform can also read the whole list again with [`syncParties`](../reference/server.md#syncparties).

## Errors

| Error | Cause |
|---|---|
| `invalid_config`, `is a HUB and also` | One of your companies has the role `HUB` and another role. With an `identities` function, a call throws `invalid_identities` instead, and a request is answered with OCPI status 3000 |
| `invalid_config`, `has no listConnectedClients, which a hub needs` | The registry has no `listConnectedClients`. With an `identities` function, a call that needs it throws the error, and a request that needs it is answered with OCPI status 3000, with the error in the log |
| `foreign_party`, `fromParty ... is not a party that platform ... reaches` | `fromParty` names a party that the platform does not reach through the hub |
| `foreign_party`, `nor a party that platform ... reaches through it` | A call from the hub itself sends the object of a party that the platform does not reach |
| `foreign_party`, `putClientInfo: ... is not a party that platform ... reaches through` | The ClientInfo is of a party that `listConnectedClients` does not give for this platform, or in another role |
| `invalid_param`, `only a hub sends ClientInfo` | `putClientInfo` was called by a company that is not a hub |
| OCPI status 4001 to the platform | `OCPI-to` names a party that the platform does not reach, or not in a role on that side |
| OCPI status 3000 to the platform, `invalid_result` in the log | A sender handler returned an object of a party that the request is not for |

## Reference

- [Platforms, parties and identities](../concepts/platforms-and-parties.md#hubs)
- [`listConnectedClients`](../reference/platform-registry.md#listconnectedclients)
- [`fromParty`](../reference/client.md#calloptions) and [The sender of a call](../reference/client.md#the-sender-of-a-call)
- [`req.toParty`](../reference/request.md#toparty)
- [`OcpiError.forwarded`](../reference/errors.md#ocpierror)
