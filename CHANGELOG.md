# Changelog

Every release of `@evpanda/ocpikit`, newest first. The notes of a release on GitHub are its section on this page.

## 1.1.0

Every call of the client returns a result, and ocpikit has helpers for costs, tariffs and ids.

This release changes the client's API. A call returns a [`ClientResult`](https://ocpikit.com/docs/reference/types#clientresult) in place of the object, and does not throw when the partner refuses, sends an invalid response or does not respond. Update each call as [Send requests](https://ocpikit.com/docs/guides/send-requests) shows. From this release, only a major release breaks your code.

- **Client results:** every call returns `outcome` (`valid`, `invalid`, `unreadable`, `refused` or `unreachable`), `data`, `issues`, and the partner's status, message, timestamp and headers. A list call also returns `page`, with `next`, `total`, `limit` and the objects of other companies in `rejected`. A call throws only when it sends nothing, when your own signal stops it, or when your own code fails: a hook, a middleware or a validator.
- **Issues:** an issue of a field has the field's `value`, such as `"FREE"` for a status that OCPI does not list, except for a token, a driver's token id, an object or a list. A response that cannot be used says what is wrong in its rule: `too_large`, `not_json`, `no_envelope`, `no_data`, `not_a_list`, `too_many_issues`, `too_many_pages`, `bad_link`, `link_loop`, `empty_pages` or `owner`. A page whose objects have more than 10,000 issues is `too_many_issues`, and not read to its end.
- **Costs:** `calculateCost` calculates the cost of a charging session from its charging periods and its tariffs, in OCPI 2.2.1 and 2.3.0, and returns the CDR's nine totals and the issues. A negative `TIME`, `PARKING_TIME` or reservation time is refused with the rule `negative`, and a number with more than 1000 decimal places with `out_of_range`. `npm run costs:compare` checks it against the test data of TandemDrive's ocpi-tariffs: every difference is a documented choice, a credit CDR, or a tariff that is not valid 2.2.1.
- **Tariff checks:** `checkTariff` finds the problems in a tariff that its schema cannot see.
- **Charging period checks:** `checkChargingPeriods` checks a list of charging periods on its own: their order, a dimension type twice in one period, a negative duration, a minimum above its maximum, and more time than a period lasts. `end` is optional. `calculateCost` runs the same checks.
- **Ids:** `evseId` and `contractId` make an EVSE id and a contract id.
- **OCPI 2.3.0:** the Bookings ids in a URL are CiString(36), as OCPI defines them, and a server refuses one that is not printable ASCII.
- **Server:** a token whose `type` in the body differs from the URL's (`RFID` when the URL has none) is refused with OCPI 2001, and so are routing headers that are not a country code and a party id, also a hub's. A platform connected to a company that is no longer one of your identities gets HTTP 401 and a warning to unregister it, and can still delete its credentials. A middleware's own response with an HTTP status of 500 or more and no `ocpiStatus` is sent as 3000. A list handler's page can hold no more items than the limit, and its `total` must be a count. Two registrations that announce the same party at once, one that you start and one that you receive, leave it on one platform. `acceptInvite` with a `versionsUrl` that is not a URL throws `invalid_param`.
- **Client:** an endpoint with a query keeps it after the operation's path. A next-page link that differs only by its fragment is a `link_loop`. Data that a middleware keeps when it turns a refusal into a success is validated. `toParty`, `signal` and the `identity` option of `party`, `createInvite` and `acceptInvite` throw `invalid_param` when they are wrong, and a call whose signal has already aborted runs no hook or middleware. Each event listener gets its own copy of the event. The token a platform calls you with is hidden wherever the token you call it with is. Node.js 22.0 is supported.
- **Security:** with `httpsOnly`, a host name that resolves to a private or reserved address is refused with `unsafe_url`, and fetch connects through ocpikit's own connection pool, whose lookup refuses such an address again, so DNS rebinding reaches no private address. This adds `undici` as a dependency. Tokens are hidden in more places: the versions a partner offers in a "No common version" error, the issues of a credentials response and of a request body, and the cause of an `unreachable` result, which is now kept. A registry error is looked through whole for a token, however long or deep. `server.config` and `client.config` are frozen. Registry lookups for the parties of a registration run eight at a time. A page of a list is asked for again at most three times when `X-Total-Count` drops.
- **Every loop ends:** a list read past 100,000 pages is `unreadable` with the rule `too_many_pages`, and a `page.next` whose counts were changed is refused. `retry.attempts` is at most 10. A server refuses a request body that does not arrive within `timeoutMs` (HTTP 408) or that has more than 1000 empty chunks (HTTP 413). A hub's list of parties is read up to 100,000 pages, up from 10,000.
- **Messages:** the messages sent to partners start with a capital letter, and a path parameter error names the call (`getLocation: the path parameter location_id is missing or empty`). A hub's invalid parties give one warning for each page. `evseId` and `contractId` throw a `TypeError` for a `separator` that is not `true` or `false`.
- **Examples:** the example services stop within 25 seconds of SIGTERM, and a failure while stopping is logged. The CPO prices each CDR with `calculateCost` and checks its tariff with `checkTariff`, the seeds make ids with `evseId` and `contractId`, and every failed call says why.
- **Documentation:** how to upgrade calls from 1.0.0, in [Send requests](https://ocpikit.com/docs/guides/send-requests#upgrade-from-100). What ocpikit covers, by OCPI version and role, and notes and warnings where the documentation had plain text. The README lists the features, and [Closed enums](https://ocpikit.com/docs/reference/validation#closed-enums) says why ocpikit keeps the open enums of OCPI 2.3.0 closed.
- **Repository:** `package-lock.json` is committed, and CI and the release install its exact versions with `npm ci --ignore-scripts`. It does not change what you install.

## 1.0.0

The first release of ocpikit for TypeScript, the open-source framework for OCPI. Build your CPO or eMSP faster: ocpikit does the protocol work, and you write only your own logic.

- OCPI 2.2.1 and 2.3.0, with typed objects for every module
- A server for your handlers, and a client for your partners
- Registration, authentication and routing built in
- Every object validated against the specification
- Middleware, hooks, logs and events for your own code

```bash
npm install @evpanda/ocpikit
```

To get started, read the [documentation](https://ocpikit.com/docs/).
