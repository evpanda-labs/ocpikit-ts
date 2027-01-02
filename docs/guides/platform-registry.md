# Implement the platform registry

The platform registry stores your connections to partners: who they are, where to reach them, and the tokens that both sides use. You write six short methods that read and save these records in your own database, and ocpikit calls them: it creates the records during registration, looks up the token of every request, and finds the partner of every call.

```text
    request from a partner              request to a partner
               │                                  ▲
               ▼                                  │
       ┌───────────────┐                  ┌───────┴───────┐
       │    Server     │                  │    Client     │
       └───────┬───────┘                  └───────┬───────┘
               │ Which partner                    │ Where is this partner,
               │ sent this token?                 │ and which token do I send?
               ▼                                  ▼
 ┌─────────────────────────────────────────────────────────────┐
 │       Platform registry: six methods that you implement     │
 └──────────────────────────────┬──────────────────────────────┘
                                ▼
 ┌─────────────────────────────────────────────────────────────┐
 │             Your database: platforms and parties            │
 └─────────────────────────────────────────────────────────────┘
```

## What the registry is for

You register with a partner once, but every later request depends on the result. The registry keeps that result, so that:

- the server can identify the partner that sent a request;
- the client can find the partner's URLs and token;
- your connections are still there after a restart, and all instances of your application share them.

It stores two types of records:

| Record | One for each | Main contents |
|---|---|---|
| [Platform](../reference/platform-registry.md#platform) | Connection to a partner | Status, a token for each direction, OCPI version, endpoints |
| [Party](../reference/platform-registry.md#party) | Company and role on a platform, such as the eMSP `IN-VLT` | Status, business details |

ocpikit creates and updates these records when you [register with a partner](registration.md). You only provide the methods that read and save them. [Platforms, parties and identities](../concepts/platforms-and-parties.md) explains the two terms, and its [Topologies](../concepts/platforms-and-parties.md#topologies) show the records of each setup, from a single CPO to a hub. The reference lists every field of each record.

The registry stores connections and nothing else. Locations, sessions and CDRs stay in your own tables, which your [handlers](handlers.md) use. Your identities are part of the [configuration](configure.md#define-your-identities).

## How the registry is used

Give the same registry to the server and the client. ocpikit then calls its methods for you:

```ts
const config: OcpiConfig<"2.2.1"> = { ocpiVersion: "2.2.1", identities, registry };

const server = createOcpiServer({ ...config, baseUrl, handlers });
const client = createOcpiClient(config);
```

### By the server

The server reads and writes the registry:

| When | Methods | Purpose |
|---|---|---|
| A partner sends a request | `getPlatformByToken`, `listParties` | Identify the partner, and check that the sender is one of its parties |
| You [create an invite](registration.md#create-an-invite) | `savePlatform` | Save a new platform, with the token of the invite |
| You register with a partner, or [renew the credentials](registration.md#renew-credentials) | All six | Save the tokens, endpoints and parties |
| A [hub](registration.md#connect-through-a-hub) reports a change | `listParties`, `getPlatformByParty`, `saveParties` | Update the parties behind the hub |
| A connection [ends](registration.md#end-a-connection) | `savePlatform`, `listParties`, `saveParties` | Remove the tokens, and set the status to `SUSPENDED` |

If your database enforces the relation between the two tables, see [the order in which ocpikit saves the records](../reference/platform-registry.md#the-order-of-saves).

### By the client

The client only reads the registry:

| When | Methods | Purpose |
|---|---|---|
| You [send a request](send-requests.md) | `getPlatformByParty` | Find the partner's URL and token |
| A response contains an object of a different party | `listParties`, `getPlatformByParty` | Check that the object belongs to the partner |

### By your own code

You can also query the tables yourself. This example sends a location to every connected eMSP. `db.platforms.findMany` is your own query:

```ts
for (const platform of await db.platforms.findMany({ status: "REGISTERED" })) {
  for (const emsp of await registry.listParties(platform.id)) {
    if (emsp.role !== "EMSP" || emsp.status !== "CONNECTED") continue;
    const result = await client.party(emsp, { identity: platform.identity }).locations.putLocation(location);
    // A refusal or no response is an outcome, not an error: continue with the next eMSP.
    if (result.outcome !== "valid") log.warn("the location was not delivered", { platform: platform.id, outcome: result.outcome });
  }
}
```

## How authentication works

The server authenticates every request by default. A partner sends its token in the `Authorization` header, and the server uses the registry to find the platform that the token belongs to. The [status of the platform](../reference/platform-registry.md#status-of-a-platform) decides what happens next:

```text
 Authorization: Token <token>
         │
         ▼
 getPlatformByToken(token)
         │
         ├─ No platform    Refused with HTTP 401
         ├─ SUSPENDED      Refused with HTTP 401
         ├─ PENDING        Only registration is allowed
         └─ REGISTERED     The request continues, and your handler
                           receives the platform in req.platform
```

`getPlatformByToken` only finds the platform. ocpikit does the rest:

- **It creates the tokens.** During registration, ocpikit generates the token that the partner sends to you, and saves it as `incomingToken`.
- **It reads the header.** OCPI requires tokens to be Base64-encoded, but some partners send them unencoded. ocpikit tries both, so it can call `getPlatformByToken` twice for one request.
- **It checks the status.** Return the platform whatever its status is.
- **It keeps tokens out of your code.** [`req.platform`](../reference/request.md#ocpirequest) contains no tokens.

For the requests that you send, the client adds the other token, `outgoingToken`, to each one.

You cannot turn authentication off, but you can replace the token lookup with the [`authentication`](../reference/configuration.md#authentication) setting, for example if an API gateway verifies the tokens. See [Use custom authentication](middleware.md#use-custom-authentication). The server then calls `getPlatformById`, with the id that your function returns, instead of `getPlatformByToken`.

## Implement the methods

To start without a database, use [`memoryPlatformRegistry()`](../reference/platform-registry.md#memoryplatformregistry).

> **Warning:** `memoryPlatformRegistry()` is intended for development and tests, because it loses its data when the process ends.

For production, implement the six methods of the [`PlatformRegistry`](../reference/platform-registry.md#platformregistry) interface. Each one can return its result directly or as a promise:

| Method | What it must do |
|---|---|
| [`getPlatformById(id)`](../reference/platform-registry.md#getplatformbyid) | Return the platform with this id |
| [`getPlatformByToken(incomingToken)`](../reference/platform-registry.md#getplatformbytoken) | Return the platform with this `incomingToken` |
| [`getPlatformByParty(party, identity)`](../reference/platform-registry.md#getplatformbyparty) | Return the platform that has this party and is connected to this identity. Ignore platforms and parties that are `SUSPENDED` |
| [`savePlatform(platform)`](../reference/platform-registry.md#saveplatform) | Insert the platform, or replace the one with the same `id` |
| [`listParties(platformId)`](../reference/platform-registry.md#listparties) | Return all parties of this platform |
| [`saveParties(platformId, parties)`](../reference/platform-registry.md#saveparties) | Insert each party of this platform, or replace the one with the same platform id, `country_code`, `party_id` and `role` |

Follow these rules:

- **Return `null` or `undefined` if there is no match.** Do not throw an error.
- **Replace complete records.** If a field is absent, such as a token, clear the stored value.
- **Keep `SUSPENDED` records.** ocpikit never deletes a record. If a partner registers again, ocpikit creates a new platform, so its party can have an old record and a new one.
- **Make `incomingToken` unique and indexed.** The server looks it up for every request. The reference lists [everything that must be unique](../reference/platform-registry.md#what-is-unique).
- **Protect the tokens.** ocpikit passes them as plain text, and needs them back unchanged. If you encrypt them, also store a hash of `incomingToken` for the lookup.

## Example

This registry keeps its records in two tables, `db.platforms` and `db.parties`. Each party is stored with the id of its platform. Replace `findOne`, `findMany` and `save` with the functions of your database library. `save` inserts a record, or replaces the existing one:

```ts
const registry: PlatformRegistry = {
  async getPlatformById(id) {
    return db.platforms.findOne({ id });
  },

  async getPlatformByToken(incomingToken) {
    return db.platforms.findOne({ incomingToken });
  },

  async getPlatformByParty(party, identity) {
    // A partner that registered again has several records. Only one is active.
    for (const { platformId, status } of await db.parties.findMany(party)) {
      if (status === "SUSPENDED") continue;
      const platform = await db.platforms.findOne({ id: platformId, identity });
      if (platform && platform.status !== "SUSPENDED") return platform;
    }
    return undefined;
  },

  async savePlatform(platform) {
    await db.platforms.save(platform);
  },

  async listParties(platformId) {
    const rows = await db.parties.findMany({ platformId });
    return rows.map(({ platformId, ...party }: Party & { platformId: string }) => party);
  },

  async saveParties(platformId, parties) {
    for (const party of parties) await db.parties.save({ ...party, platformId });
  },
};
```

The example applications contain complete registries for [SQLite](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/registry.ts) and [MongoDB](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/registry.ts).

## Reference

[Platform registry interface](../reference/platform-registry.md) describes each method, and every field of a platform and a party.
