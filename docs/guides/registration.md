# Register with a partner

Before two companies can exchange data over OCPI, their platforms register with each other: they exchange URLs, tokens and company details, in what OCPI calls the credentials handshake. You create an invite or accept one with a single call, and ocpikit performs the whole exchange and saves the connection in your platform registry.

You do this once for each partner. The partner's platform does not need to use ocpikit.

## How registration works

An invite contains two values: a versions URL and a one-time token. One company creates it, and sends it to the other outside OCPI, for example by email:

| Step | Who | What happens |
|---|---|---|
| 1 | The inviting company | Creates an invite, and sends it to the partner |
| 2 | The accepting company | Accepts the invite. Its platform reads the partner's endpoints, and sends its own credentials |
| 3 | Both platforms | Save the connection, with a new token for each direction |

It does not matter who creates the invite. Agree on it with your partner. An invite works with every OCPI platform.

[Platforms, parties and identities](../concepts/platforms-and-parties.md#registration) shows the messages in a diagram.

## Before you register

- **Your [server](configure.md#create-the-server) is running,** and the partner can reach its [`baseUrl`](../reference/configuration.md#baseurl). The partner sends requests to it during registration.
- **Your [handlers](handlers.md) are complete.** The partner reads your list of modules during registration.
- **Your [identity](configure.md#define-your-identities) is correct.** The partner receives its roles and business details.
- **Both companies use the same OCPI version.**

## Create an invite

Use [`server.createInvite`](../reference/server.md#createinvite):

```ts
const { platformId, versionsUrl, token } = await server.createInvite({
  name: "Volt Mobility",
});
```

Send `versionsUrl` and `token` to the partner. Keep `platformId`, the id of this connection in your platform registry. You need it to [manage the connection](#manage-a-connection). `name` is an optional label.

The platform has the status `PENDING` until the partner accepts the invite. Its status then changes to `REGISTERED`.

> **Note:** The token is a secret. Send it through a secure channel, and do not log it.

## Accept an invite

Use [`server.acceptInvite`](../reference/server.md#acceptinvite) with the two values that the partner sent you:

```ts
const invite = {
  versionsUrl: "https://cpo.example.com/ocpi/versions",
  token: process.env.INVITE_TOKEN ?? "",
};

const platform = await server.acceptInvite(invite, { name: "Acme Charging" });
```

The call returns when registration is complete. You can then [send requests](send-requests.md) to the partner. [`platform.endpoints`](../reference/platform-registry.md#platform) lists the modules that the partner supports.

## Choose the identity

If you have several identities, state which one the partner connects to:

```ts
const zap = { country_code: "IN", party_id: "ZAP" };

await server.createInvite({ name: "Volt Mobility", identity: zap });
await server.acceptInvite(invite, { name: "Volt Mobility", identity: zap });
```

Each identity has its own connection to the partner, so it needs its own invite. With one identity, leave this option out.

## What ocpikit does

During registration, ocpikit:

- creates the tokens, and exchanges them with the partner
- checks that the partner supports your OCPI version, and reads its endpoints
- sends your identity to the partner, and stores the partner's parties
- recognizes a hub, and reads the parties behind it
- saves the result in your [platform registry](platform-registry.md)

Afterwards, it handles the partner's requests to renew or end the connection.

## What you do

| Your task | Details |
|---|---|
| Protect the invite | Anyone who has it can register as your partner. It is valid until it is used |
| Start the exchange of data | ocpikit sends no data by itself. See [React to changes](#react-to-changes) |
| Renew the credentials | Once a month, and when your modules or details change. See [Renew credentials](#renew-credentials) |
| End connections that you no longer need | See [End a connection](#end-a-connection) |

## React to changes

Registration runs without your handlers and hooks. To run your own code when a connection changes, listen to an [event](../reference/events.md#registration) of the server:

```ts
server.on("platform.registered", async ({ platformId }) => {
  // Read the partner's data for the first time.
  await queue.add("first-read", { platformId });
});
```

| Event | Meaning |
|---|---|
| [`platform.registered`](../reference/events.md#platformregistered) | The partner is registered, and you can send requests to it |
| [`platform.updated`](../reference/events.md#platformupdated) | You or the partner renewed the credentials |
| [`platform.unregistered`](../reference/events.md#platformunregistered) | You or the partner ended the connection |
| [`handshake.failed`](../reference/events.md#handshakefailed) | A registration or a renewal failed. `error` contains the reason |

## Handle a failed registration

`acceptInvite` throws an error with the reason. If the partner accepts your invite and registration fails, you receive a `handshake.failed` event instead. These are the most common causes:

| Cause | Solution |
|---|---|
| The partner cannot reach your `baseUrl` | Make your server reachable, and accept the same invite again |
| The invite was already used | Ask the partner for a new invite |
| The partner does not support your OCPI version | Use a server and a client for the version that the partner supports |
| The company is already connected through another platform | End the other connection first, or keep using it |

[Troubleshooting](../troubleshooting.md#registration-fails) lists every cause.

## Manage a connection

### Renew credentials

[`server.updateCredentials`](../reference/server.md#updatecredentials) creates new tokens for both directions, reads the partner's endpoints again, and sends your current details to the partner:

```ts
await server.updateCredentials(platformId);
```

Call it when:

- you add or remove a module
- your `baseUrl`, roles or business details change
- a token may have been exposed
- a month has passed since the last renewal, as OCPI recommends

### End a connection

[`server.unregister`](../reference/server.md#unregister) ends the connection on both sides:

```ts
await server.unregister(platformId);
```

The platform stays in your registry with the status `SUSPENDED`, without tokens. If the partner cannot be reached, the call throws an error and the connection remains.

To connect again, use a new invite.

> **Note:** If all your requests to a partner fail with HTTP 401, the partner has ended the connection. Call `unregister`, and then register again.

## Connect through a hub

A hub is one platform with many parties behind it. You register with it once, in the same way as with any other partner. ocpikit stores the parties behind the hub, and keeps them up to date.

Send requests to a party behind the hub as if it were connected directly:

```ts
const zap = { country_code: "IN", party_id: "ZAP" };

const result = await client.party(zap).locations.getLocation({ location_id: "LOC1" });
```

To reach all parties at once, send the request to the hub itself, by its own codes:

```ts
const hub = { country_code: "NL", party_id: "HBX" };

// Read the locations of every CPO behind the hub.
const result = await client.party(hub).locations.listLocations();

// Send a token to every CPO behind the hub.
await client.party(hub).tokens.putToken(card);
```

In a handler, [`req.fromParty`](../reference/request.md#fromparty) is the party behind the hub that sent the request, and `req.platform` is the hub.

A party is reached through one connection. If the hub lists a party that you are already connected to another way, such as directly, that party stays on its connection and is skipped for the hub. [One platform for each party](../concepts/platforms-and-parties.md#one-platform-for-each-party) lists each case, and how to move a party.

To be the hub yourself, see [Act as a hub](hub.md).

## Complete examples

In the example applications, the CPO [creates an invite](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/cpo/src/cli/invite.ts), and the eMSP [accepts it](https://github.com/evpanda-labs/ocpikit-ts/blob/master/examples/emsp/src/cli/connect.ts).

## Reference

- [Server API](../reference/server.md#register-with-partners): every method, its options and its errors
- [Platform registry interface](../reference/platform-registry.md): the fields of a platform and a party
- [Registration events](../reference/events.md#registration): every event and its fields
