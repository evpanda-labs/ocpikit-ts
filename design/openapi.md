# OCPI as OpenAPI

Everything OCPI defines that ocpikit needs is written once, in standard OpenAPI 3.1: `openapi/2.2.1.yaml` and `openapi/2.3.0.yaml`. A standard tool, [openapi-typescript](https://openapi-ts.dev), turns them into TypeScript types. The only generation code is `scripts/generate.ts`, which runs it with its own options and its `transform` hook; everything else is ordinary source code.

## The pipeline

```text
 openapi/<version>.yaml        the definitions, standard OpenAPI 3.1
        |
        |  npm run generate
        |    scripts/generate.ts: openapi-typescript for the types,
        |    and the same document as JSON
        v
 src/gen/<version>/      not committed: written on npm install and before every pack or publish
   types.ts         GENERATED: every object as a type, every enum and ISO code list as a
                    union of its values, each exported by its name (Location, CDR,
                    ConnectorType), and Objects, which has them all by name
   openapi.json     the document, which the runtime reads (src/core/versions.ts)

 src/core/validator.ts  validates fields against the document's schemas, with ajv, each
                        object inside another by itself; then what takes more than one
                        field (LOGIC), in code: none of it is here
 src/core/versions.ts   reads the document's tags and paths into the routing tables
 src/v221.ts, v230.ts   the handler interface of each module side, one line per operation,
                        and the Modules map the calls are derived from
```

`npm run generate` runs in Node, in under a second. `src/gen/` is not committed: `npm install` in this repository writes it (the `prepare` script), and `npm pack` and `npm publish` write it again from `openapi/` before building (`prepack`), so a published package always matches its definitions. Using the package never runs the generator: the types and the documents ship built in `dist/`.

## How OCPI maps onto OpenAPI

| OCPI | OpenAPI |
|---|---|
| An object | A schema of type object: `properties` in the specification's order, `required` for its required fields |
| An enum | A string schema with `enum`, and `x-enum-descriptions` for its values. An open enum (2.3.0) has `x-ocpi-open: true`: a fact of the specification, which the audit compares and the validator does not read |
| A field's length | `maxLength` and `minLength` next to the field's type, also next to a `$ref` |
| `*` and `+` | `type: array`, with `minItems: 1` for `+` and the field in `required` |
| A module side | A tag, such as `locations-receiver`, with `x-ocpi-module`, `x-ocpi-module-name`, `x-ocpi-side`, `x-ocpi-roles` and `x-ocpi-depends-on`. Versions and credentials have one interface and no sides: their tags are `versions` and `credentials`, without `x-ocpi-side` |
| An operation | A path under `/<side>/<module>`, such as `PUT /receiver/locations/{country_code}/{party_id}/{location_id}` (under `/<module>` for versions and credentials: `/versions`, `/versions/details`, `/credentials`), with `x-ocpi-operation` (its one name, such as `putLocation`: OCPI names no operations, so this name is used for the handler method, the client method and `req.operation`; the grammar of these names is in [the framework design](framework.md), and the `operationId` is the side and the name, such as `receiverPutLocation`, or the name alone where the module has no sides, such as `getCredentials`; a second path with the same `x-ocpi-operation` and method is one more URL of that operation, served by the same handler method, and its `operationId` adds what tells it apart, such as `receiverGetCdrByOwner`), `x-ocpi-paginated`, and `x-ocpi-need` (`optional` or `conditional`, with `x-ocpi-condition`) when it is not required |
| A request body | `requestBody` |
| A response | The schema of the data in OCPI's envelope |

Paths start with the side because this one document holds both interfaces of a module, and under one path some of their operations would be the same line. `PUT /chargingprofiles/{session_id}` is `putChargingProfile` on the receiver and `putActiveChargingProfile` on the sender: one path has room for one PUT. In 2.3.0, `getTerminal` and `getFinancialAdviceConfirmation` are on both sides of Payments at one path. And OpenAPI counts two paths that differ only in their parameter names as one: a CPO's `GET /locations/{location_id}/{evse_uid}/{connector_id}` has the shape of an eMSP's `GET /locations/{country_code}/{party_id}/{location_id}`. Every other module could do without the side; all have it, so that the document is written one way (decided 2026-12-22). The server serves each operation at its real URL, built from its `baseUrl`, the version and the module: `{baseUrl}/2.2.1/locations`. The side the path starts with here is not in that URL: when a server has both sides of a module, the operation and the parties say which is meant.

## Types

The specification's scalar types are named schemas, so their rules are written once:

| Schema | What it holds | In TypeScript |
|---|---|---|
| `CiString` | Printable ASCII, compared without regard to case | `CiString` |
| `PartyId` | Three letters or digits | `CiString` |
| `URL` | A full URI, at most 255 characters | `UrlString` |
| `DateTime` | RFC 3339 in UTC, at most 25 characters, no leap second | `DateTime`, kept as received |
| `Decimal` | OCPI's number, kept exact | `Decimal` |
| `CountryCode`, `CountryAlpha3`, `Currency`, `Language`, `TimeZone` | ISO 3166-1 alpha-2 and alpha-3, ISO 4217, ISO 639-1, IANA time zones, as `enum`, with `x-ocpi-codes` naming the list | A union of the codes |
| `Latitude`, `Longitude`, `TimeOfDay`, `LocalDate` | A shape (`pattern` or `format: date`), and for coordinates a range | `string` |

Printable ASCII, for `CiString` and `URL`, is a standard `pattern`: `^[\x20-\x7E]*$`. OpenAPI has no keyword for the rest, so it is carried by `x-ocpi-` keys: `x-ocpi-case-insensitive`, `x-ocpi-codes`, and `x-ocpi-minimum` and `x-ocpi-maximum` for a decimal carried as a string. A plain `type: string` field is printable text, which the validator adds ([framework.md](framework.md), 4.3).

**The custom types plug in through the transform hook.** `CUSTOM` in `scripts/generate.ts` gives the schemas `Decimal`, `CiString`, `PartyId`, `URL` and `DateTime` the types in `src/core/types.ts`, so every field that refers to them has that type. Reading JSON needs no generated code: `readObject` in `src/core/versions.ts` follows the document and turns each `Decimal` field into a `Decimal`. A new custom type is a schema in the documents, a line in `CUSTOM`, and its type in `src/core/types.ts`; one that is not a plain string at runtime also needs its reading in `readObject`.

## Changing the definitions

1. Edit `openapi/<version>.yaml`, following the specification's tables.
2. Run `npm run generate`, then `npm run check`; the types follow the documents.
3. When an operation is added, removed or renamed, change the handler interface in `src/v221.ts` or `src/v230.ts`; `test/handlers.test.ts` fails until they agree.
4. Run `npm run spec:audit` against the specification's sources to check the documents still match its tables.
