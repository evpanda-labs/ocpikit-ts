# Changelog

Every release of `@evpanda/ocpikit`, newest first. The notes of a release on GitHub are its section on this page.

## 1.1.0

The open-source TypeScript framework for OCPI. You write handlers that take and return typed OCPI objects, and ocpikit does the protocol work around them.

### Core features

- **OCPI 2.2.1 and 2.3.0:** every module of 2.2.1, and Bookings and Payments in 2.3.0, with a TypeScript type for every object and both sides of each module.
- **Server:** one handler for each module that you support. ocpikit routes each URL, checks the token, validates the body, pages lists and answers in OCPI's envelope, on Node.js, Express, Hono, Bun and Deno.
- **Client:** one typed method for each OCPI operation. Each call returns an outcome (`valid`, `invalid`, `unreadable`, `refused` or `unreachable`) with the data and its issues. Lists come one page at a time, and every call has a timeout.
- **Registration:** the credentials handshake in both directions, from an invite that you create or accept, and the renewal and end of a connection. Behind a hub, the parties that it lists are kept up to date.
- **Validation:** every object sent or received is checked against the OCPI schemas and the rules that OCPI states across fields. Each issue has a path, a rule, a message and, where it can be shown, the field's value. You can add rules of your own.
- **CDR cost calculator:** `calculateCost` prices a session from its charging periods and tariffs into the CDR's totals, and `checkTariff` and `checkChargingPeriods` find the errors in either.
- **Ids:** `evseId` and `contractId` make EVSE ids and contract ids in the E-mobility ID format.
- **Commands:** send a command with one call, and receive its result in a handler.
- **Middleware, hooks, logs and events:** your own code around every request, one log line for each request, and an event for each refused request, invalid object and change of a registration.
- **Secure defaults:** requests go only to HTTPS URLs on public addresses, checked again after the DNS lookup. Bodies have limits, every wait has a timeout, and every loop has an end.
- **Your database:** your connections live in a platform registry of six methods that you write, and your OCPI data stays in your own tables.

Requires Node.js 22 or later. The runtime dependencies are `ajv`, `ajv-formats` and `undici`. Published to npm from GitHub Actions, with provenance.

```bash
npm install @evpanda/ocpikit
```

Read the [documentation](https://ocpikit.com/docs/), or run a CPO and an eMSP on your machine with the [Quickstart](https://ocpikit.com/docs/quickstart).
