# Generate EVSE and contract ids

Two ids in OCPI objects have a format of their own: the `evse_id` of an EVSE, which a CPO makes, and the `contract_id` of a token, which an eMSP makes. OCPI requires an `evse_id` to follow the format of E-mobility ID-codes, and recommends it for a `contract_id`. [`evseId`](../reference/ids.md#evseid) and [`contractId`](../reference/ids.md#contractid) make them: you give your codes and, if you want, the instance, and ocpikit writes the parts, the separators and the check digit:

```ts
import { contractId, evseId } from "@evpanda/ocpikit";

evseId({ countryCode: "IN", partyId: "ACM", instance: "BLR0001" }); // "IN*ACM*EBLR0001"
contractId({ countryCode: "IN", partyId: "VLT", instance: "00012345" }); // "IN-VLT-C00012345-6"
```

> **Note:** Both functions are the same in OCPI 2.2.1 and 2.3.0, so you import them from `@evpanda/ocpikit`, not from the version that you import as `ocpi`.

## What an id is made of

An id starts with a country code and an operator or provider id, which the ID registration office of your country issues. A letter for the type follows: `E` for an EVSE, `C` for a contract. Then comes the instance, the part that you choose. A contract id ends with a check digit. [The format](../reference/ids.md#the-format) lists each part and its length.

## What ocpikit does

- Writes the parts in their order, with `*` between those of an EVSE id and `-` between those of a contract id.
- Calculates the check digit of a contract id, which finds a mistyped character.
- Draws a random instance when you give none.
- Checks each part, and throws a `TypeError` that names a wrong one.

## What you do

- Get your operator id, as a CPO, or your provider id, as an eMSP, from the ID registration office of your country. It is usually your `party_id`.
- Choose the instances, and keep each one unique. ocpikit stores no ids, so it does not know which ones are taken.
- Store each id with its object. The functions make a new id each time, and do not look up an old one.

## Make an EVSE id as a CPO

An EVSE has two ids: `uid`, your own id for it, and `evse_id`, the one that people read, on the charger and in apps. Make the `evse_id` when you add the EVSE:

```ts
const added: ocpi.EVSE = {
  uid: CiString.of("3256"),
  evse_id: CiString.of(evseId({ countryCode: "IN", partyId: "ACM", instance: "BLR0001" })),
  status: "AVAILABLE",
  // ...
};
```

`evse_id` is a `CiString`, so write `CiString.of` around the id. With `type: "S"` or `type: "P"`, `evseId` makes the id of a charging station or of a charging pool:

```ts
evseId({ countryCode: "IN", partyId: "ACM", type: "S", instance: "BLR01" }); // "IN*ACM*SBLR01"
```

## Make a contract id as an eMSP

A token's `contract_id` identifies the driver's contract, and is often printed on the charge card. Make it when you issue the token:

```ts
const issued: ocpi.Token = {
  country_code: "IN",
  party_id: CiString.of("VLT"),
  uid: CiString.of("04A2B3C4D5E6F7"),
  type: "RFID",
  contract_id: CiString.of(contractId({ countryCode: "IN", partyId: "VLT", instance: "00012345" })),
  // ...
};
```

The instance of a contract id has exactly 8 letters or digits. Pad a shorter customer number with zeros, as in `00012345`.

## Use a random instance

Without an `instance`, each function draws a random one: 10 characters for an EVSE id, and 8 for a contract id. Check it against your records before you use it:

```ts
async function newContractId(): Promise<string> {
  for (;;) {
    const id = contractId({ countryCode: "IN", partyId: "VLT" });
    if (!(await db.tokens.hasContractId(id))) return id;
  }
}
```

Each call gives another id, such as `IN-VLT-CQRUZF381-S`. The characters it draws, and the chance that two random ids are the same, are in [The instance](../reference/ids.md#the-instance).

## Leave out the separators

The format allows ids without separators, and E-mobility ID-codes advises them between IT systems, as separators are meant for display. `separator: false` leaves them out:

```ts
evseId({ countryCode: "IN", partyId: "ACM", instance: "BLR0001", separator: false }); // "INACMEBLR0001"
contractId({ countryCode: "IN", partyId: "VLT", instance: "00012345", separator: false }); // "INVLTC000123456"
```

`checkDigit: false` leaves out the check digit of a contract id: `IN-VLT-C00012345`.

## Handle a wrong part

A part that does not fit the format is a mistake in your code, and throws a `TypeError` that names it:

```ts
contractId({ countryCode: "IN", partyId: "VLT", instance: "123" });
```

```text
TypeError: instance must be exactly 8 letters or digits: got "123", 3 characters
```

Every error is listed in [Errors](../reference/ids.md#errors).

## Reference

- [Ids](../reference/ids.md): the format, every option, the lengths of the instance, the check digit and the errors
