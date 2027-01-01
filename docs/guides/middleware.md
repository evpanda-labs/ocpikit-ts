# Add middleware and hooks

Middleware and hooks run your own code around the requests that you receive and the requests that you send. You write a task once, such as a limit on the number of requests, and do not repeat it in every [handler](handlers.md). Each is a function in a list of the server or the client. ocpikit calls them in order, after its own checks: a server middleware runs once the partner is authenticated, and a hook once the object is validated.

## When to use which

| | Middleware | Hooks |
|---|---|---|
| Use it for | Tasks that are the same for every operation | Tasks for the object of a specific operation |
| Examples | Limit requests, measure response times, add a header | Check a token in your database, create an invoice for a CDR |
| Runs for | Every request from a known partner that passes the sender and recipient checks, and every call, also if it fails later | A request or call whose object is valid, or any object if `blockInvalidRequests` is `false`. `afterCall` runs only for the outcomes `valid` and `invalid` |

The server and the client have separate middleware and hooks. [Request lifecycle](../concepts/request-lifecycle.md#requests-you-receive) shows the order of all steps in a diagram.

## What ocpikit does

These steps are built in, so you do not need middleware for them:

| Step | Can you change it? |
|---|---|
| Logging | Yes. [Use your own logger](#use-your-own-logger), or turn it off |
| Authentication | Yes. [Use custom authentication](#use-custom-authentication). It cannot be turned off |
| Routing headers, request ids and correlation ids | They are set automatically |
| Validation of objects | Yes. [Add your own rules](objects.md#add-your-own-rules) |

## What you do

| Your task | Details |
|---|---|
| Put the functions in the right order | Each list runs from the first function to the last |
| Keep them fast | The partner waits for the response. Do long tasks in a background job |
| Expect the same object twice | A partner can send an object again. Follow-up work, such as an invoice, must not run twice |

## Middleware

### Server middleware

A middleware is a function that receives the [request](../reference/request.md#serverrequest) and [`next`](../reference/request.md#next). `next()` runs everything that follows, including your handler:

```ts
const rateLimit: ServerMiddleware = async (req, next) => {
  if (await db.limits.exceeded(req.platform.id)) {
    throw new OcpiError(2000, "Too many requests", 429);
  }
  return next();
};

const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  baseUrl,
  identities,
  registry,
  handlers,
  middleware: [rateLimit],
});
```

- **To continue,** call `next()` once, and return its response.
- **To refuse the request,** throw an [`OcpiError`](../reference/errors.md#ocpierror).

[`ServerMiddleware`](../reference/request.md#servermiddleware) describes the type.

### Read the response

The code after `next()` runs when the response is ready:

```ts
const timing: ServerMiddleware = async (req, next) => {
  const started = performance.now();
  const res = await next();
  metrics.histogram("ocpi", performance.now() - started, {
    operation: req.operation,
    ocpiStatus: res.ocpiStatus,
  });
  return res;
};
```

On the server, `next()` does not throw. If the request fails, the response contains the error in `ocpiStatus` and `httpStatus`.

### Client middleware

Client middleware runs around every request that you send. This one adds a header:

```ts
const gatewayKey: ClientMiddleware = async (call, next) => {
  call.headers.set("X-Gateway-Key", process.env.GATEWAY_KEY ?? "");
  return next();
};

const client = createOcpiClient({
  ocpiVersion: "2.2.1",
  identities,
  registry,
  middleware: [gatewayKey],
});
```

On the client, `next()` returns every response of the partner, also an error. It throws a `PlatformError` if no response came, or if the response is larger than [`maxBodyBytes`](../reference/configuration.md#maxbodybytes). The call then turns the response into its [result](../reference/client.md#the-result-of-a-call). If your middleware lets the error through, the outcome is `unreachable` if no response came. A response that is too large is `unreadable`, with the rule `too_large`, or `refused` if its HTTP status is not 2xx. A middleware that returns its own response, without calling `next()`, gets the outcome that the partner's response would.

[`ClientMiddleware`](../reference/request.md#clientmiddleware) describes the type.

## Hooks

There are four lists of hooks:

| Hook | Set on | Runs | If it throws |
|---|---|---|---|
| [`beforeHandle`](../reference/configuration.md#beforehandle) | Server | After validation, before your handler | The request is refused |
| [`afterHandle`](../reference/configuration.md#afterhandle) | Server | After your handler has succeeded | The partner receives an error |
| [`beforeCall`](../reference/configuration.md#beforecall) | Client | After validation, before the request is sent | Nothing is sent, and the call throws |
| [`afterCall`](../reference/configuration.md#aftercall) | Client | After a call whose outcome is `valid` or `invalid` | The call throws, although the partner has processed it |

A hook runs for every operation. To limit it to some of them, use [`ocpi.only`](../reference/types.md#only-and-onlycalls) on the server and `ocpi.onlyCalls` on the client. They take the name of an operation, such as `"postCdr"`, the name of a module, such as `"cdrs"`, or a list of names.

### Server hooks

This example refuses a CDR for an unknown token, and creates an invoice after a CDR has been stored. `req.body` contains the object:

```ts
const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  baseUrl,
  identities,
  registry,
  handlers,
  beforeHandle: [
    ocpi.only("postCdr", async (req) => {
      const known = await db.tokens.has(req.body.cdr_token.uid);
      if (!known) throw new OcpiError(2004, "cdr_token: no such token");
    }),
  ],
  afterHandle: [
    ocpi.only("postCdr", async (req) => {
      await queue.add("invoice", req.body);
    }),
  ],
});
```

### Client hooks

This example counts the CDRs that were sent successfully:

```ts
const client = createOcpiClient({
  ocpiVersion: "2.2.1",
  identities,
  registry,
  afterCall: [
    ocpi.onlyCalls("postCdr", (call) => {
      metrics.count("cdr.sent", { platform: call.platform.id });
    }),
  ],
});
```

## Pass a value to your handler

Use [`req.values`](../reference/request.md#exchange) to pass a value from a middleware to your hooks and handlers:

```ts
const addCustomer: ServerMiddleware = async (req, next) => {
  req.values.set("customer", await db.customers.findOne({ platformId: req.platform.id }));
  return next();
};
```

In a hook or a handler, read it with `req.values.get("customer")`.

## Change the built-in steps

### Use your own logger

By default, ocpikit writes one line to the console for each request that you receive or send:

```text
ocpikit: received PUT /ocpi/2.2.1/tokens/IN/VLT/04A1B2C3D4E5F6, answered 200
ocpikit: sent POST https://emsp.example.com/ocpi/2.2.1/cdrs, got 200
```

- `received` is a request from a partner. `answered` is the HTTP status of your response.
- `sent` is a request to a partner. `got` is the HTTP status of the partner's response, or the line ends with `no answer`.

Set [`logging`](../reference/configuration.md#logging) to a function to use your own logger, or to `false` to turn logging off. Define it in the [settings that the server and the client have in common](configure.md#define-the-common-settings-once):

```ts
const config: OcpiConfig<"2.2.1"> = {
  ocpiVersion: "2.2.1",
  identities,
  registry,
  logging: (line) => log.info("ocpi", line),
};
```

The function receives a [`LogLine`](../reference/request.md#logline) with the direction, method, URL, HTTP status, duration, platform and ids. It never contains a token or an object.

### Use custom authentication

By default, ocpikit looks up the token of a request in your platform registry. Set [`authentication`](../reference/configuration.md#authentication) to identify partners in another way, for example if an API gateway has already verified the token.

The function returns the id of the platform, or `undefined` to refuse the request:

```ts
const server = createOcpiServer({
  ocpiVersion: "2.2.1",
  baseUrl,
  identities,
  registry,
  handlers,
  async authentication({ token, headers }) {
    // Set by your gateway, which must remove it from external requests.
    const known = headers.get("X-Platform-Id");
    if (known) return known;

    // The tokens of invites, which the gateway does not know.
    if (token === undefined) return undefined;
    return (await registry.getPlatformByToken(token))?.id;
  },
});
```

> **Warning:** In this example, `X-Platform-Id` is set by your gateway, which must remove it from external requests.

> **Note:** The function must also accept the tokens of invites, as in the last line. Otherwise, partners cannot register.

## Reference

- [Middleware](../reference/request.md#middleware): the types of the request, the call and the response
- [Hooks](../reference/request.md#hooks): what a hook receives, and when it does not run
- [Configuration options](../reference/configuration.md): every setting of the server and the client
