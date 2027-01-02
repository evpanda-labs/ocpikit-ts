# The ocpikit framework: the design

ocpikit is built first in TypeScript (this repository). Later languages (`ocpikit-go`, `ocpikit-py`) look native, with their own naming, error style and async model, but keep the same parts and the same behaviour.

This document is the design that every language shares. Read it before changing the framework, and before building another language. "Must" means every language does it; "may" means a language chooses. How to use the TypeScript package is in [the documentation](../docs/README.md), with its guides and its reference; how OCPI is described in OpenAPI is in [openapi.md](openapi.md). The terms used here are explained in [Platforms, parties and identities](../docs/concepts/platforms-and-parties.md).

## 1. The patterns

| # | Pattern | In one line |
|---|---|---|
| 1 | **Describe once, in a standard format** | Each language describes OCPI once, in standard OpenAPI (`openapi/`), in a copy of its own that it may change to suit its tools. The audit checks a copy against the specification's own tables. A standard generator writes the types from it, through its own options and hooks: no generator of our own. |
| 2 | **Generated code always matches the document** | Using a package never runs the generator. A package that is built before it is published (TypeScript, Python) writes the generated code when the repository is installed and again before every publish, and does not commit it. A package fetched as source (Go) commits it, and CI fails when it differs. |
| 3 | **The document drives the runtime** | The same OpenAPI document is read at runtime: a standard JSON Schema validator validates each field against its schemas, and its tags and paths are the routes. It holds OCPI's models and nothing else: logic is code. |
| 4 | **A thin hand-written core** | Only what no standard tool does is written by hand: the custom types, exact JSON, the handler interfaces, the client and the server. |
| 5 | **One validation pattern, written in each language** | Fields by the document, then logic in code, then the user's own rules, which extend and override both. Every language reports the same issue shape for the same input, proven by its own cases. What turns out identical across languages is shared later. |
| 6 | **A client and a server** | The client calls parties. The server answers platforms and connects them. Neither takes the other: each is given all it needs, and they meet in the platform registry. Calls are made in more places than requests are answered, so a job needs the client alone, and a platform that only answers needs the server alone. |
| 7 | **A web-standard core, adapters at the edge** | The server is a handler from a request to a response. Small adapters fit it into each language's web frameworks. |
| 8 | **Replaceable parts** | The platform registry, middleware, hooks and validators are given in code. The registry has no default, since tokens kept in memory would be lost on every restart; the others are empty. |
| 9 | **OCPI's names, verbatim** | Anything OCPI names (fields, parameters, query filters, the envelope) keeps OCPI's name. Only the framework's own API follows the language's style, including the fields it adds: `ocpiStatus` for OCPI's status code on errors and answers, `platformId` for a platform's id. |
| 10 | **Strict both ways, exact always** | An object with an issue is refused when it comes in and not sent when it goes out. A setting for each way lets them through instead, with what was found. Numbers and timestamps keep their exact text. |

## 2. The layers

Each layer uses only the layers below it.

```text
 +-------------------------------------------------------------------------+
 | 6  YOUR CODE     configuration: identities, handlers, platform registry, |
 |                  middleware, hooks, settings; calls: party()            |
 +-------------------------------------------------------------------------+
 | 5  EDGES         framework adapters (Node, ASGI, net/http ...)          |
 +-------------------------------------------------------------------------+
 | 4  CLIENT AND    config, platforms, routes, middleware, serving, calls, |
 |    SERVER        handshake, wire (envelope, tokens, headers), errors    |
 +-------------------------------------------------------------------------+
 | 3  CORE          custom types, exact JSON, validator, routing tables    |
 +-------------------------------------------------------------------------+
 | 2  GENERATED     per version: the types, and the document as data       |
 +-------------------------------------------------------------------------+
 | 1  DEFINITIONS   openapi/: OCPI in OpenAPI (design/openapi.md)     |
 +-------------------------------------------------------------------------+
```

The repository has the same shape in every language (names follow the language): `openapi/`, `scripts/` (generation and the spec audit), the generated code per version, `src/core/`, `src/client/`, `src/server/`, `src/shared/` (what the client and the server both use), the adapters, the entry points (one per version, holding its handler interfaces), `test/` with the validator's cases, and `examples/` with a CPO and an eMSP, each a whole app on a database of its own, that run against each other.

## 3. Generated and hand-written

| Generated by the standard generator | Hand-written, once per language |
|---|---|
| Every object: a type with OCPI's field names | The custom types (Decimal, DateTime, CiString, UrlString), plugged into the types by the generator's own options or hooks |
| Every enum and ISO code list: a type of its values | Exact JSON, and the validator around the standard JSON Schema validator |
| | Reading JSON as an object, following the document |
| | The routing tables, read from the document's tags and paths |
| | The handler interface of each module side, one line per operation, and a `Modules` map per version listing every side once. Registration and the calls are derived from the map. A test checks the file against the document |
| | The client, the server, the adapters, the tests and the examples |

**Rules:**

- **No generator of our own.** What the generator writes is decided by the documents, its options and its hooks; anything else is source code.
- **The custom types plug in through the generator's options or hooks** (in TypeScript, openapi-typescript's `transform`), never by editing generated files.
- **Built-in modules get no handlers and no calls.** Versions and Credentials are implemented by the server.
- **Required operations are mandatory methods.** An operation without `x-ocpi-need` is required: the server refuses a handler without its method. For an optional or conditional operation the user decides, in so many words: the method, or a value that says it is not implemented (`notImplemented`). Leaving it out is refused too, by the compiler where there is one and by the server when it starts, so a method is never missing by accident. Two pairs of commands go together, both implemented or both not: start and stop, reserve and cancel. That is the framework's rule, not OCPI's, so it is in the code and not in the documents. A platform that calls one is answered as OCPI says where it says it: `NOT_SUPPORTED` for a command, and 404 with 2001 for charging preferences. The rest (`authorizeToken`) is 501 and 2000.
- **Names:** a module is named by OCPI's ModuleID everywhere (`locations`, `cdrs`, `chargingprofiles`). OCPI names no operations, so `x-ocpi-operation` gives each one name, used for its handler method, its call and the request; a language spells it in its own style (`PutLocation` in Go, `put_location` in Python). The names follow one grammar, so a method can be guessed from the specification: the HTTP method and the object (`putLocation`, `getCdr`), `list` and the objects for a paginated GET (`listLocations`), `send` and the command for the Commands receiver (`sendStartSession`), and the action and the object for a POST that acts (`activateTerminal`, `authorizeToken`). A result posted to a `response_url` is `post` and the result (`postCommandResult`, `postChargingProfileResult`). Each `operationId` is the side and the name (`receiverSendStartSession`); a test checks both. In the framework's own API, a field holding a platform's id is `platformId` (the request's `platform` is the whole platform), a number that counts something ends in `Count` so a plural name is always a list, OCPI's status code is `ocpiStatus` and the HTTP one `httpStatus`, on errors, events, answers and log lines (never `statusCode`, which means the HTTP status in Node), and a method acting on a platform takes its id first.
- **The generated code always matches `openapi/`.** Where a package is built before it is published (npm, PyPI), the generated code is not committed: it is written on install and again before every publish (in TypeScript, `src/gen/`, by the `prepare` and `prepack` scripts). Go modules are fetched as source, so Go commits its generated code and CI fails when it differs from what the generator writes.

## 4. The parts

### 4.1 Core types

| OCPI type | Must behave like this |
|---|---|
| `Decimal` | Keeps the number's exact text: `18.000` is read and written as `18.000`. Never passes through a floating-point type. Offers its text and a lossy conversion for display |
| `DateTime` | Keeps the text as received. Writing a moment gives UTC with `Z`. Reading a value with no `Z` treats it as UTC |
| `CiString` | A string. Compared without regard to case |
| `UrlString` | A string. Named so it does not clash with the language's own URL type, where there is one |

### 4.2 Exact JSON

- **Parsing:** a number with a fraction or an exponent, or an integer too large to be exact, keeps its text; any other number is a plain integer.
- **Reading an object** follows the document: each kept number in an OCPI number field becomes a Decimal. Fields the object does not define are kept, with plain numbers.
- **Writing:** Decimal writes its text as a JSON number.

### 4.3 The validator

```text
 1  FIELDS   the document's schemas, run by a standard library (ajv here)     one field at a time
 2  LOGIC    the framework's own rules, in code                               more than one field
 3  YOURS    the user's validators: new rules, and overrides of 1 and 2       by object and rule name
```

- **Input:** an object name and a value (parsed, or built in code). **Output:** issues sorted by path, then rule, each an `Issue`, `{ path, rule, message }`. An issue has no severity: an object with one is not valid, and what is allowed is not an issue. Paths look like `evses[0].connectors[1].id`. A message says what is wrong in words that follow the path, and never holds the value, which may be a token.
- **Fields:** the language's best validation library, here a standard JSON Schema validator, validates the value against the object's schema in the version's document, reporting every error, and each error becomes an issue. The validator is taught what OpenAPI has no keyword for:
  - **formats,** all three from `ajv-formats`: `date-time` (RFC 3339 in UTC, the `Z` optional, a real moment and no leap second), `date` (a real calendar date), `uri` (a full URI of any scheme, as OCPI's URL type follows the URI specification);
  - **`x-ocpi-minimum` and `x-ocpi-maximum`:** a range on a decimal carried as a string, compared exactly;
  - **a rule of the specification, added for validation only:** a plain string is printable text.
- **The fields' rules, from the validator's errors:**

| Error | Rule |
|---|---|
| A required field is missing | `required` (the path names the field) |
| A value outside an enum | `enum` |
| A value outside an ISO or IANA list (`x-ocpi-codes`) | `unknown_code`, unless the list is case-insensitive and only the case differs |
| The printable-text or printable-ASCII pattern | `charset` |
| Any other pattern | `format` when the schema has a format (DateTime), else `pattern` |
| `maxLength`, `minLength`, `minItems`, a range, `multipleOf`, a format | `max_length`, `min_length`, `min_items`, `minimum` or `maximum`, `multiple_of`, `format` |
| Anything else | `type`. A `null` in a field that is not required is read as the field left out; in a PATCH it makes the field empty, which only a field the whole object does not require can be |

- **A field the object does not define is not an issue.** OCPI 2.3.0 says a payload shall not be rejected for one, and 2.2.1 says nothing.
- **Every enum is closed,** also the ones OCPI 2.3.0 calls open (`x-ocpi-open` in the document, which the validator does not read): accepting any text would let every misspelt value through. A user who needs another value replaces the rule.
- **Logic** is a function of an object that returns issues, kept by object and rule name. It returns and does not throw where that is the language's way (Zod and Standard Schema in TypeScript), so every problem is found. A language whose validators raise (Django in Python) may raise the same issue. The framework's own holds only what the specification says in its text or what cannot be true: an end before its start, two EVSEs with one uid, a CDR with a dimension that is only for sessions. [The reference](../docs/reference/validation.md) lists every rule. Whether a possible object is a sensible one is not the framework's to judge. None of it is in the document: OpenAPI has no keywords for it.
- **The user's validators have the same shape** as the framework's logic, by object and rule name: a function adds a rule or takes the place of one, `false` turns one off. A misspelt object or rule stops the server.
- **A rule of logic runs wherever its object is,** and only when nothing in that object, the ones inside it included, has an issue, so it can read the fields its type promises. It does not run on a PATCH, whose fields are not a whole object.
- **Each object inside another is validated by itself,** and so is each item of a list, here through a keyword of ours that ajv runs in their place (`x-ocpi-part`, which the validator sets and the documents do not hold). So one pass finds the fields' issues and the objects the rules run on. The rules run after it, not inside it: there, a rule would meet objects whose fields are missing or wrong, and numbers that are no longer exact.
- **At most 100 issues are reported.** Validation stops there, because the value is refused by the first of them anyway. A very large, broken body must not take a server's time or memory.
- **What says who a platform is** (Credentials, Versions, Hub Client Info) is validated without the user's validators.
- **Each language proves its validator with the cases** in `test/cases/`: each input gives exactly the listed issues. Messages are not in the cases: their words are each language's own.

### 4.4 The client and the server

```text
 +------------------------------- Client -------------------------------+
 | call     party({ codes, role? }).<module>.<op>(params, body, options)|
 | given at creation: OCPI version, identities, the platform registry,  |
 |   middleware around calls, beforeCall, afterCall, validators,        |
 |   settings                                                           |
 +----------------------------------------------------------------------+
          they meet in the platform registry, and take the same OCPI version,
          identities and registry
 +------------------------------- Server -------------------------------+
 | serve    fetch(request) -> response                                  |
 | connect  createInvite({ name, identity }) -> id, versions URL, token |
 |          acceptInvite(invite, { name, identity }) -> platform        |
 |          updateCredentials(id) | unregister(id) | syncParties(id)    |
 | help     responseUrl(module, ref)                                    |
 | given at creation: OCPI version, identities, the platform registry,  |
 |   base URL, handlers by module and side, authentication, middleware  |
 |   around requests, beforeHandle, afterHandle, validators, settings   |
 +----------------------------------------------------------------------+
   both: on(type, listener), on("*", listener), each with its own listeners
```

Handlers are plain data, shared by every platform: `{ locations: { sender: handler, receiver: handler } }`. The server refuses to start when a handler is for a module or side the version doesn't have, lacks a method the specification requires of its side, or says nothing of one it makes optional. It warns once for each module a served side depends on that the server does not serve (a Locations receiver without Tariffs), and for each role of an identity that no handler serves.

**A client and a server speak one OCPI version, with every platform.** It is a key of each one's configuration, and nothing else names a version: not the handlers, not a call. In a typed language it types what the object takes and gives. The version is the only one the server offers; a platform on another version needs a second client and server, with a base URL and a registry of their own.

**The configuration is two values given in code.** There is no settings file: identities, handlers and the registry are code already, and a file beside them would split one thing over two places. Each object is given everything it needs, so its configuration can be read by itself. The settings that both take (the version, identities, the registry, validators, logging and the limits of a call) are spelled alike and mean the same on either: the user defines a value once and passes it to both. A setting says nothing to the other object. The server has the limits of a call because it makes calls too, for a handshake and to read a hub's list of parties; these run no middleware and no hook. Keys mean the same in every language and are spelled as the language spells its own names (`timeoutMs` in TypeScript, `timeout_ms` in Python); a setting that is an amount says its unit and is a whole number. [The reference](../docs/reference/configuration.md) lists them. An unknown key stops the client or the server, with a message naming it. The configuration holds what is true of every platform; what is true of one is kept on the platform.

### 4.5 Identities, platforms and parties

A platform is always the one at the other end; ours is the server, though OCPI calls both ends platforms. It is connected to one identity of ours, is kept as one credentials exchange, and the parties at its end are kept beside it.

```text
 CLIENT
   ├── IDENTITIES  our parties: codes, one role each, business details;
   │               a list, or a function that answers one
   └── PLATFORMS   one per credentials exchange, in the platform registry
         the identity it is connected to, its status, the token for each way,
         its versions URL, version and endpoints, and whether it is a hub
         └── PARTIES   the ones at its end, each with a status
```

- **Identities come from the configuration** and are never stored: a list of our parties, one for each role, or a function asked for every request, call and handshake. Parties with the same codes are one company, so a company that is both a CPO and an eMSP is two entries, and one identity, with one connection to each platform. Every party, ours or another's, is one type with the same fields; only the registry's rows carry a status and a time. A CMS has one identity for each CPO it hosts, and one connection for each CPO and partner: the token of a request then says which CPO is asked, and nothing depends on headers that platforms leave out. A list is checked when the client is made (`invalid_config`), a function's answer each time it is asked (`invalid_identities`). HUB is not a role this framework takes.
- **The identity may be left out when the configuration lists exactly one company.** With several, or with a function, `createInvite`, `acceptInvite` and `party` are told which, or throw `missing_identity`: a guess would connect or send as the wrong company.
- **A call names a party, by its codes, and by its role where the codes alone are ambiguous,** because that is what the caller's own data says: a session names its eMSP. Without a role, the party is looked up in every role the operation goes to (its side's, OTHER, and HUB), and must be found on one platform, in one role for a GET on both sides. The platform, its URL and its token are found in the registry. The platform's id is the framework's own, made when it is invited or accepted, and is needed only to renew or end a connection.
- **One rule:** for one identity, a country code, a party id and a role are on one platform, among the platforms that are not SUSPENDED. What would break it fails; nothing moves a party but the user. A company that is both CPO and eMSP is two parties, which may be on two platforms.
- **A regular platform's parties come from its credentials.** What it lists is CONNECTED (one of ours in the list is left out, with a warning: nobody else may act as us), and what it stops listing is SUSPENDED. A party another platform has refuses the exchange: 2000 to a platform that sent its credentials, without naming the platform that has the party; an error when we started it, and a DELETE that tells the other side to forget us. An update we started is the exception, because both sides have new tokens when we learn of it: the party is left out, with a warning and an event.
- **A hub is recognised when it registers,** from its own credentials: the role HUB in 2.2.1, `hub_party_id` in 2.3.0. That lets it act for parties it does not list, and be asked for them. Two limits hold what a false claim could do: it may not act for a party we are connected with another way, and a platform that registered as an ordinary one cannot become a hub in an update.
- **A hub's parties come from its credentials and its Hub Client Info.** Its own party is kept as `hub_party_id` on the platform and as a party with the role HUB, in both versions. The list is read when the hub registers or updates its credentials (after our answer, when the hub started it: it knows our token only then) and when the user asks. The hub's pushes are received by the framework, whether or not the user has a handler for them. Last word wins, by the hub's own `last_updated`, and a push that comes while the list is being read is not undone by it. A party the list no longer has is SUSPENDED, keeping the hub's time so the hub's next word counts; only when the whole list was read (it is not empty, has as many entries as it says, and each names its party), and not when only the hub's latest credentials name it. Otherwise a warning says that nobody was suspended. A party another platform has is left out, alone; our own identities, which a hub may list too, are skipped. A list that cannot be read is a warning: the hub stays registered. A 2.3.0 hub without Hub Client Info has its parties from its credentials alone, so one they no longer have is SUSPENDED.
- **A hub of ours has two sets of parties on each connection:** the platform's own, from its credentials, and the ones it reaches through us, from the registry's `listConnectedClients`, which only a hub needs. A request comes from the first and is for the second, or for the hub itself (OCPI-to may name either; anybody else is 4001); a call is for the first and comes from the second (`fromParty`), or from the hub itself. An answer for the hub itself may hold any reachable party's objects (GET All via Hubs), and a call from the hub itself may push them (Broadcast Push). A hub has the role HUB and no other, so the codes never mean two things. ocpikit serves the hub's Hub Client Info sender and announces it in its credentials (2.2.1: the role HUB; 2.3.0: `hub_party_id` and the reachable parties, or itself as OTHER, since roles may not be empty). Forwarding, fan-out, merged lists and visibility are the hub's code: `OcpiError.forwarded` maps a call that failed to OCPI's answer.
- **A SUSPENDED party is not there:** it cannot act for a regular platform, no call finds it, and it is free to connect again. Any other status is information: behind a hub, the hub decides whom it forwards for, so nothing is refused because a party is OFFLINE.
- **A platform may change the objects of its own parties only, in the role that has them:** a CPO's locations, sessions, CDRs and tariffs, an eMSP's tokens. The role counts because the same codes in another role are another party, maybe another company's. The owner is read from the URL, or from the object where the URL names none (a CDR, a booking, the token of a command). Hub Client Info has no owner: its URL names the party it tells of.
- **The token finds the platform** on every request, `/versions` included, and the platform's identity decides: the version details (only the sides its roles use), who the request is for, and the refusals: a functional module side none of its roles is on (404), and TO headers that name somebody else (2001). On a call, an object whose owner is not the identity is refused. Versions and credentials exist for every platform, whatever the roles.
- **An answer never holds another identity's object.** The server looks at the owner of what a handler returned, and answers 3000 when it is not the identity that was asked, so that a list handler that forgets to filter cannot show one CPO's data to another's partner.
- **Routing headers are optional on a request,** because many platforms leave them out. The TO party is the platform's identity. The FROM party is the platform's one party; with several, and no header, it is left undefined and not guessed. A header that names somebody else is refused.
- **A platform's status says what its token opens.** PENDING: an invite's token A, and our token B while our registration is in flight; it may read versions and POST credentials, and anything else is 401. REGISTERED: everything. SUSPENDED: it has no tokens.
- **Nothing is deleted.** Ending the credentials, from either side, clears the tokens and marks the platform and its parties SUSPENDED. A partner that comes back is a new platform.
- **Every platform shares the same URLs;** the token tells them apart.
- **Tokens go to the platform and the registry, and nowhere else.** What the user's code receives comes without them: the request's platform, its headers (no Authorization) and credentials bodies, the platform a handshake returns, events and errors. So nothing the user's code logs can hold one. The framework adds the Authorization header to a call past the middleware, and hides tokens in a platform's refusal and in a registry's error. The exceptions are an invite, since it is there to be sent, and an `authentication` of the user's own, since the token is what it is asked about.

### 4.6 Platforms in the registry, and routes

- **A platform** has an `id` the framework made, a `name` for people, the `identity` it is connected to, `hub`, `status`, `incomingToken` (it calls us with it), `outgoingToken` (we call it with it), its `versionsUrl`, the agreed `version`, `hub_party_id` for a hub, its `endpoints` (OCPI's Endpoint: identifier, role, URL), and `last_updated`, when the tokens last changed. **A party** has `platformId`, `country_code`, `party_id`, `role`, `status`, `business_details` when known, and `last_updated`.
- **The registry** has six operations: `getPlatformById`, `getPlatformByToken` (by `incomingToken`), `getPlatformByParty` (country code, party id, role, and the identity), `savePlatform`, `listParties` (of a platform) and `saveParties`. Both saves add a row or replace it whole. The framework looks before it saves, because a save by the key alone would move a party silently. It writes a platform's row before its parties' first, and the parties before the platform becomes REGISTERED. An in-memory registry comes with the package, for tests and examples; a client is always given a registry, never one by default.
- **Routes:** the versions list at `{baseUrl}/versions`, version details at `{baseUrl}/{version}`, credentials at `{baseUrl}/{version}/credentials`, and modules at `{baseUrl}/{version}/{module}`, without a role. The specification leaves module URLs to each platform; its examples mostly put a role first (`/ocpi/cpo/2.2.1/locations`), and the endpoint's own `role` already says which side it is. With both sides of a module on one server, a few URLs could mean either: `GET locations/IN/ACM/LOC1` reads as a location, an EVSE and a connector to a sender, and as a country, a party and a location to a receiver. Three things settle it, in order: the sides the platform's identity has roles for, the calling party's role (a CPO means our eMSP side), and, between two companies that are both, the owner in the URL, which only a receiver's URL has. Operation paths come from the document, after the module URL; a path parameter matches one segment, and longer patterns are tried first. No two operations of one side share a method and URL; a test holds that for every version. The two that PUT a charging profile, one on each side, differ in nothing but their object, so there the object settles it. One operation has a second path: `getCdr` is answered at `/{cdr_id}` and at `/{country_code}/{party_id}/{cdr_id}`. OCPI leaves that URL to the eMSP, and some platforms ask for a CDR as for every other object instead of at the `Location` they were given (decided 2026-12-22). The owner in the second is checked like any other owner in a URL. The Commands and ChargingProfiles senders also accept a `ref` segment after their result path: the `response_url` made by `responseUrl(module, ref)`.

### 4.7 Serving: an incoming request

```text
 request
   |
 LOGGING     the ids given, or new ones; the line is written last, for
   |         every request, refused or not
   |
 route ...................................... none ..................> 404, 2000
   |
 AUTHENTICATION   the token, Base64 first, then raw -> the registry, or a
   |              function of the user's own .......... none ........> 401, 2000
   |
 platform PENDING, and not versions or POST credentials .............> 401, 2000
   |
 functional module side no role of its identity is on ...............> 404, 2000
   |
 functional module and platform registered for another version ......> 401, 2000
   |
 FROM headers name a party it did not announce (unless a hub) .......> 200, 2001
   |
 which side of the module, where the URL fits both (4.6)
   |
 URL segment malformed ..............................................> 400, 2001
   |
 TO headers name anybody but the platform's identity (not a hub) ....> 200, 2001
   |
 TO headers name a party a hub of ours does not reach ...............> 200, 4001
   |
 a hub, for a party connected another way ...........................> 200, 2001
   |
 owner in the URL: one of the caller's parties, in the role that has
   |    such objects ............................................. no > 404, 2001
   |
 MIDDLEWARE  the user's list, in order; next() resolves with what
   |         follows, a refusal included
   |
 body larger than maxBodyBytes, or of too many values or levels .....> 413, 2001
 body missing, or not valid JSON ....................................> 400, 2001
   |    read exactly, validated -> req.issues
   |
 query: a required one missing, or not a whole number where it is one > 200, 2001
   |    a value not of its type, unless blockInvalidRequests is off ..> 200, 2001
   |    OCPI's defaults filled in; for lists, offset default 0,
   |    limit default maxPageSize and capped at it
   |
 issues, unless blockInvalidRequests is off (credentials, and a
   |    hub's word on a party: always) ..............................> 200, 2001
   |
 id or owner in the body: the ones in the URL .............. no .....> 200, 2001
 owner in the body, when the URL names none: as above ...... no .....> 200, 2001
   |
 BEFORE HANDLE  the user's hooks, in order; around a handler of the
   |         user's only: none for versions, credentials, notImplemented
   |         throws OcpiError -> its codes, and the handler is not called
   |
 HANDLER (req [, body]); a hub's word on a party is kept first
   |    notImplemented: a command .................> 200, NOT_SUPPORTED
   |    notImplemented: charging preferences ........................> 404, 2001
   |    notImplemented: any other method ............................> 501, 2000
   |    throws OcpiError -> its codes, HTTP 200 unless it names another
   |    (not found: 404, with 2003 for Locations and 2004 for Tokens;
   |    a command's unknown location: 200, 2003, REJECTED)
   |    returns { created: true } from a PUT or a POST ...............> 201, 1000
   |    throws anything else ........................................> 200, 3000
   |
 result missing where OCPI has an object ............................> 200, 3000
 lists: { items, total } -> X-Total-Count, X-Limit, Link (from baseUrl)
 CDR POST: Location header
   |
 AFTER HANDLE  the user's hooks, in order, when the handler succeeded; they
   |         may change the data and the headers
   |         throws OcpiError -> its codes, though the handler has run
   |
 data missing where OCPI has an object, or no list for a list .......> 200, 3000
 data of another identity than the platform's .......................> 200, 3000
 data validated; issues, unless blockInvalidResponses is off ........> 200, 3000
   |
 back through the middleware, which may change the answer
   |
 200, envelope { data, status_code: 1000, status_message, timestamp }
      + X-Request-ID, X-Correlation-ID; routing headers swapped for functional modules

 an error answer of a functional module carries the swapped routing
 headers too, from the point where both parties are known (FROM and TO read)

 the two ids of an answer are the framework's, whatever middleware set;
 a routing header middleware set on an answer is kept
```

**HTTP's status and OCPI's are two things.** The specification keeps HTTP's for whether a request reached OCPI: 404 for a URL, 401 for a token, 400 for a body that is not JSON. A request that did is answered 200, and `status_code` says how it went, a refusal included (Transport and format, "HTTP response codes"). 404 is also its answer for an object that is not there or is not the caller's, and 405 for credentials in the wrong state. The three it does not name are ours: 413, 501, and 500 when the registry, or the user's own authentication, fails on the token.

**Three layers run around a handler, in a fixed order: logging, authentication, then the user's middleware.** The first two are always there and are not entries of the list, so they cannot be left out or put in the wrong place. Logging can be turned off, or replaced by a function that gets each line: the direction (`incoming` for a request answered, `outgoing` for a call made, by a client or by the server itself), the HTTP method, the URL without its query (the path of a request answered, the full URL of a call made), the HTTP status code, and for a function also how long it took, the platform, the operation and the two ids. Authentication can be replaced and not turned off. Its function gets the token as text, once for each way to read it, and answers with a platform's id. Warnings and errors go to the console whatever the setting.

**Middleware for requests and middleware for calls are two lists, with two types.** One list for both made every middleware begin by asking which way it was going, and gave a call's code the fields of a request. Both have one shape, `(request or call, next) -> answer`, and one answer: the HTTP status, OCPI's status code and message, the headers and the data. `next` is called once at most, and what a middleware returns is the answer. Around a request `next()` always resolves, because every refusal is an answer; around a call it fails only when there was no answer. The framework's checks of who is calling come before the user's middleware and reading the body after it, so a middleware can refuse early and still see how every request ended.

**Hooks run next to the user's code, inside validation** (decided 2026-12-25). Middleware is out at the network and never sees a request's object, because the body is read after it. A check that needs the object and a database had only the handler to go in, once for each handler. So there are four lists: `beforeHandle` and `afterHandle` around a handler, `beforeCall` and `afterCall` around a call. Validation is always the first thing before and the last thing after, and is not an entry of a list. So what the platform sent has been validated when a hook gets it, and what a hook changes is validated like the handler's own.

- **A hook takes one thing and returns nothing:** the request with its body, or the call; after, with the answer. To refuse, it throws. What it finds for a handler goes in `values`. A returned value would be ignored, so a typed language refuses one.
- **Before a handler it only checks.** It does not change the object: the handler would keep something the platform never sent, which no longer was validated.
- **After a handler it may change the answer's data and headers,** and only of a success: a refusal goes to the middleware. HTTP's status and OCPI's stay a success's.
- **Around a call it only looks.** A header is set in middleware, next to the network, once for all. `beforeCall` runs before the log line, so a call it stops has none, and `afterCall` only when the call succeeded: a platform's refusal is an error in the code that called.
- **The order is the list's, each hook to its end before the next,** and the first that throws stops the rest. There are no priorities, and no way to add one later: the order is what is read in one place.
- **A hook is limited by name,** to modules and operations (`only`, `onlyCalls`), which also types what it gets. An unknown name stops the program, because its hook would never run and nobody would notice.

Handlers receive one request object, `req`: `platform`, `fromParty`, `toParty`, `module`, `operation`, `params` and `query` (OCPI's names), `issues`, `method`, `url`, `headers`, `requestId`, `correlationId` and `values`, which middleware and hooks fill for the handler. The two ids are there to read, for a log or for work finished later. `correlationId` is the id the calls inside carry: the one that came, or a new one when none came or it cannot be carried.

### 4.8 Calling: an outgoing request

```text
 party({ country_code, party_id, role? }).<module>.<op>(params, body, options)
   |
 the identity that calls: the one given, else the only one ........ none ..> missing_identity
   |
 the platform that has the party, for that identity: in the role
 given, else in each role the operation goes to ................... none ..> unknown_party
   |    one platform, and one role for a GET on both sides ........ no ....> missing_party
   |    REGISTERED, and for our version ........................... no ....> error
   |
 the side the call goes to: the one the operation is on; for a GET on
 both sides, the one the party's role is on ....................... neither > missing_party
   |
 endpoint for module + side ....................................... no ....> no_endpoint
   |
 owner in the URL: the identity; ids: from the params, or from the object
   |    an id given twice, in the params and in the object, must be one
   |    an object of another owner than the identity .......................> foreign_party
   |
 object validated; issues, unless blockInvalidRequests is off .............> invalid_object
   |                                                                (nothing sent)
 the URL, unless httpsOnly is off .................... not public https ....> unsafe_url
   |
 headers: X-Request-ID, X-Correlation-ID, routing headers (from the
   |      identity, to the party; to a hub, below)
   |
 BEFORE CALL  the user's hooks, in order ................. one throws .......> its error
   |                                                                (nothing sent)
 LOGGING -> MIDDLEWARE  the user's list, in order; the two ids stay the
   |                    framework's, whatever it sets
   |
 Authorization added (Base64 token) -> send: a timeout per request; a GET is
   |    tried again on network errors, 429 and 5xx: wait Retry-After (at most
   |    60 s), else the configured delay. Nothing else is sent twice: with no
   |    answer, a push may have been acted on
   |
 no answer on the last attempt (unreachable, too slow) ....................> PlatformError
 not 2xx, or status_code not 1000 to 1999 .................................> PlatformError
 an object of another company than the platform's parties .................> PlatformError
   |    (in a list: put in rejected, with its issue)
 data read exactly, and validated: with issues it goes on as it came,
   |    and an object.flagged event says which
   |
 AFTER CALL  the user's hooks, in order .................. one throws .......> its error
   |                                              (the platform has done its work)
 OCPI's object (for a posted CDR: the URL in the platform's Location header)
```

**A call has at most three arguments:** the parameters, those of the path and the query in one object, then the body, then the options. An object that names itself is given alone (`putLocation(location)`), because its ids are in it. The options are the same for every call: `correlationId`, `toParty`, `signal` and `timeoutMs`.

**The answer is OCPI's object, not a result to open.** What OCPI has as an answer is one, a refused command or a blocked token included. What is not OCPI's answer to the question is an error.

**The framework checks the interface, not the market role.** A call goes out when the platform lists the endpoint. Whether a CPO should call that module is for the caller to know, and the platform refuses what it does not take.

**To a hub.** A party behind a hub is called like any other, and its codes go in the TO headers. The hub itself is a party with the role HUB, and a call to it is addressed as OCPI has it for that kind of call. A list goes to the hub's own party (GET All via Hubs), and so does a push that is for everyone: a location, a tariff, a token, a booking location, a calendar (Broadcast Push). Anything else goes without TO headers, and the hub finds the party from what is sent (Open Routing Request). The `toParty` option names a party behind the hub that the registry does not have.

A call names the module and the operation, not the side (decided 2026-12-22): `party(...).cdrs.postCdr(cdr)`. The operation says which side it goes to. Seven GETs are on both sides of a module (three in 2.2.1: `getLocation`, `getEvse`, `getConnector`; four more in 2.3.0, in Bookings and Payments). There the role of the party says it, since OCPI names the roles of each side: a CPO's own location, or the copy an eMSP keeps. The role may be left out of `party(...)` (decided 2026-12-30): each call then looks the party up in the roles its operation goes to, and needs the role only when the codes alone are ambiguous. A test holds that a name on both sides takes the same arguments on both, the receiver's having only the owner more, which is the identity that calls.

One correlation id names one flow. OCPI has a hub keep `X-Correlation-ID` when it forwards a request, and give the forwarded request a new `X-Request-ID`. The framework does the same for every platform: a request being served is a flow, and every call made while serving it carries its correlation id, as do the calls of a handshake we start. A call outside any flow gets a new id, or the one in its options. An id is carried on only if it is 1 to 255 printable ASCII characters. In TypeScript the flow travels with the code through `AsyncLocalStorage`.

OCPI leaves three URLs to the other party, and the client takes them as given, on a host the platform announced: the next page of a list (the `Link` header), a stored CDR (the `Location` header of the answer to its POST, which posting a CDR gives back and getting one takes), and the `response_url` a command or a charging profile request came with, which posting its result takes before the result.

### 4.9 Lists

```text
 list(filters, next) -> { items, page: { next, total, limit }, rejected }
   |
 no next: GET the first page with the filters
 next:    GET that page, on the platform's host; not a page of this list ..> invalid_param
   |
 each object read by itself: with issues it stays in items, and one of
   |    another company goes to rejected
   |
 Link, and the page not empty? .. page.next, a text that holds all the next call needs
```

**There is one way to read a list: a page at a time** (decided 2026-12-25). The loop is the user's own code, so storing a page in a transaction, waiting, stopping and going on after a restart need nothing from the framework. An iterator that hides the pages, and a loop of the framework's over many platforms with options for each of those, were both left out: two ways to do one thing, and the second a program inside the framework.

A page is read one object at a time. An object with issues stays in the page, as it came, like any answer to a call (decided 2026-12-29): the platform has done its part, so there is nothing left to refuse, and the caller sees what it sent. An `object.flagged` event says which have issues. Only an object of a company the platform does not speak for is taken out and handed over beside the page (`rejected`). So a server has two settings, for the requests it gets and the answers it gives, and a client one, for the requests it sends.

The filters (`date_from`, `date_to`, `limit`, and the booking locations list's `timeslot_from` and `timeslot_to`) are sent exactly as given, under OCPI's names. Sessions need a `date_from` on the first page, which OCPI requires there: the caller gives it (decided 2027-01-02). The framework keeps no state between calls.

### 4.10 The handshake

```text
 A: acceptInvite({versionsUrl, token A})             B: createInvite() -> {platformId, versionsUrl, token A}
   |                                                 saves the platform PENDING, with token A
   |  GET versions                 (A) ------------> list
   |  GET details, our version     (A) ------------> endpoints for the roles of the identity
   |  save the platform PENDING, accepting token B
   |  POST credentials { B, url, roles } (A) ------>
   |                                                 GET A's versions, details (B)
   |                                                 a party on another platform? ...> 2000
   |                                                 save A's parties; save the platform
   |                                                 REGISTERED: send B, accept C
   |  <-------------------------------------------- { C, url, roles }
   |  a party on another platform? DELETE (C), fail
   |  save its parties; save the platform REGISTERED:
   |  send C, accept B
   |  (if anything fails after B was sent, the platform is kept, SUSPENDED)
   |
   |  either side, when the other is a hub: GET its Hub Client Info, keep its parties
```

- **Accepting:** POST from a registered platform, or PUT or DELETE from an unregistered one, is HTTP 405. Unreadable versions are 3001; a versions list without our version is 3002; version details without a credentials endpoint are 3003; an identities function that fails is 3000, and the invite stays valid. On success a new token C is issued, and the invite's token stops working. An acceptance of ours that fails before the credentials were sent leaves nothing in the registry; one that fails after leaves the platform SUSPENDED, without tokens, since the other side may have kept something. Both sides end with a platform of the same shape: who started is not kept.
- **updateCredentials** reads versions and endpoints again, issues a new token B, PUTs it with the identity as asked now, and keeps the new token C. When it fails, the platform is put back as it was. It also moves a platform registered for the version the server spoke before to the one it speaks now; until then calls to that platform are refused. A platform's PUT is answered with the identity as asked then. **unregister** DELETEs our credentials at the platform, then marks it and its parties SUSPENDED. A platform's own DELETE does the same here.
- **Version details** list the credentials endpoint once, as SENDER, as the specification advises for a module that has no sides, plus one entry per served side. Hub Client Info is served as a receiver; for a hub of ours, as the sender only, from the registry's `listConnectedClients`.

### 4.11 Replaceable parts, errors, edges, events

| Part | Default | Shape |
|---|---|---|
| Platform registry | None: always given | Seven operations (4.6); a missing platform may be null or undefined |
| Middleware | None | `(req, next) -> answer` on the server, `(call, next) -> answer` on the client, run in order (4.7) |
| Hooks | None | `(req) -> nothing` before and after a handler, `(call) -> nothing` before and after a call, run in order (4.7) |
| Authentication | The registry's `getPlatformByToken` | `({ token, headers }) -> platform id`, or nothing |
| Logging | One line on the console | `false`, or a function of the line |
| Validators | None | Rules by object and rule name: a function, or `false` (4.3) |

Everything the user gives that answers (handlers, hooks, the identities function, the platform registry, middleware, authentication, event listeners) may answer directly or asynchronously, in the language's own way (a value or a promise in TypeScript, where middleware always gives a promise, as `next` does).

| Error | Raised by | Means |
|---|---|---|
| `OcpiError(ocpiStatus, message, httpStatus)` | Your handler, server hook or server middleware | Answer with this OCPI error. The HTTP status is 200 when none is given, and 200 or 400 to 599 when one is. Helpers, each with a default message: `invalid` (2001), `notFound` (HTTP 404; 2003 for Locations, 2004 for Tokens), `notEnoughInformation` (2002) |
| `PlatformError` | The client | The platform answered an error: `platformId`, `ocpiStatus` and `httpStatus`. Or it answered with an invalid object, and then it carries the `issues`. Or it did not answer: then `answered` is false, there is no `httpStatus`, and the network error is kept as the cause |
| `OcpikitError`, code `invalid_object` | The client | The user's object was invalid, and nothing was sent. It carries the issues |
| `OcpikitError`, code `invalid_config` | Creating the client or the server | A setting is missing, unknown or invalid; the message names it |

- **Edges:** an adapter must pass the raw request body (a framework JSON parser loses exact numbers) and keep the full path. If the body was already read, it answers with a message saying to mount it before body parsers. Links are built from `baseUrl`, never from the Host header.
- **Errors** share one base with a `code`, so code can tell an unknown party from a missing endpoint without reading messages. A platform's error names it by its host, which a person knows, and carries its id.
- **Events** have the same names in every language, `noun.past_verb` (`platform.registered`, `request.refused`); [the reference](../docs/reference/events.md) lists them. Every event carries `type` and `time`, and where they apply `platformId`, `party`, `version`, `module`, `side` and `operation`; never a token or a body. Listeners only observe, share one copy, are not awaited, and a listener that fails is logged once and never changes a request's outcome.

## 5. How a language maps the design

| Concept | TypeScript (built) | Go (planned) | Python (planned) |
|---|---|---|---|
| Objects | Interfaces | Structs with JSON tags | Dataclasses |
| Optional fields | `field?: T` | Pointers; patch fields all pointers | `T \| None = None` |
| Enums | A union of the values, as strings | Named string type plus constants | String constants plus a `str` alias |
| Decimal | Class keeping the text; written with `JSON.rawJSON` | Struct keeping the text; its own `MarshalJSON` | `decimal.Decimal`; `json` with `parse_float` |
| DateTime, CiString, UrlString | Branded strings | Named string types | `str` subclasses or `NewType` |
| Validator | ajv against the document, then functions | A standard JSON Schema validator | `jsonschema` |
| Handler interface | Interface; an optional method is the method or `notImplemented` | Interface; an optional method returns `ErrNotImplemented` | Abstract base class; an optional method is set to `not_implemented` |
| Registering handlers | `{ locations: { receiver: h } }` | `v221.Handlers{Locations: ...}` | `{"locations": {"receiver": h}}` |
| Calls | `party(cpo).locations.listLocations()` | `c.Party(cpo).Locations.ListLocations(ctx, ...)` | `client.party(cpo).locations.list_locations()` |
| Hooks | `beforeHandle: [v221.only("postCdr", fn)]` | `BeforeHandle: []v221.Hook{v221.Only(v221.PostCDR, fn)}` | `before_handle=[v221.only("post_cdr", fn)]` |
| Lists | `{ items, page, rejected }`, `page.next` | A struct with `Items` and `Page.Next` | A dataclass with `items` and `page.next` |
| Errors | Thrown classes | Returned errors (`errors.As`) | Raised exceptions |
| Server core | `fetch(Request): Promise<Response>` | `http.Handler` | ASGI app |
| Adapters | `toNodeHandler` (node:http, Express) | None needed | WSGI adapter |

## 6. The tests every language has

| Test | Proves |
|---|---|
| Validation | Each case in `test/cases/` gives exactly the listed issues |
| Generated is current | Where generated code is committed (Go): generating again gives the committed files byte for byte. Where it is not (TypeScript): the package is packed from a fresh generation and used from the tarball |
| Handlers | The handler file matches the document: every module side, exactly its operations, optional ones marked; every operation name follows the grammar, and its operationId is the side and the name, or the name alone for versions and credentials |
| Types | Decimal keeps its text through reading and writing; DateTime writes UTC with Z; CiString compares without case |
| Server | A CPO and an eMSP in memory: the handshake both ways, pushing, the ownership check, an OCPI error reaching the caller, a command and its result, paging headers, a list read page by page, both sides of a module on one server, unknown token and endpoint, refusing to start, events |
| Credentials | Identities: a list checked at creation, a function asked every time, several with a connection each, one that must be named and is not; version details by role, an invited platform's included; an unknown TO party refused; a changed identity reaching the platform with updateCredentials and in the answer to its PUT; the tokens of a PENDING platform, from an invite and while our registration is in flight; what a failed acceptance leaves |
| Middleware | The two lists and their order; `next` resolving with a refusal, called twice, or its answer not returned; logging on, off and replaced; authentication replaced; no token in sight |
| Hooks | The four lists and their place: after validation and before it; a refusal before a handler, which is not called; an answer changed, then validated; a call stopped with nothing sent; the first that throws stops the rest; limited by module and operation, and an unknown name refused; none for versions, credentials and what is not implemented |
| Platforms | A party on one platform: refused in a registration either way and in the other side's update, left out behind a hub and in our own update, moved by hand, free once SUSPENDED. Nothing deleted. A hub recognised, and its two limits. A hub's parties in both versions: read when it registers, updated by its pushes, an older push ignored |
| Config | Defaults, what is given kept, an unknown key refused at every level, values a server could not run with refused, a method and URL of its own for every operation |
| Adapters | A real server keeps exact numbers, and a body already read is refused with the message |
| Examples | The CPO and eMSP examples run together on localhost |

## 7. Building a new language

1. Create the repository with the layout in section 2, including README, AGENTS.md, SECURITY.md, LICENSE and CI.
2. Set up the language's standard OpenAPI generator to write the types from `openapi/`, with the custom types plugged in by its options or hooks. Generate on install and before publishing, or, where the package is fetched as source, commit the output and add a "generated is current" check.
3. Write the core types (4.1), exact JSON (4.2) and the validator (4.3), and pass the cases.
4. Write the handler interfaces and the `Modules` map per version, with the handlers test.
5. Write the configuration, identities, platforms, parties and the platform registry, and the routes (4.4 to 4.6), then serving, middleware and hooks (4.7), calls (4.8), lists (4.9) and the handshake (4.10).
6. Write the adapters, port the server, credentials, middleware, hooks, platforms, config and adapter tests, and the CPO and eMSP examples.
7. Write the docs with the same layout as this repository: a short README with a runnable example; `docs/` as pages of one topic each, with an index, a quickstart whose code is the examples' own, concepts, guides, a reference and troubleshooting; and an `llms.txt` for agents. Each fact has one home, and the code in the pages is compiled by a test. AGENTS.md holds the rules for changing the repository, the documentation's among them.

Anything a new language finds missing or unclear in this design is fixed here first, then in every language.
