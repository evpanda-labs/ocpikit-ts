// evseId and contractId against the format of "E-mobility ID-codes: the
// purpose of IDs, ID usage and ID format" (version 2023), which OCPI 2.3.0
// names for evse_id and contract_id (2.2.1 names its predecessor, eMI3 V1.0,
// with the same format). Its Figure 1 gives the parts and their lengths, and
// its Annex 1 the contract id's check digit, with an example.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkDigit } from "../src/core/ids.ts";
import { contractId, evseId } from "../src/index.ts";

const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

describe("evseId", () => {
  test("writes an EVSE id from its parts, with the separator *", () => {
    assert.equal(evseId({ countryCode: "NL", partyId: "TNM", instance: "1234" }), "NL*TNM*E1234");
    assert.equal(evseId({ countryCode: "DE", partyId: "AB1", type: "S", instance: "2542AX8769" }), "DE*AB1*S2542AX8769");
    assert.equal(evseId({ countryCode: "DE", partyId: "AB1", type: "P", instance: "1" }), "DE*AB1*P1");
  });

  test("leaves the separators out with separator false", () => {
    assert.equal(evseId({ countryCode: "NL", partyId: "TNM", instance: "1234", separator: false }), "NLTNME1234");
  });

  test("a separator that is not a boolean is refused, as a checkDigit is", () => {
    const separator = "-" as unknown as boolean;
    const refused = { name: "TypeError", message: "separator must be true or false: got string" };
    assert.throws(() => evseId({ countryCode: "NL", partyId: "TNM", instance: "1234", separator }), refused);
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TNM", instance: "12345678", separator }), refused);
  });

  test("writes lower case in upper case", () => {
    assert.equal(evseId({ countryCode: "nl", partyId: "tnm", instance: "ab12" }), "NL*TNM*EAB12");
  });

  test("makes every EVSE id of the specification's examples again from its parts", () => {
    for (const id of ["BE*BEC*E041503001", "NL*ALF*E000000001", "SE*EVC*E000000123", "DE*ALL*EGO0000001", "NL*ALL*EGO0000013"]) {
      const [countryCode = "", partyId = "", rest = ""] = id.split("*");
      assert.equal(evseId({ countryCode, partyId, instance: rest.slice(1) }), id);
    }
  });

  test("makes a random instance of 10 letters and digits", () => {
    const made = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = evseId({ countryCode: "BE", partyId: "BEC" });
      assert.match(id, /^BE\*BEC\*E[0-9A-Z]{10}$/);
      made.add(id);
    }
    assert.equal(made.size, 200);
  });

  test("an instance has 1 to 30 letters or digits, and the whole id fits OCPI's evse_id", () => {
    assert.equal(evseId({ countryCode: "NL", partyId: "TNM", instance: "1" }).length, 9);
    const longest = evseId({ countryCode: "NL", partyId: "TNM", instance: "1".repeat(30) });
    assert.equal(longest.length, 38);
    assert.ok(longest.length <= 48);
    assert.throws(() => evseId({ countryCode: "NL", partyId: "TNM", instance: "" }), { name: "TypeError", message: /^instance .*1 to 30.*0 characters/ });
    assert.throws(() => evseId({ countryCode: "NL", partyId: "TNM", instance: "1".repeat(31) }), { name: "TypeError", message: /^instance .*31 characters/ });
  });

  test("refuses a part that does not fit the format, naming it", () => {
    assert.throws(() => evseId({ countryCode: "NLD", partyId: "TNM" }), { name: "TypeError", message: /^countryCode/ });
    assert.throws(() => evseId({ countryCode: "N1", partyId: "TNM" }), { name: "TypeError", message: /^countryCode/ });
    assert.throws(() => evseId({ countryCode: "NL", partyId: "T*M" }), { name: "TypeError", message: /^partyId/ });
    assert.throws(() => evseId({ countryCode: "NL", partyId: "TNM", instance: "12*4" }), { name: "TypeError", message: /^instance/ });
    assert.throws(() => evseId({ countryCode: "NL", partyId: "TNM", type: "X" as "E" }), { name: "TypeError", message: /^type/ });
  });

  test("refuses a part that is not a string, naming it and its type", () => {
    const number = 31 as unknown as string;
    assert.throws(() => evseId({ countryCode: number, partyId: "TNM" }), { name: "TypeError", message: "countryCode must be two letters: got number" });
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TST", instance: number }), {
      name: "TypeError",
      message: /^instance must be .*: got number$/,
    });
  });
});

describe("contractId", () => {
  test("writes the specification's example, with its check digit and the separator -", () => {
    assert.equal(contractId({ countryCode: "NL", partyId: "TST", instance: "12345678" }), "NL-TST-C12345678-S");
  });

  test("leaves out the separators or the check digit when asked", () => {
    assert.equal(contractId({ countryCode: "NL", partyId: "TST", instance: "12345678", separator: false }), "NLTSTC12345678S");
    assert.equal(contractId({ countryCode: "NL", partyId: "TST", instance: "12345678", checkDigit: false }), "NL-TST-C12345678");
    assert.equal(contractId({ countryCode: "nl", partyId: "tst", instance: "12345678", checkDigit: false, separator: false }), "NLTSTC12345678");
  });

  test("a separator that is not a boolean is refused, an empty text too", () => {
    const separator = "" as unknown as boolean;
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TST", instance: "12345678", separator }), {
      name: "TypeError",
      message: "separator must be true or false: got string",
    });
  });

  test("a check digit that is not a boolean is refused", () => {
    const digit = "S" as unknown as boolean;
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TST", instance: "12345678", checkDigit: digit }), {
      name: "TypeError",
      message: /^checkDigit/,
    });
  });

  test("makes a random instance of 8 letters and digits, with its check digit", () => {
    const made = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = contractId({ countryCode: "DE", partyId: "AB1" });
      assert.match(id, /^DE-AB1-C[0-9A-Z]{8}-[0-9A-Z]$/);
      assert.equal(id.at(-1), checkDigit(id.slice(0, -2).replaceAll("-", "")));
      made.add(id);
    }
    assert.equal(made.size, 200);
  });

  test("an instance has exactly 8 letters or digits, and the whole id fits OCPI's contract_id", () => {
    const lengths = [
      contractId({ countryCode: "NL", partyId: "TST", instance: "12345678" }),
      contractId({ countryCode: "NL", partyId: "TST", instance: "12345678", checkDigit: false, separator: false }),
    ].map((id) => id.length);
    assert.deepEqual(lengths, [18, 14]);
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TST", instance: "1234567" }), {
      name: "TypeError",
      message: /^instance .*exactly 8.*7 characters/,
    });
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TST", instance: "123456789" }), { name: "TypeError", message: /^instance .*9 characters/ });
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TST", instance: "1234-678" }), { name: "TypeError", message: /^instance/ });
  });

  test("refuses a part that does not fit the format, naming it", () => {
    assert.throws(() => contractId({ countryCode: "N1", partyId: "TST" }), { name: "TypeError", message: /^countryCode/ });
    assert.throws(() => contractId({ countryCode: "NL", partyId: "TS" }), { name: "TypeError", message: /^partyId/ });
  });
});

describe("the check digit", () => {
  test("is the one of the format document's example", () => {
    // Annex 1 works out the check digit of the contract id DE83DUIEN83QGZ: D.
    assert.equal(checkDigit("DE83DUIEN83QGZ"), "D");
    assert.equal(checkDigit("NLTSTC12345678"), "S");
  });

  test("changes with every single changed character and every swap of two neighbours", () => {
    // The two mistakes the document's check digit is first made to catch.
    for (let i = 0; i < 40; i++) {
      const id = contractId({ countryCode: "NL", partyId: "TST", checkDigit: false, separator: false });
      const digit = checkDigit(id);
      for (let at = 0; at < id.length; at++) {
        for (const other of ALPHANUMERIC) {
          if (other === id[at]) continue;
          const changed = id.slice(0, at) + other + id.slice(at + 1);
          assert.notEqual(checkDigit(changed), digit, `${id} changed to ${changed}`);
        }
        const next = id[at + 1];
        if (next !== undefined && next !== id[at]) {
          const swapped = id.slice(0, at) + next + id[at] + id.slice(at + 2);
          assert.notEqual(checkDigit(swapped), digit, `${id} swapped to ${swapped}`);
        }
      }
    }
  });
});
