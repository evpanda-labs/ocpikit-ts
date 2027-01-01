# Ids

This page describes `evseId` and `contractId`, which make the two ids that have a format of their own: the EVSE id and the contract id. Each function writes the parts in their order, with the separators and the contract id's check digit, and throws when a part does not match the format. For an introduction, see [Generate EVSE and contract ids](../guides/ids.md).

## The format

Both functions follow the document "E-mobility ID-codes: the purpose of IDs, ID usage and ID format" (version 2023). OCPI points to a document for these two fields:

| Field | OCPI 2.2.1 | OCPI 2.3.0 |
|---|---|---|
| `evse_id` | "Compliant with" eMI3 standard version V1.0 | "Compliant with" E-mobility ID-codes |
| `contract_id` | "Recommended to follow" eMI3 standard version V1.0 | "Recommended to follow" E-mobility ID-codes |

E-mobility ID-codes is the newer edition, with the same format for these two ids. The functions are the same in both versions, so you import them from `@evpanda/ocpikit`, not from the version that you import as `ocpi`.

An id has these parts, in this order:

| Part | EVSE id | Contract id |
|---|---|---|
| Country code | 2 letters | 2 letters |
| Separator | `*` | `-` |
| Operator or provider id | 3 letters or digits | 3 letters or digits |
| Separator | `*` | `-` |
| Type | `E`, `P` or `S` | `C` |
| Instance | 1 to 30 letters or digits | Exactly 8 letters or digits |
| Separator | None | `-` |
| Check digit | None | 1 letter or digit |

The separators and the check digit are optional. The country's ID registration office issues the country code and the operator or provider id, and you choose the instance.

## evseId

```ts
import type { EvseIdOptions } from "@evpanda/ocpikit";

declare function evseId(options: EvseIdOptions): string;
```

Returns an EVSE id.

```ts
import { evseId } from "@evpanda/ocpikit";

evseId({ countryCode: "NL", partyId: "TNM", instance: "1234" }); // "NL*TNM*E1234"
evseId({ countryCode: "NL", partyId: "TNM", type: "S", instance: "12" }); // "NL*TNM*S12"
evseId({ countryCode: "NL", partyId: "TNM", instance: "1234", separator: false }); // "NLTNME1234"
evseId({ countryCode: "NL", partyId: "TNM" }); // "NL*TNM*E7K2Q9X4M1B", with a random instance
```

| Option | Type | Default | Description |
|---|---|---|---|
| `countryCode` | `string` | Required | 2 letters, the country of the operator id |
| `partyId` | `string` | Required | 3 letters or digits, the operator id. See [The operator or provider id](#the-operator-or-provider-id) |
| `type` | `"E"`, `"P"` or `"S"` | `"E"` | `E` for an EVSE, `P` for a charging pool, `S` for a charging station |
| `instance` | `string` | 10 random characters | 1 to 30 letters or digits. See [The instance](#the-instance) |
| `separator` | `boolean` | `true` | `true` writes `*` between the parts, `false` writes none |

## contractId

```ts
import type { ContractIdOptions } from "@evpanda/ocpikit";

declare function contractId(options: ContractIdOptions): string;
```

Returns a contract id (eMA ID).

```ts
import { contractId } from "@evpanda/ocpikit";

contractId({ countryCode: "NL", partyId: "TST", instance: "12345678" }); // "NL-TST-C12345678-S"
contractId({ countryCode: "NL", partyId: "TST", instance: "12345678", checkDigit: false }); // "NL-TST-C12345678"
contractId({ countryCode: "NL", partyId: "TST", instance: "12345678", separator: false }); // "NLTSTC12345678S"
contractId({ countryCode: "NL", partyId: "TST" }); // "NL-TST-C4H8Q2ZK1-J", with a random instance
```

| Option | Type | Default | Description |
|---|---|---|---|
| `countryCode` | `string` | Required | 2 letters, the country of the provider id |
| `partyId` | `string` | Required | 3 letters or digits, the provider id. See [The operator or provider id](#the-operator-or-provider-id) |
| `instance` | `string` | 8 random characters | Exactly 8 letters or digits. See [The instance](#the-instance) |
| `checkDigit` | `boolean` | `true` | `true` writes the check digit. See [The check digit](#the-check-digit) |
| `separator` | `boolean` | `true` | `true` writes `-` between the parts, `false` writes none |

## The operator or provider id

`partyId` is the operator id of an EVSE id, or the provider id of a contract id, as the ID registration office issued it. It is usually your OCPI `party_id`. OCPI allows the two to differ: the Credentials module says that a party may send EVSE ids with an operator id other than its `party_id`. If yours differ, pass the registered id.

## The instance

The instance is the part of the id that you choose. It comes after the type letter, which the function writes: `instance: "1234"` gives `NL*TNM*E1234`, and `instance: "E1234"` gives `NL*TNM*EE1234`.

| Id | Instance | Random instance | Length of the id | OCPI's limit |
|---|---|---|---|---|
| EVSE id | 1 to 30 letters or digits | 10 characters | 7 to 38 characters | `evse_id`: 48 characters |
| Contract id | Exactly 8 letters or digits | 8 characters | 14 to 18 characters | `contract_id`: 36 characters |

- **Case:** lower-case letters are accepted and written in upper case. The id is always in upper case.
- **Other characters:** an instance with any character that is not a letter or a digit throws a `TypeError`.
- **Random instances:** each character is one of 0 to 9 and A to Z, drawn with `node:crypto`.
- **Uniqueness:** ocpikit stores no ids, so it cannot know which ones you use. Check a random id against your own records before you use it, or pass an instance from your own counter. With 8 random characters, among one million contract ids there is a chance of about 16% that two are the same.

## The check digit

The check digit is the last character of a contract id. It is computed from the other 14 characters with the algorithm of Annex 1 of E-mobility ID-codes, which finds a mistyped character and two neighbouring characters that are swapped. You do not pass it: `contractId` computes it.

E-mobility ID-codes leaves the check digit to the eMSP: it is for the eMSP's own use, and does not affect the CPO. `checkDigit: false` leaves it out.

## Separators

The separator is `*` in an EVSE id and `-` in a contract id: the format allows no other character. `separator: false` writes the id without separators.

E-mobility ID-codes advises against separators between IT systems, as they are meant for display. OCPI's examples write every EVSE id with `*`, and contract ids both with `-` and without separators.

## Errors

A part that does not match the format throws a `TypeError`, whose message names the part, says what it must be, and shows what it received:

```text
instance must be exactly 8 letters or digits: got "1234567", 7 characters
```

| Part | Throws when |
|---|---|
| `countryCode` | It is not 2 letters |
| `partyId` | It is not 3 letters or digits |
| `type` | It is not `E`, `P` or `S` |
| `instance` | It has the wrong length, or a character that is not a letter or a digit |
| `checkDigit` | It is not `true` or `false` |
| `separator` | It is not `true` or `false` |
