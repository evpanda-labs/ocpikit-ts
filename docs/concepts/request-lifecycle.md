# Request lifecycle

Every request passes through the same steps in the same order, and ocpikit runs all of them except the ones marked as yours. This page shows the steps of the requests that you receive and of the requests that you send, so that you know what is already checked when your code runs.

## Requests you receive

```text
 Request from a partner
   │
   ├─  1. Logging starts
   ├─  2. Authentication                   the token identifies the platform
   ├─  3. Sender, recipient and ownership  checked against the platform's parties
   ├─  4. Your middleware
   ├─  5. Body and query                   validated, and its owner checked
   ├─  6. Your beforeHandle hooks
   ├─  7. Your handler
   ├─  8. Your afterHandle hooks
   ├─  9. Your result                      validated
   ├─ 10. Your middleware                  receives the response
   └─ 11. Logging ends
   ▼
 Response to the partner
```

The body is read only after authentication, and after your middleware has called `next()`. A request that is refused earlier therefore uses few resources. One exception: when you and the partner are both on both sides of a module, such as Charging Profiles, one URL can match an operation of each side. ocpikit then reads the body after authentication but before your middleware, to tell which operation is meant. The body limits, such as [`maxBodyBytes`](../reference/configuration.md#maxbodybytes), apply in both cases.

> **Note:** A request that is refused in steps 2 or 3 does not reach your middleware. It is still logged, and reported in a [`request.refused`](../reference/events.md#requestrefused) event.

## Requests you send

```text
 client.party(...).cdrs.postCdr(cdr)
   │
   ├─ 1. Your object             validated
   ├─ 2. Your beforeCall hooks
   ├─ 3. Logging starts
   ├─ 4. Your middleware
   ├─ 5. The request             sent with the token and routing headers
   ├─ 6. Your middleware         receives the response
   ├─ 7. Logging ends
   ├─ 8. The partner's response  validated
   └─ 9. Your afterCall hooks     if the outcome is valid or invalid
   ▼
 Result returned to your code    its outcome, data and issues
```

If a `GET` request is [retried](../reference/configuration.md#retry), all attempts happen in step 5.

## Authentication

ocpikit authenticates every request before your code runs:

1. **The token identifies the platform.** An unknown or missing token is refused with HTTP 401.
2. **The platform must be registered.** A platform that is still registering can use only the Versions and Credentials modules.
3. **The module must be available** to the platform, based on the roles of your identity. The response to any other URL is HTTP 404.
4. **The sender must be a party of the platform,** and the recipient must be your identity. Two cases differ:
   - **A partner that is a hub** may send for any party behind it, but not for your own company, nor for a party that you are connected to another way.
   - **A hub of yours** also receives requests for its connected clients, the parties that the platform reaches through it. A request for a party that the platform does not reach is refused with OCPI status 4001. See [Act as a hub](../guides/hub.md).
5. **The object must belong to the sender.** A CPO cannot update the locations of another CPO.

Your handler therefore receives only requests from a registered partner, for a module that it may use, and only objects that the partner owns. Authentication cannot be turned off, but you can [replace the token lookup](../guides/middleware.md#use-custom-authentication). Tokens never appear in your handlers, logs, events or errors.

## Sender and recipient

OCPI uses routing headers to state which party a message comes from, and which party it is for. ocpikit sets them on every request and response, and reads them for you. In your code, they are properties of [the request](../reference/request.md#ocpirequest):

| Property | Meaning |
|---|---|
| [`req.fromParty`](../reference/request.md#fromparty) | The party that sent the request. It is `undefined` only if a platform has several parties and the request does not name one |
| [`req.toParty`](../reference/request.md#toparty) | Your identity that the request is for. For a hub of yours, the connected client named in the `OCPI-to` headers, or the hub itself |
| [`req.platform`](../reference/request.md#exchange) | The platform that the request came through |

## Validation

Every object is validated against the OCPI specification: required fields, types, lengths, formats and enum values, and then rules that involve several fields. [Validation rules](../reference/validation.md) lists every rule. What happens to an invalid object depends on where it is:

| Object | Result if it is invalid |
|---|---|
| In a request you receive | The partner receives OCPI status 2001. Your handler is not called |
| Returned by your handler | The partner receives OCPI status 3000 |
| In a request you send | The call throws, and nothing is sent |
| In the response to a request you send | The call returns it as the partner sent it, with the outcome `invalid` and its issues |

With the defaults, your handler receives only objects that have passed every check. You can [add your own rules](../guides/objects.md#add-your-own-rules), and [turn off each of the first three checks](../guides/objects.md#invalid-objects).

## Where to add your code

| Goal | Use |
|---|---|
| Serve data, or store what a partner sends | A [handler](../guides/handlers.md) |
| Check an object against your database | A [`beforeHandle` hook](../guides/middleware.md#hooks) |
| Act after a handler has succeeded | An [`afterHandle` hook](../guides/middleware.md#hooks) |
| Act on every authenticated request, including failed ones | [Middleware](../guides/middleware.md) |
| Add a rule for an object, in both directions | A [validator](../guides/objects.md#add-your-own-rules) |

The server and the client have separate middleware and hooks.

## Values set automatically

ocpikit sets these values, so your code does not:

| Value | Set on |
|---|---|
| `X-Request-ID` and `X-Correlation-ID` | Every request that you send, and every response |
| Routing headers | Every request that you send, and every response. You can set your own on a response |
| `Link`, `X-Total-Count` and `X-Limit` | The response to a list request |
| `Location` | The response to a CDR you receive |

All requests that you send while you handle a request have the correlation id of that request. See [Correlation ids](../guides/production.md#correlation-ids).
