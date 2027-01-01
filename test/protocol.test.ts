// What the server and the client share (src/shared/protocol.ts), called
// directly: how a body is read and checked, whose a request is, and how URLs
// and answers are written and read.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { OperationRule } from "../src/core/versions.ts";
import { TABLES, validatorFor } from "../src/core/versions.ts";
import { Decimal } from "../src/index.ts";
import {
  asParty,
  fillPath,
  mapLimited,
  onSide,
  ownerOf,
  paramText,
  readBody,
  readEnvelope,
  senderOf,
  sideRoles,
  succeeded,
  unlikeUrl,
  validateBody,
  withoutHidden,
} from "../src/shared/protocol.ts";

const VERSION = "2.2.1";
const validator = validatorFor(VERSION);
const business_details = { name: "Example" };

/** An operation of OCPI 2.2.1, by its module and name. */
function operation(module: string, name: string): OperationRule {
  const sides = Object.values(TABLES[VERSION][module] ?? {});
  const found = sides.flatMap((side) => side?.operations ?? []).find((op) => op.name === name);
  assert.ok(found, `${module}.${name}`);
  return found;
}

describe("bodies", () => {
  const price = { excl_vat: 1.5 };

  test("an object, a list of them, and plain JSON are each read as what they are", () => {
    const one = readBody(VERSION, validator, { object: "Price" }, price);
    assert.ok((one.value as { excl_vat: unknown }).excl_vat instanceof Decimal);
    assert.deepEqual(one.issues, []);

    const list = readBody(VERSION, validator, { object: "Price", list: true }, [price, {}, { excl_vat: "x" }]);
    assert.ok(Array.isArray(list.value) && list.value[0].excl_vat instanceof Decimal);
    assert.deepEqual(
      list.issues.map(({ path, rule }) => [path, rule]),
      [
        ["[1].excl_vat", "required"],
        ["[2].excl_vat", "type"],
      ],
    );

    // No object is named: nothing is checked, and its numbers are plain ones.
    assert.deepEqual(readBody(VERSION, validator, {}, { any: 1.5 }), { value: { any: 1.5 }, issues: [] });
  });

  test("a list that is not one is a single issue, and is not read as an object", () => {
    const { value, issues } = readBody(VERSION, validator, { object: "Price", list: true }, price);
    assert.deepEqual(issues, [{ path: "", rule: "type", message: "must be a list" }]);
    assert.equal((value as { excl_vat: unknown }).excl_vat, 1.5);
  });

  test("a body that may be one of several objects is read as the one it fits, or fits best", () => {
    const { request } = operation("chargingprofiles", "postChargingProfileResult");
    assert.ok(request?.oneOf && request.oneOf.length > 1);
    const start_date_time = "2026-10-26T10:00:00Z";
    const limits = { charging_rate_unit: "W", charging_profile_period: [{ start_period: 0, limit: 11 }] };
    const profile = { result: "ACCEPTED", profile: { start_date_time, charging_profile: limits } };
    assert.deepEqual(validateBody(validator, request, { result: "ACCEPTED" }), []);
    assert.deepEqual(validateBody(validator, request, profile), []);
    // One that fits none has the issues of the nearest only.
    assert.deepEqual(
      validateBody(validator, request, { result: "MAYBE", profile: {} }).map(({ path }) => path),
      ["result"],
    );
  });
});

describe("whose a request is", () => {
  const key = { country_code: "NL", party_id: "EMS" };

  test("an object names its owner only with both codes", () => {
    assert.deepEqual(ownerOf({ ...key, id: "1" }), key);
    for (const none of [undefined, null, "NLEMS", 1, {}, { country_code: "NL" }, { party_id: "EMS" }, { country_code: 1, party_id: "EMS" }]) {
      assert.equal(ownerOf(none), undefined, JSON.stringify(none));
    }
  });

  test("a CDR says it itself, a start and a reservation by their token, and nothing else does", () => {
    assert.deepEqual(senderOf(operation("cdrs", "postCdr"), key), key);
    for (const name of ["sendStartSession", "sendReserveNow"]) {
      const op = operation("commands", name);
      assert.deepEqual(senderOf(op, { token: key }), key, name);
      for (const body of [undefined, {}, { token: null }, key]) assert.equal(senderOf(op, body), undefined, name);
    }
    assert.equal(senderOf(operation("commands", "sendStopSession"), { token: key }), undefined);
    assert.equal(senderOf(operation("locations", "putLocation"), key), undefined);
  });

  test("an object is held to the codes and the id of its URL, in any case, where it has them", () => {
    const op = operation("locations", "putLocation");
    const params = { country_code: "NL", party_id: "CPO", location_id: "LOC1" };
    const object = { country_code: "nl", party_id: "cpo", id: "loc1" };
    assert.equal(unlikeUrl(op, params, object), undefined);
    assert.equal(unlikeUrl(op, params, {}), undefined);
    assert.equal(unlikeUrl(op, params, { ...object, party_id: "OTH" }), "party_id");
    assert.equal(unlikeUrl(op, params, { ...object, id: "LOC2" }), "id");
    assert.equal(unlikeUrl(op, params, { ...object, id: 1 }), "id");
    for (const none of [undefined, null, "LOC2"]) assert.equal(unlikeUrl(op, params, none), undefined);
  });

  test("the roles of a side decide who is on it: OTHER is on every one, and a side without roles takes anyone", () => {
    assert.deepEqual(sideRoles(VERSION, "cdrs", "sender"), ["CPO"]);
    // Payments' terminal side is a PTP's, which is no role a party can announce.
    assert.deepEqual(sideRoles("2.3.0", "payments", "sender"), []);
    assert.equal(onSide(["EMSP"], "2.3.0", "payments", "sender"), true);
    assert.equal(onSide(["EMSP"], "2.3.0", "payments", "receiver"), false);
    assert.equal(onSide(["CPO"], VERSION, "cdrs", "sender"), true);
    assert.equal(onSide(["EMSP", "NSP"], VERSION, "cdrs", "sender"), false);
    assert.equal(onSide(["OTHER"], VERSION, "cdrs", "sender"), true);
  });

  test("an identity in several roles is, on a side, the one that belongs there, and its first where none does", () => {
    const parties = (["EMSP", "CPO"] as const).map((role) => ({ country_code: "NL", party_id: "ABC", role, business_details }));
    const us = { country_code: "NL", party_id: "ABC", roles: parties.map((p) => p.role), parties };
    const party = { country_code: "NL", party_id: "ABC" };
    assert.deepEqual(asParty(us, VERSION, "cdrs", "sender"), { ...party, role: "CPO" });
    assert.deepEqual(asParty(us, VERSION, "cdrs", "receiver"), { ...party, role: "EMSP" });
    assert.deepEqual(asParty(us, VERSION, "credentials"), { ...party, role: "EMSP" });
  });
});

describe("URLs and answers", () => {
  test("a path parameter is written so that it stays one segment, and one that cannot be is refused", () => {
    assert.equal(fillPath("/{a}/{b}", { a: "x/y", b: "é ?" }, "getB"), "/x%2Fy/%C3%A9%20%3F");
    for (const b of [undefined, ""]) {
      assert.throws(() => fillPath("/{a}/{b}", { a: "1", ...(b === undefined ? {} : { b }) }, "getB"), {
        code: "missing_param",
        message: "getB: the path parameter b is missing or empty",
      });
    }
    for (const b of [".", ".."]) {
      assert.throws(() => fillPath("/{a}/{b}", { a: "1", b }, "getB"), {
        code: "invalid_param",
        message: `getB: the path parameter b cannot be ${b}: a URL cannot carry it`,
      });
    }
  });

  test("a query value is written as text", () => {
    assert.deepEqual(
      [paramText("a b"), paramText(5), paramText(true), paramText(5n), paramText({ a: 1 }), paramText(undefined)],
      ["a b", "5", "true", "5", '{"a":1}', ""],
    );
  });

  test("an envelope is read as far as it goes: what is of the wrong type is left out, null is no data, and a body that is not JSON says so", () => {
    assert.deepEqual(readEnvelope('{"status_code":1000,"status_message":"ok","data":{"a":1}}').code, 1000);
    assert.equal(readEnvelope('{"status_code":1000,"timestamp":"2026-10-26T10:00:00Z"}').timestamp, "2026-10-26T10:00:00Z");
    const nothing = { code: undefined, message: undefined, data: undefined, timestamp: undefined };
    assert.deepEqual(readEnvelope('{"status_code":"1000","status_message":5,"data":null,"timestamp":7}'), nothing);
    for (const text of ["null", "[]", "1000", '"text"']) {
      assert.deepEqual({ ...nothing, ...readEnvelope(text) }, nothing, text);
    }
    for (const text of ["", "<html>", '{"status_code":']) assert.deepEqual({ ...nothing, ...readEnvelope(text) }, { ...nothing, json: false }, text);
  });

  test("an answer succeeded with a 2xx and a code of the thousands", () => {
    const yes: [number, number][] = [
      [200, 1000],
      [201, 1000],
      [299, 1999],
    ];
    const no: [number, number | undefined][] = [
      [199, 1000],
      [300, 1000],
      [404, 1000],
      [200, 999],
      [200, 2000],
      [200, undefined],
    ];
    for (const [http, ocpi] of yes) assert.equal(succeeded(http, ocpi), true, `${http} ${ocpi}`);
    for (const [http, ocpi] of no) assert.equal(succeeded(http, ocpi), false, `${http} ${ocpi}`);
  });
});

describe("mapLimited", () => {
  test("gives the results in the order of the items, with never more than limit running at once", async () => {
    let running = 0;
    let most = 0;
    const started: number[] = [];
    const results = await mapLimited([5, 1, 4, 2, 3, 0, 6, 9, 7, 8], 3, async (n) => {
      started.push(n);
      running += 1;
      most = Math.max(most, running);
      // The later items end first: their results still come in the items' order.
      for (let i = 0; i < 10 - n; i++) await Promise.resolve();
      running -= 1;
      return n * 10;
    });
    assert.deepEqual(results, [50, 10, 40, 20, 30, 0, 60, 90, 70, 80]);
    assert.equal(most, 3);
    assert.deepEqual(started.toSorted(), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  test("an empty list gives an empty one, without a call; a limit larger than the list runs each at once", async () => {
    let calls = 0;
    assert.deepEqual(
      await mapLimited([], 8, async () => {
        calls += 1;
      }),
      [],
    );
    assert.equal(calls, 0);
    let running = 0;
    let most = 0;
    const two = await mapLimited(["a", "b"], 8, async (s) => {
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
      return s.toUpperCase();
    });
    assert.deepEqual([two, most], [["A", "B"], 2]);
  });
});

describe("withoutHidden", () => {
  test("an error whose causes go round is copied with ten causes at most, so that hiding a token in it ends", () => {
    const err = new Error("token abc123");
    err.cause = err;
    let copy = withoutHidden(err, (text) => text.replaceAll("abc123", "[token]")) as Error;
    assert.equal(copy.message, "token [token]");
    const messages: string[] = [];
    for (let i = 0; i < 20 && copy.cause instanceof Error; i++) {
      copy = copy.cause;
      messages.push(copy.message);
    }
    assert.deepEqual(messages, [...Array.from({ length: 10 }, () => "token [token]"), "more than 10 causes: the rest was left out"]);
  });
});
