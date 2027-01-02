# Implement handlers

A handler is your code for one OCPI module: an object of methods that take and return OCPI objects. ocpikit does the rest of each request, from authentication and routing to validation, paging and OCPI's response envelope, so a method holds only your own logic.

When a partner sends a request, ocpikit checks it and calls the matching method of your handler. The method reads or writes your database, and ocpikit sends its result to the partner.

## Where handlers are used

Handlers belong to the server. They run only for the requests that you receive. To send a request yourself, use the client. See [Send requests](send-requests.md).

A request reaches your handler after authentication, your middleware, validation and your `beforeHandle` hooks. The diagram in [Request lifecycle](../concepts/request-lifecycle.md#requests-you-receive) shows the complete path, from the partner to your handler and back.

Every OCPI module has two interfaces, and a handler implements one of them:

| Interface | Who implements it | What the handler does |
|---|---|---|
| Sender | The company that owns the data | Returns the data when a partner reads it. Example: a CPO returns its locations |
| Receiver | The company that uses the data | Stores the data that a partner sends. Example: an eMSP stores the locations of a CPO |

Commands and Charging Profiles work differently: the receiver carries out what the partner asks for, and the sender receives the result later. See [Send and receive commands](commands.md).

Handlers implement OCPI's functional modules, such as Locations, Sessions and CDRs. Implement only the ones that you support. Partners see them in your list of endpoints.

ocpikit implements the [configuration modules](../concepts/ocpi-overview.md#two-kinds-of-modules) itself: Versions, Credentials and Hub Client Info. You do not write handlers for Versions and Credentials: you register with partners through the methods of the server. See [Register with a partner](registration.md). For Hub Client Info, a receiver handler is optional. ocpikit saves the parties that a hub reports without one, and calls your handler as well if you add one.

## Define a handler

A handler is an object with one method for each operation of its interface. For example, an eMSP implements the interface [`TariffsReceiver`](../reference/modules-2.2.1.md#tariffsreceiver) to receive the tariffs of its CPOs. It has three methods:

| Method | A CPO calls it to | Receives | Returns |
|---|---|---|---|
| `putTariff` | Create or replace a tariff | `req`, `tariff` | Nothing |
| `getTariff` | Read a tariff that it has sent | `req` | The tariff |
| `deleteTariff` | Delete a tariff | `req` | Nothing |

This handler implements them:

```ts
const tariffs: ocpi.TariffsReceiver = {
  async putTariff(req, tariff) {
    await db.tariffs.save(tariff);
  },

  async getTariff(req) {
    const tariff = await db.tariffs.find(req.params);
    if (!tariff) throw OcpiError.notFound();
    return tariff;
  },

  async deleteTariff(req) {
    await db.tariffs.delete(req.params);
  },
};
```

Every method works in the same way:

- It receives the request as `req`. If the request contains an OCPI object, that object is the second argument, already validated and typed.
- It returns the result, or a promise of it.
- It throws an [`OcpiError`](../reference/errors.md#ocpierror) to refuse the request.

Add the handler to the server, under the names of its module and interface:

```ts
const server = createOcpiServer({
  ...config,
  baseUrl: "https://emsp.example.com/ocpi",
  handlers: {
    tariffs: { receiver: tariffs },
  },
});
```

A handler can also be an instance of a class.

## Choose the interfaces

Your role decides which interface of a module you implement:

| Module | CPO | eMSP |
|---|---|---|
| `locations` | [`LocationsSender`](../reference/modules-2.2.1.md#locationssender) | [`LocationsReceiver`](../reference/modules-2.2.1.md#locationsreceiver) |
| `tariffs` | [`TariffsSender`](../reference/modules-2.2.1.md#tariffssender) | [`TariffsReceiver`](../reference/modules-2.2.1.md#tariffsreceiver) |
| `tokens` | [`TokensReceiver`](../reference/modules-2.2.1.md#tokensreceiver) | [`TokensSender`](../reference/modules-2.2.1.md#tokenssender) |
| `sessions` | [`SessionsSender`](../reference/modules-2.2.1.md#sessionssender) | [`SessionsReceiver`](../reference/modules-2.2.1.md#sessionsreceiver) |
| `cdrs` | [`CDRsSender`](../reference/modules-2.2.1.md#cdrssender) | [`CDRsReceiver`](../reference/modules-2.2.1.md#cdrsreceiver) |
| `commands` | [`CommandsReceiver`](../reference/modules-2.2.1.md#commandsreceiver) | [`CommandsSender`](../reference/modules-2.2.1.md#commandssender) |
| `chargingprofiles` | [`ChargingProfilesReceiver`](../reference/modules-2.2.1.md#chargingprofilesreceiver) | [`ChargingProfilesSender`](../reference/modules-2.2.1.md#chargingprofilessender) |

A company with both roles implements both: `{ locations: { sender, receiver } }`.

The interfaces are in the version that you import as `ocpi`: `@evpanda/ocpikit/v221`, or `@evpanda/ocpikit/v230` for [OCPI 2.3.0](../reference/modules-2.3.0.md), which has more modules. The methods are named after what they do: `listTariffs` returns a list, `getTariff` returns one tariff, and `putTariff` stores one. [Modules and methods](../reference/methods.md) lists the methods of every interface.

### Required and optional methods

Implement every method of the interface. If one is missing, TypeScript reports it, and [`createOcpiServer`](../reference/configuration.md#createocpiserver) throws an error.

OCPI makes a few methods optional, such as the individual commands. If you do not support one, set it to [`notImplemented`](../reference/request.md#notimplemented). Partners then receive the response that OCPI defines for this case:

```ts
const commands: ocpi.CommandsReceiver = {
  async sendStartSession(req, command) {
    await queue.add("start", command);
    return { result: "ACCEPTED", timeout: 30 };
  },
  async sendStopSession(req, command) {
    await queue.add("stop", command);
    return { result: "ACCEPTED", timeout: 30 };
  },
  sendReserveNow: notImplemented,
  sendCancelReservation: notImplemented,
  sendUnlockConnector: notImplemented,
};
```

> **Note:** Implement `sendStartSession` and `sendStopSession` together, or neither of them. The same applies to `sendReserveNow` and `sendCancelReservation`.

## What ocpikit does

ocpikit does this work for every request, so your methods do not have to.

Before it calls your method, ocpikit:

- authenticates the partner
- checks which party sent the request, and which of your identities it is for
- checks that the partner changes only its own objects
- validates the object, and checks that its ids match the URL, and that the `type` of a token matches the query
- reads the query: `offset` and `limit` are always set, and `limit` is never more than your [`maxPageSize`](../reference/configuration.md#maxpagesize). A token's `type` is always set too, to `RFID` if the URL names none
- writes the `country_code` and `party_id` of the URL in capitals, because OCPI compares them without regard to case

If a check fails, your method is not called, and the partner receives an error.

After your method has returned, ocpikit:

- validates your result, and does not send an object that belongs to another company
- creates the response, with the OCPI status, the routing headers and the link to the next page of a list
- writes one log line

## What you do

These parts depend on your data, so ocpikit leaves them to you:

| Your task | Details |
|---|---|
| Store and read the objects | ocpikit stores only your connections. See [Store objects](objects.md#store-objects) |
| Identify an object by its owner and its id | Two partners can use the same id. Use `country_code`, `party_id` and the id together. Ids are [case-insensitive](../reference/types.md#cistring) |
| Limit what a partner can read | An eMSP may read only the sessions and CDRs of its own drivers. See [Return a list](#return-a-list) |
| Accept the same request twice | A partner sends an object again if your response was lost. Replace the stored object. If a CDR arrives again, keep the first one |
| Ignore older updates | Requests can arrive in the wrong order. Compare `last_updated` before you replace an object |
| Check references to your own data | For example, whether you know the token of a CDR. You can do this in a [hook](#use-middleware-and-hooks) |
| Respond quickly | The partner is waiting. Do long tasks, such as billing, in a background job |

## Write a method

### Read the request

These are the properties of `req` that most methods need. [`OcpiRequest`](../reference/request.md#ocpirequest) lists all of them:

| Property | Contents |
|---|---|
| [`req.params`](../reference/request.md#ocpirequest) | The ids in the URL, such as `tariff_id` |
| [`req.query`](../reference/request.md#ocpirequest) | The query parameters, such as `offset` and `limit` |
| [`req.fromParty`](../reference/request.md#fromparty) | The party that sent the request |
| [`req.toParty`](../reference/request.md#toparty) | Your identity that the request is for. For a hub of yours, the connected client named in `OCPI-to`, or the hub itself |
| [`req.platform`](../reference/request.md#exchange) | The platform that the request came through |

### Return a result

Return only the data. [What a handler returns](../reference/request.md#what-a-handler-returns) has the exact rules:

| Operation | Return value |
|---|---|
| Read an object | The object |
| Read a list | One page of objects and the total number: `{ items, total }` |
| Create or replace an object with `PUT` or `POST` | Nothing, or `{ created: true }` when the object is new to you: the partner then receives HTTP 201, as OCPI asks. See [`Stored`](../reference/request.md#stored) |
| Update or delete an object | Nothing |
| [Command](commands.md#accept-a-command) | The first response, such as `{ result: "ACCEPTED", timeout: 30 }` |

### Return an error

To refuse a request, throw an [`OcpiError`](../reference/errors.md#ocpierror):

```ts
throw OcpiError.notFound(); // the object does not exist
throw OcpiError.invalid("this tariff is locked"); // OCPI status 2001
throw new OcpiError(2000, "Too many requests", 429); // OCPI status, message and HTTP status
```

For any other error, such as a failed database query, the partner receives OCPI status 3000 without details. ocpikit writes the error to the console.

## Use middleware and hooks

Some code does not belong in a single method, such as a rate limit or a check that several modules need. Add it to the server as middleware or as a hook:

| Setting | When it runs | Use it to |
|---|---|---|
| [`middleware`](../reference/configuration.md#middleware-server) | Around the request, before the object is read | Limit requests, measure time, or set response headers |
| [`beforeHandle`](../reference/configuration.md#beforehandle) | After validation, before your method | Check the object against your data, and refuse it |
| [`afterHandle`](../reference/configuration.md#afterhandle) | After your method has succeeded | Start follow-up work, such as billing |

[Server hooks](middleware.md#server-hooks) shows a hook that refuses a CDR for an unknown token, and one that creates an invoice.

If a `beforeHandle` hook throws, your method is not called. If your method throws, the `afterHandle` hooks do not run. [Add middleware and hooks](middleware.md) covers them in detail.

## Examples

### Return a list

`offset`, `limit` and the date filters are in [`req.query`](../reference/request.md#pagequery). Use a stable order, filter on `last_updated`, and return only the objects that the partner may see:

```ts
const sessions: ocpi.SessionsSender = {
  async listSessions(req) {
    if (!req.fromParty) throw OcpiError.invalid("The OCPI-from headers are required");
    // date_from is inclusive, and date_to is exclusive.
    const { offset, limit, ...dates } = req.query;
    const filter = { owner: req.toParty, emsp: req.fromParty, ...dates };
    return {
      items: await db.sessions.list({ ...filter, offset, limit }),
      total: await db.sessions.count(filter),
    };
  },
  putChargingPreferences: notImplemented,
};
```

ocpikit turns `total` into the `X-Total-Count` header, and builds the `Link` to the next page with the same filters, so the handler returns only the page. Return at most `limit` items. A page with more items, or a `total` that is not a whole number of 0 or more, is not sent: the partner receives OCPI status 3000.

> **Note:** Locations and tariffs are usually visible to every partner. Sessions and CDRs are not: an eMSP may read only those of its own drivers. ocpikit cannot check this for you.

If you have several identities, return only the objects of `req.toParty`.

### Apply a partial update

A `PATCH` request contains only the fields that changed. [`ocpi.patch`](../reference/types.md#patch) applies them to the stored object:

```ts
const sessions: ocpi.SessionsReceiver = {
  async patchSession(req, fields) {
    const session = await db.sessions.get(req.params);
    if (!session) throw OcpiError.notFound();
    await db.sessions.save(ocpi.patch("Session", session, fields));
  },
  // ...with getSession and putSession
};
```

To update an EVSE or connector inside a location, use [`ocpi.withEvse`](../reference/types.md#withevse) and [`ocpi.withConnector`](../reference/types.md#withconnector). See [Update objects](objects.md#update-objects).

### Authorize a token

A CPO can ask an eMSP in real time whether a driver may charge. The eMSP decides in [`authorizeToken`](../reference/modules-2.2.1.md#tokenssender):

```ts
const tokens: ocpi.TokensSender = {
  async authorizeToken(req, references) {
    // req.query.type is RFID if the URL names no type.
    const token: ocpi.Token | undefined = await db.tokens.get(req.params.token_uid, req.query.type);
    if (!token) throw OcpiError.notFound();
    if (!token.valid) return { allowed: "BLOCKED", token };
    // references: where the driver is, if the CPO sent it.
    return { allowed: "ALLOWED", token, location: references };
  },
  // ...with listTokens
};
```

### Complete handlers

The example applications have a file for each module: [CPO handlers](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/cpo/src/handlers) and [eMSP handlers](https://github.com/evpanda-labs/ocpikit-ts/tree/master/examples/emsp/src/handlers).

## Reference

- [Modules and methods](../reference/methods.md): the method for every OCPI operation
- [OCPI 2.2.1 modules](../reference/modules-2.2.1.md) and [OCPI 2.3.0 modules](../reference/modules-2.3.0.md): the parameters, object and result of every method
- [Request and handler types](../reference/request.md): every property and type
