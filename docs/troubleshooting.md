# Troubleshooting

This page lists common errors with their causes and solutions. The first column contains the text that ocpikit writes to the partner, your log or your code, so that you can search for it.

To see refused requests as they happen, listen to the [`request.refused`](reference/events.md#requestrefused) event, which contains the `reason`. Later failures emit `handler.failed`, `handshake.failed` or `party.refused`. See [Monitor events](guides/production.md#monitor-events).

## A partner receives an error

**HTTP 200 does not mean success.** In OCPI, the response to a readable request has HTTP status 200, and `status_code` contains the result. A refused object therefore appears as `200` in the request log. A few responses have another HTTP status, such as 404 for an unknown URL or object, 401 for an unknown token, and 400 for a body that is not JSON.

| `status_code` | Meaning |
|---|---|
| 1000 | Success |
| 2xxx | A problem with the request |
| 3xxx | A problem on your server |
| 4xxx | A problem at a hub. A call through a hub can receive one. As a hub, ocpikit sends 4001 itself, and your handlers the others with `OcpiError.forwarded` |

The specification's [Status Codes chapter](https://github.com/ocpi/ocpi/blob/release-2.2.1-bugfixes/status_codes.asciidoc) lists every code. [Responses to errors](reference/errors.md#responses-to-errors) lists the codes that ocpikit sends, with their HTTP status.

### The URL and the token

| The partner receives | Cause | Solution |
|---|---|---|
| HTTP 500, `the request body was already read by another middleware` | A JSON body parser, such as `express.json()`, ran before the OCPI handler | Mount [`toNodeHandler(server)`](reference/server.md#tonodehandler) before any body parser. See [Mount and start the server](guides/configure.md#mount-and-start-the-server) |
| HTTP 404, OCPI 2000, `No OCPI endpoint for` | The URL matches no endpoint: a wrong [`baseUrl`](reference/configuration.md#baseurl), another version than your [`ocpiVersion`](reference/configuration.md#ocpiversion), or a module side without a handler | Compare the URL with your version details, `GET {baseUrl}/{version}`, and add the handler |
| HTTP 404, OCPI 2000, `No OCPI endpoint for` | The identity of the platform does not have the role for that module side | Add the role to the identity, and renew the credentials |
| HTTP 404, OCPI 2000, `No OCPI endpoint for`, on Hub Client Info | The platform did not register as a hub, and you have no `hubclientinfo` receiver | If it is a hub, unregister it and register it again |
| HTTP 401, OCPI 2000, `Unknown or missing token` | No platform in the registry has this token | Check [`getPlatformByToken`](reference/platform-registry.md#getplatformbytoken) in your platform registry. It must find the platform by its `incomingToken` |
| HTTP 401, OCPI 2000, `Unknown or missing token` | The platform was unregistered: it is `SUSPENDED`, and its old token no longer works | Send a new invite. The partner then becomes a new platform |
| HTTP 401, `The token belongs to a platform registered for OCPI 2.2.1` | The partner registered before you changed `ocpiVersion`, and has not renewed its credentials since | Call [`server.updateCredentials(platformId)`](reference/server.md#updatecredentials), or ask the partner to renew its credentials |
| HTTP 401, `The token is only for registration` | The partner sent a request to a module with the token of an invite, or before its registration was complete | Complete the registration first: the partner sends its credentials with a `POST` and the token of the invite |
| HTTP 401, OCPI 2000, from a registered partner | The platform is connected to a company that is no longer in your [`identities`](reference/configuration.md#identities) | Add the company again, or end the connection with [`server.unregister(platformId)`](reference/server.md#unregister) |

A body parser that runs first also changes `18.000` to `18`.

A partner can send its token Base64-encoded, as OCPI requires, or unencoded. ocpikit tries both, so the encoding does not cause an unknown token.

> **Note:** For its own requests, ocpikit always sends Base64-encoded tokens. A partner that accepts only unencoded tokens returns HTTP 401 to every call, and must fix this on its side.

### The party

| The partner receives | Cause | Solution |
|---|---|---|
| OCPI 2001, `is not a party of the calling platform` | The `country_code` and `party_id` of the object are not those of one of the partner's parties, in a role that owns such objects | The partner may send only its own objects. Check the parties and roles in its credentials |
| OCPI 2001, `OCPI-to names` | The `OCPI-to` headers name another party than the identity of the platform | The partner sends your codes, or no headers |
| OCPI 2001, `OCPI-from names` | The `OCPI-from` headers name a party that is not in the partner's credentials | The partner sends its own party, or no headers |
| OCPI 2001, `OCPI-from names` | The partner is a hub, but did not register as one | Unregister it and register it again |
| OCPI 2001, on `OCPI-from`, from a hub | The hub's `OCPI-from` headers are not a valid country code and party id | The hub sends the codes of the party behind it |
| OCPI 2001, `is the company this platform is connected to` | A hub names your own identity as the owner or the sender | The hub names the party that the request is about |
| OCPI 4001, `Unknown receiver` | For a hub of yours: the `OCPI-to` headers name a party that the platform does not reach through it, or not in a role on that side of the module | If the platform may reach the party, return it from [`listConnectedClients`](reference/platform-registry.md#listconnectedclients) |
| OCPI 2001, `is already connected another way` | A hub sends a request for a party that is connected through another of your platforms | The party uses its own connection. Or [move it](concepts/platforms-and-parties.md#one-platform-for-each-party) behind the hub |

`is not a party of the calling platform` comes with HTTP 404 if the URL names the party, and with HTTP 200 if the body does. The role that owns such objects is a CPO for locations, sessions, CDRs and tariffs, and an eMSP for tokens.

If a platform says that it is a hub when it renews its credentials, ocpikit writes a warning: `a platform that registered as an ordinary one now says it is a hub`.

### The body and the query

| The partner receives | Cause | Solution |
|---|---|---|
| HTTP 400, OCPI 2001, `A request body is required` | The body is missing | The partner sends the object |
| HTTP 400, OCPI 2001, `The request body is not valid JSON` | The body is not JSON, or it is a stream made in code that hands over an empty chunk before its end: ocpikit stops reading there | The partner corrects its request, or your code sends the body as text |
| HTTP 400, OCPI 2001, `The request body could not be read` | The partner did not send the complete body | The partner sends the request again |
| HTTP 400, OCPI 2001, `is not a valid URL segment` | A part of the URL cannot be decoded | The partner encodes the id in its URL |
| OCPI 2001, with the issues of an object | The object is invalid, and the server's `blockInvalidRequests` is `true`, the default | The message lists the first ten issues. The `object.flagged` event has all of them |
| OCPI 2001, `in the body must match the URL` | The id or the owner of the object differs from the URL | The partner sends the object to its own URL |
| OCPI 2001, on a `PUT` or `PATCH` of a token | The `type` of the token differs from the `type` in the query, which is `RFID` if the URL has none | The partner adds `?type=` with the token's type to the URL |
| OCPI 2001, `The query parameter date_from is required` | A required query parameter is missing | The partner adds it |
| OCPI 2001, `The query parameter`, with `must be a date and time` or `must be a whole number` | A value has the wrong type: a date that is not a DateTime, or an `offset` or `limit` that is not a whole number | The partner corrects its request |
| OCPI 2001, `The query parameter offset must be 0 or more, and limit 1 or more` | An `offset` below 0, or a `limit` below 1 | The partner corrects its request |
| HTTP 413, OCPI 2001, `The request body is larger than` | The body is larger than [`maxBodyBytes`](reference/configuration.md#maxbodybytes) | Increase `maxBodyBytes`, or the partner sends smaller requests |
| HTTP 413, OCPI 2001, `The request body nests more than 20 levels deep` | The body has more than 20 levels of nested objects and arrays | The partner sends valid OCPI objects |
| HTTP 408, OCPI 2001, `The request body did not arrive within` | The body did not arrive within [`timeoutMs`](reference/configuration.md#timeoutms) | The partner sends the whole body at once, or increase `timeoutMs` |

To turn off a rule, see [Add your own rules](guides/objects.md#add-your-own-rules). [Validation rules](reference/validation.md) lists every rule.

No OCPI object comes near 20 levels, so this limit cannot be changed.

### Your handler

| The partner receives | Cause | Solution |
|---|---|---|
| A command result `NOT_SUPPORTED` | Your handler sets that command to [`notImplemented`](reference/request.md#notimplemented) | Implement the method, if you support the command |
| HTTP 404, OCPI 2001, `The EVSE does not have the capability CHARGING_PREFERENCES_CAPABLE` | Your handler sets `putChargingPreferences` to `notImplemented` | Implement the method, if you support charging preferences |
| HTTP 501, OCPI 2000, `is not implemented` | Your handler sets that method to `notImplemented` | Implement the method, if you support the operation |
| Your own OCPI code and message, such as 2001, without a `request.refused` event | Your handler or an [`afterHandle`](reference/configuration.md#afterhandle) hook threw an [`OcpiError`](reference/errors.md#ocpierror), or a middleware did after the handler | Search your code for the message. The partner receives the code and message of the error |
| The same, with a `request.refused` event | A [`beforeHandle`](reference/configuration.md#beforehandle) hook or a middleware threw an `OcpiError` | Search them for the message |
| OCPI 3000, `Internal error` | Your handler or a hook threw an error that is not an `OcpiError` | Throw an `OcpiError` for expected failures, such as `OcpiError.notFound()` |
| OCPI 3000, `Internal error` | Your handler returned nothing where OCPI requires an object | Return the object, or throw `OcpiError.notFound()` |
| OCPI 3000, `Internal error` | Your list handler returned more items than `req.query.limit`, or a `total` that is not a whole number of 0 or more | The log names the cause. Return at most `req.query.limit` items, from `req.query.offset`, and count every object that matches the filters |
| OCPI 3000, `Internal error` | An `afterHandle` hook removed the data from the response, or replaced its headers | The log names the cause. Put an object in `req.response.data`, and set headers with `req.response.headers.set()` |
| OCPI 3000, `Internal error` | Your handler or a hook returned an invalid object, and [`blockInvalidResponses`](reference/configuration.md#blockinvalidresponses) is `true`, the default | The log lists the issues. Correct the object |
| OCPI 3000, `Internal error` | One of your validators failed | The log names it, under `config.validators` |
| OCPI 3000, `Internal error` | Your handler or a hook returned an object of another identity than the requested one | The log names both. Return the objects of `req.toParty` |
| OCPI 3000, `Internal error` | A middleware called `next()` twice, or returned no response | The log names it, such as `middleware[0]` |
| OCPI 3000, `Internal error` | Your [`identities`](reference/configuration.md#identities) function threw, or returned invalid identities | The log names the cause, under `the parties for a request could not be read` |
| HTTP 500, OCPI 3000, `Internal error` | Your platform registry, or your [`authentication`](reference/configuration.md#authentication), failed during the token lookup | The log has the error, under `a request could not be authenticated` |

The partner never learns the cause of an error on your server. It is in your log, as `ocpikit: handler failed`, and in the [`handler.failed`](reference/events.md#handlerfailed) event.

### Credentials

| The partner receives | Cause | Solution |
|---|---|---|
| OCPI 2001, on credentials | The partner's credentials are invalid: no roles, a role without `business_details`, no `url` or no `token` | The partner sends complete OCPI credentials |
| HTTP 405, `Already registered; use PUT to update` | A `POST` from a partner that is already registered | The partner uses `PUT` to renew, and `POST` only to register |
| HTTP 405, `Not registered; use POST to register` | A `PUT` or `DELETE` from a partner that is not registered | The partner registers first, with a `POST` |
| OCPI 2000, `A later credentials request replaced this one` | The partner sent its credentials again before the response to its first request | No action needed. The later request is kept, and the partner uses its response |
| OCPI 2000, `is already connected another way`, on credentials or Hub Client Info | The partner names a party that another of your platforms has | If the party belongs here, unregister the other platform. Behind a hub, [move the party](concepts/platforms-and-parties.md#one-platform-for-each-party) |

Invalid credentials, and invalid Hub Client Info from a hub, are always refused, whatever `blockInvalidRequests` is set to.

A party is on one platform. See [One platform for each party](concepts/platforms-and-parties.md#one-platform-for-each-party). Your log and the `handshake.failed` or `party.refused` event name the platform that has it. The partner's invite still works.

## Your code receives an error

### At startup

[`createOcpiClient`](reference/configuration.md#createocpiclient) and [`createOcpiServer`](reference/configuration.md#createocpiserver) throw an [`OcpikitError`](reference/errors.md#ocpikiterror) with the code `invalid_config`. [Configuration errors](reference/configuration.md#configuration-errors) lists every message.

| Message | Cause | Solution |
|---|---|---|
| `config.registry is required`, or several names and `are required` | The server or the client has no platform registry. Each needs its own: the server does not take it from the client | Set [`registry`](reference/configuration.md#registry): a `PlatformRegistry` on your database, or [`memoryPlatformRegistry()`](reference/platform-registry.md#memoryplatformregistry) in tests |
| `config.registry must be a platform registry: it has no` | The registry has a missing method, or is a promise that you did not await | Pass an object with the six methods of [`PlatformRegistry`](reference/platform-registry.md) |
| `config.identities must be a list of parties` | `identities` is one party, or missing | Pass a list, also for one party, or a function that returns one |
| `config.identities: give at least one` | The `identities` list is empty | Add at least one party |
| `needs a name: its business_details.name is empty` | One of your parties has no company name | Set the name that partners see |
| `needs its role: give one party for each role` | One of your parties has no `role`, or has a list of `roles` | Set one role, such as `role: "CPO"`. For a company with two roles, list two parties with the same codes |
| `config.identities[0] is not valid` | One of your parties has a missing or invalid field | Use `country_code`, `party_id`, `role` and `business_details: { name }`. The message lists each problem |
| `is listed twice` | Two of your parties have the same codes and the same role | Remove one of them |
| `is a HUB and also` | A company of yours has the role `HUB` and another role | A hub has no other role. Give the other role to a company with other codes |
| `has no listConnectedClients, which a hub needs` | A company of yours has the role `HUB`, and the registry has no `listConnectedClients` | Add it. See [Act as a hub](guides/hub.md#configure-the-hub) |
| A warning, `no handler serves the EMSP role of NL-EXA` | One of your parties has a role without handlers, so its partners see no module for it | Add the handlers, or remove the party |
| `ocpikit serves the hubclientinfo sender side itself` | You set a handler for the sender side of Hub Client Info, which ocpikit serves for a hub of yours | Remove it. A hub lists its parties with `listConnectedClients`. To receive the parties of a hub, set a `hubclientinfo` receiver |
| `config: unknown setting` | A typo, or a setting of the other object: [`handlers`](reference/configuration.md#handlers) exists only on the server, and [`beforeCall`](reference/configuration.md#beforecall) only on the client. `client` is not a setting: pass `ocpiVersion`, `identities` and `registry` to the server | The message lists the existing settings |
| `authentication must be a function` | `authentication` is `false`, or another value that is not a function | Remove it to use the default. You can replace authentication, but not turn it off |
| `the OCPI 2.2.1 tariffs receiver handler needs putTariff` | A handler has no method that the specification requires | Add the named methods |
| `the OCPI 2.2.1 tariffs receiver handler needs putTariff` | A handler sets a required method to `notImplemented` | Implement the named methods |
| `handler says nothing of` | A handler has no optional method | Implement each named method, or set it to `notImplemented` |
| `has sendStopSession as notImplemented, but not sendStartSession` | One command of a pair is implemented and the other is not | Implement both, or set both to `notImplemented` |
| `config.beforeHandle[0] must be a function` | An entry of a list of hooks, or of `middleware`, is not a function, often an import that is `undefined` | The number is its position in the list, starting at 0 |
| `only: OCPI 2.2.1 has no module or operation that you serve named` | A name passed to `ocpi.only` has a typo, belongs to the other version, or is a module that ocpikit implements itself, such as `credentials`. `onlyCalls` has the same message for calls | Use the names in [OCPI 2.2.1 modules](reference/modules-2.2.1.md) |
| `config.validators.Foo: OCPI 2.2.1 has no object Foo` | A validator is for an object that the version does not have, usually a typo | The message names it |
| `ocpikit always validates this object itself` | A validator is for an object that identifies a platform, such as `Credentials` | Remove it |
| `give them for Location, whose fields a PATCH carries` | A validator is for the fields of a `PATCH`, such as `LocationPatch` | Set it for the object itself |
| `must be a function or false` | A validator is not a function or `false` | Set a function, or `false` to turn a rule off |
| `no rule nope to turn off` | `false` is set for a rule that does not exist, usually a typo | The message lists the existing rules |

The result of an `identities` function is checked in the same way, each time ocpikit calls it. Its messages start with `identities()`, and the code is `invalid_identities`.

The commands that belong together in pairs are start and stop, and reserve and cancel.

### Sending a request

Each row is the code of an `OcpikitError` that a call throws, or the [outcome](reference/client.md#the-result-of-a-call) that it returns, with the text of its `message` or of one of its `issues`. [Error codes](reference/errors.md#error-codes) lists every code.

| Error | Cause | Solution |
|---|---|---|
| `invalid_object` | Your object is invalid, so it was not sent | `err.issues` lists the issues |
| `unreadable`, `must be a party the platform speaks for` | The partner returned an object of another company | Inform the partner: a response may contain only [its own objects](reference/client.md#ownership-of-objects-in-a-response) |
| `invalid`, or a field is missing in `data` | The partner's response is invalid, and [reaches your code unchanged](reference/client.md#invalid-objects-in-a-response) | `issues` lists the issues. Inform the partner |
| `refused`, `httpStatus` 401 | The partner no longer knows your token: it ended the connection, or lost it | Call [`server.unregister(platformId)`](reference/server.md#unregister), then [register again](guides/registration.md#end-a-connection) with a new invite |
| `validator_failed`, or `handler failed` in the log naming `config.validators` | One of your [`validators`](reference/configuration.md#validators) threw an error | The message names it. Return an issue instead of throwing |
| `validator_failed`, or `handler failed` in the log naming `config.validators` | One of your `validators` returned something other than an `Issue`, a list of issues or `undefined` | The message names it |
| `validator_failed`, or `handler failed` in the log naming `config.validators` | One of your `validators` is `async`, and returns a promise | A rule that needs to wait for something belongs in a [hook](guides/middleware.md#hooks) |
| `refused` | The partner returned an OCPI error or an HTTP error | `ocpiStatus` and `httpStatus` contain the codes, and `message` the partner's status message |
| `unreachable`, `did not answer` | The partner could not be reached | Check the partner's URL in `message`. `cause` contains the network error |
| `unreachable`, `no answer within` | The partner did not respond within [`timeoutMs`](reference/configuration.md#timeoutms) | Increase `timeoutMs`, for all calls or for this call, or contact the partner |
| `missing_identity` | Your identities have several companies, or are a function, and you did not name the company | Pass `{ identity: { country_code, party_id } }` to [`party`](reference/client.md#party), [`createInvite`](reference/server.md#createinvite) or [`acceptInvite`](reference/server.md#acceptinvite) |
| `unknown_identity` | The identity is not in the configuration | Use an identity from the configuration |
| `unknown_party`, `is on no platform connected to` | No platform of your identity has this party, in the role that you gave or in a role that the operation goes to, or the party is `SUSPENDED` | Check the codes and role with [`registry.listParties(platformId)`](reference/platform-registry.md#listparties). Register with the partner, if you have not. If you moved the party from a direct connection to a hub, call [`server.syncParties(platformId)`](reference/server.md#syncparties) for the hub |
| `unknown_platform` | The registry has no platform with the id passed to [`syncParties`](reference/server.md#syncparties) | Check the id in your platform registry |
| `not_registered` | The registration is not complete, or one side ended the connection | The message contains the status. Complete the registration, or register again |
| `version_mismatch` | The partner registered before you changed `ocpiVersion` | Call `server.updateCredentials(platformId)` |
| `no_endpoint` | The partner had no endpoint for that module side when it registered | Check its `endpoints` in your platform registry. When the partner supports the module, one side [renews the credentials](guides/registration.md#renew-credentials), for example with `server.updateCredentials(platformId)` |
| `no_endpoint`, `handler to receive results` | You called [`responseUrl`](reference/server.md#responseurl) for a module without a sender handler | Add a handler for the sender side of the module |
| `missing_party`, `give the role you mean` | You gave no role, and the party was found in several roles: on different platforms, or for a `GET` that exists on both sides of a module | Give the role, such as `party({ country_code, party_id, role: "CPO" })`. The message names the roles that were found |
| `missing_party`, `is on both sides of` | You called a `GET` that exists on both sides of a module, for a party whose role does not determine the side | Call a CPO or an eMSP. For a hub, call the party behind it |
| `foreign_party`, `the identity this platform is connected to` | The `country_code` and `party_id` of the object are not those of your identity | Send it as the owner: `party(..., { identity })`. You may not send the objects of another company |
| `foreign_party`, `fromParty` | The `fromParty` option names a party that is not your identity and, for a hub, not one that the platform reaches through it | Send as your identity. A hub sends as a party only what that party sent |
| `foreign_party`, `is not one of the parties of platform` | The [`toParty`](reference/client.md#calloptions) option names a party that is not in the partner's credentials, and the partner is not a hub | Remove `toParty`, because `party(...)` already names the party |
| `missing_param`, `the path parameter location_id is missing or empty` | An id that the URL needs is missing or empty | Add it to the parameters |
| `invalid_param`, `a URL cannot carry it` | An id in the parameters is `.` or `..` | No URL can contain this id. Give the object another id |
| `invalid_param`, `the object's id is not the location_id given` | An id in the parameters differs from the id in the object | Use the object's own id |
| `invalid_param`, `a party's role is one of` | The `role` passed to `party(...)` does not exist in OCPI | Use a role from the message |
| `invalid_param`, `getCdr takes the URL` | `getCdr` received something other than a complete URL, such as the id of the CDR | Pass the URL that `postCdr` returned |
| `invalid_param`, `takes the response_url` | The first argument of `postCommandResult` or `postChargingProfileResult` is not a complete URL | Pass the `response_url` of the partner's request, then the result |
| `invalid_param`, `correlationId must be` | The `correlationId` option is not 1 to 255 printable ASCII characters | Use an id that a header can contain |
| `invalid_param`, `only a hub sends ClientInfo` | `putClientInfo` was called by a company that is not a hub | Only a hub tells others of a party. Remove the call |
| `invalid_param`, `is not a hub` | `syncParties` was called for a platform that is not a hub | Its parties come from its credentials. `updateCredentials` reads them again |
| `invalid_param`, `next is not a page of this list` | `next` comes from another call or party, or was changed | Pass `page.next` to the same call, for the same party |
| `invalid_param`, `next was changed` | The page number in the fragment of `next` was changed | Pass `page.next` as the call returned it |
| `invalid_param`, `its last argument is its options` | A call received one argument too many, such as ids that it reads from the object | A `put` call takes only the object. See [Calls by module and operation](reference/client.md#calls-by-module-and-operation) |
| `invalid_param`, `its parameters are one object` | The parameters of a call are a string or another value, such as `getLocation("LOC1")` | Pass one object: `getLocation({ location_id: "LOC1" })` |
| `invalid_param`, `and none was given` | A call that sends an object received none | Pass the object |
| `invalid_param`, naming `signal`, `toParty`, `fromParty` or `identity` | The `signal` option is not an `AbortSignal`, or `toParty`, `fromParty` or the `identity` option of `party`, `createInvite` or `acceptInvite` has no `country_code` or `party_id` | Pass an `AbortSignal`, and both codes of the party |
| `invalid_middleware` | A client middleware called `next()` twice, or returned no response | The message names it, such as `middleware[0]` |
| `unsafe_url`, `it is not https` | A URL of the partner uses HTTP, and [`httpsOnly`](reference/configuration.md#httpsonly) is on | The partner fixes its URL |
| `unsafe_url`, `its host is localhost` | A URL of the partner is on `localhost`, and `httpsOnly` is on | For local development, leave `httpsOnly` off |
| `unsafe_url`, `its address is private or reserved` | A URL of the partner has a private, loopback or link-local address, and `httpsOnly` is on | For local development, leave `httpsOnly` off |
| `unsafe_url`, `it carries a user name or a password` | A URL of the partner contains a user name or a password | The partner fixes its URL |
| `unsafe_url`, `it is not a URL` | The partner sent something that is not a URL | The partner fixes its URL |
| `unreadable`, rule `too_large`, `is larger than` | The partner's response is larger than `maxBodyBytes`. If its HTTP status is not 2xx, the outcome is `refused` | Increase `maxBodyBytes`, or read the list in smaller pages: `{ limit: 10 }` |
| `unreadable`, rule `not_json` | The partner's response is not JSON, such as an HTML page | Check the partner's endpoint |
| `unreadable`, rule `no_envelope` | The partner's response is JSON, but not in OCPI's format | Check the partner's endpoint |
| `unreadable`, rule `no_data` | The partner returned a success without the requested object | Check the partner's endpoint |
| `unreadable`, rule `not_a_list` | The partner's response to a list call contains no list | Check the partner's endpoint |
| `unreadable`, rule `too_many_issues`, `more than 10000 issues` | The objects of one page have more than 10,000 issues together, so ocpikit stopped reading it | Inform the partner. A smaller `limit` can get the valid objects through |
| `unreadable`, rule `bad_link`, `is not a URL` | The partner's `Link` header names a next page that is not a URL | Inform the partner. The pages read before it are complete |
| `unreadable`, rule `too_many_pages`, `more than 10000 pages` | The partner's list has more than 10,000 pages, or its `Link` header never ends | Inform the partner. Read the list in parts, with `date_from` and `date_to` |
| `unreadable`, rule `link_loop`, `was already read` | The partner's `Link` header leads back to a page that you read | Inform the partner |
| `page` is `undefined`, or `result.page.next` does not compile | The outcome is not `valid` or `invalid`, so the call has no page | Check `outcome` first. See [Read a list](guides/send-requests.md#read-a-list) |

- **A rule that you do not want:** replace it or turn it off, as [Add your own rules](guides/objects.md#add-your-own-rules) shows.
- **An unknown status code:** see the specification's [Status Codes chapter](https://github.com/ocpi/ocpi/blob/release-2.2.1-bugfixes/status_codes.asciidoc), or [OCPI status codes](reference/errors.md#ocpi-status-codes).
- **A partner that did not respond:** a `GET` request is tried `retry.attempts` times, and any other request once. The outcome is then `unreachable`, and `httpStatus` is `undefined`. The partner may still have processed the request. Sending the same object again is safe for a `PUT`. See [Decide whether to retry](guides/send-requests.md#decide-whether-to-retry).
- **A `GET` on both sides:** `getLocation` is one. The role of the party determines the side: the CPO's own location, or the eMSP's copy. Without a role, ocpikit uses the role that it finds the party in.

## Registration fails

| Message | Cause | Solution |
|---|---|---|
| OCPI 3001 | The side that received the credentials could not read the other side's versions or version details | Check that the versions URL in the credentials is reachable, and that the token is correct |
| OCPI 3003 | The partner's version details have no Credentials endpoint, so the credentials cannot be sent | The partner adds it to its version details |
| `PlatformError`, `an endpoint without an identifier, a role or a full URL` | The partner's version details have an invalid endpoint | The partner corrects its version details |
| OCPI 3002, `No common version` | The partner does not support your `ocpiVersion` | Compare it with the partner's versions list. For a partner on the other version, create a second client and server. See [Support both OCPI versions](guides/configure.md#support-both-ocpi-versions) |
| `party_taken` | One of the partner's parties is already connected through another of your platforms | The message names both. Unregister the other platform first, or keep using it |
| A warning, `parties of a platform were left out` | Parties behind a hub, or new parties in a renewal, that another of your platforms has. The others are registered | The warning lists them, with the platform of each. [Move](concepts/platforms-and-parties.md#one-platform-for-each-party) the ones that belong here |
| A warning, `a platform lists a party of ours as its own` | The partner's credentials contain one of your parties | Contact the partner: it may have copied your credentials |
| A warning, `a hub's parties could not be read` | The hub is registered, but its Hub Client Info did not respond | Call `server.syncParties(platformId)` when it responds |
| A warning, `a hub's list was not complete` | The hub's Hub Client Info did not return its complete list | The warning lists the missing parties. Contact the hub, then call `server.syncParties(platformId)` |
| A warning, `of a hub's parties was left out: it has issues` or `were left out: they have issues` | Entries of the hub's Hub Client Info are invalid | One warning for each page lists the first issues. Contact the hub |
| A warning, `a platform that registered as an ordinary one now says it is a hub` | The partner's renewed credentials say that it is a hub, which is possible only during registration | Unregister it and register it again. Until then, its requests for other parties are refused |
| `missing_identity` | Your identities have several companies, and you did not name the company of the platform | Pass `identity` to `createInvite` or `acceptInvite` |

- **OCPI 3001, 3002 and 3003 on your own server:** the partner does not learn the reason. It is in your log, as `a platform's credentials could not be used`, and in the `handshake.failed` event.
- **After `party_taken`:** nothing was saved, and ocpikit asked the partner to delete the connection, so that it can invite you again. If this request did not reach the partner, a warning says `a platform that could not be registered still has your party registered`.
- **One of your parties in a partner's credentials** is skipped, so the partner cannot act as you.
- **A hub's list is incomplete** if it was empty, ended early, had fewer parties than its `X-Total-Count`, or had an entry without a party. The missing parties keep their status.

## A list is incomplete

| You see | Cause | Solution |
|---|---|---|
| Only the first page | A list call returns one page | Call it again with `next: page.next`, until it is `undefined`. See [Read a list](guides/send-requests.md#read-a-list) |
| Fewer objects than `page.total` | Objects of another company were removed | `page.rejected` of each page contains them, with the reason |
| No objects before a date | The `date_from` that you set | Save a new starting point only after every page was read. See [Read a list](guides/send-requests.md#read-a-list) |
| No objects of some parties of a hub | The hub returns only what it has, or refuses a list for all parties | Call each party behind the hub by its own codes |
