// The validators setting: checks a user adds, and rules they override, on top
// of ocpikit's own validation (whose issues test/cases/ pins down). First the
// validator by itself, then a server using it in every direction.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Check, Validators } from "../src/core/validator.ts";
import { validatorFor, validatorWith } from "../src/core/versions.ts";
import type { OcpiClientConfig, Party, v230 } from "../src/index.ts";
import { Decimal, Issue, notImplemented, OcpiError, OcpikitError, v221 } from "../src/index.ts";
import type { Ocpi, Setup } from "./stand-ins.ts";
import { connected, hasCode, network, ocpi, outcomeOf, readOf, standIns, statusesOf, written } from "./stand-ins.ts";

standIns();

const at = "2026-12-21T10:00:00Z";
const earlier = "2026-12-21T09:00:00Z";
const tariff = (more: object = {}) =>
  ({
    country_code: "IN",
    party_id: "ACM",
    id: "T1",
    currency: "INR",
    elements: [{ price_components: [{ type: "ENERGY", price: 18, step_size: 1 }] }],
    last_updated: at,
    ...more,
  }) as unknown as v221.Tariff;
const location = (more: object = {}) => ({
  country_code: "IN",
  party_id: "ACM",
  id: "L1",
  publish: true,
  address: "MG Road 1",
  city: "Pune",
  country: "IND",
  coordinates: { latitude: "18.520430", longitude: "73.856743" },
  time_zone: "Asia/Kolkata",
  last_updated: at,
  ...more,
});
const evse = (uid: string, more: object = {}) => ({
  uid,
  status: "AVAILABLE",
  connectors: [{ id: "1", standard: "IEC_62196_T2", format: "SOCKET", power_type: "AC_3_PHASE", max_voltage: 230, max_amperage: 32, last_updated: at }],
  last_updated: at,
  ...more,
});
const token = (more: object = {}) =>
  ({
    country_code: "NL",
    party_id: "EMS",
    uid: "T1",
    type: "RFID",
    contract_id: "NL-EMS-C1",
    issuer: "Example",
    valid: true,
    whitelist: "ALWAYS",
    last_updated: at,
    ...more,
  }) as unknown as v221.Token;

/** The issues of an OCPI 2.2.1 object, each as path and rule, under these validators. */
const issuesOf = (validators: v221.Validators, object: string, value: unknown): string[] =>
  validatorWith("2.2.1", validators as Validators)
    .validate(object, value)
    .map((i: Issue) => `${i.path} ${i.rule}`);

describe("a check of your own", () => {
  test("gets the whole object, typed and with its numbers exact, and says which path is wrong", () => {
    let price: unknown;
    const validators: v221.Validators = {
      Tariff: {
        too_expensive(t) {
          price = t.elements[0]?.price_components[0]?.price;
          return Issue.of("elements[0].price_components[0].price", "is too high");
        },
      },
    };
    assert.deepEqual(
      issuesOf(validators, "Tariff", tariff({ elements: [{ price_components: [{ type: "ENERGY", price: Decimal.of("18.500"), step_size: 1 }] }] })),
      ["elements[0].price_components[0].price too_expensive"],
    );
    assert.ok(price instanceof Decimal);
    assert.equal(String(price), "18.500");
  });

  test("returns nothing, an issue, or a list of them", () => {
    const answers: [ReturnType<Check<v221.Tariff>>, string[]][] = [
      [undefined, []],
      // null is nothing, as undefined is.
      [null as never, []],
      [[], []],
      [Issue.of("", "is odd"), [" mine"]],
      [Issue.of("currency", "is odd"), ["currency mine"]],
      [
        [Issue.of("id", "is odd"), Issue.of("currency", "is odd")],
        ["currency mine", "id mine"],
      ],
    ];
    for (const [answer, issues] of answers) assert.deepEqual(issuesOf({ Tariff: { mine: () => answer } }, "Tariff", tariff()), issues);
  });

  test("gives an issue its path and message; ocpikit adds the rule's name and where the object is, and leaves what was returned alone", () => {
    const given = Issue.of("status", "is not one we sell");
    assert.deepEqual(given, { path: "status", rule: "", message: "is not one we sell" });
    const validator = validatorWith("2.2.1", { EVSE: { mine: () => given } });
    assert.deepEqual(validator.validate("Location", location({ evses: [evse("E1")] })), [
      { path: "evses[0].status", rule: "mine", message: "is not one we sell" },
    ]);
    assert.equal(given.path, "status");
  });

  test("runs for the object wherever it is, with paths from where validation began", () => {
    const seen: string[] = [];
    const validators: v221.Validators = {
      EVSE: {
        mine(e) {
          seen.push(e.uid);
          return e.uid === "E2" ? Issue.of("status", "is wrong") : undefined;
        },
      },
      Connector: { mine: () => Issue.of("", "is wrong") },
    };
    assert.deepEqual(issuesOf(validators, "Location", location({ evses: [evse("E1"), evse("E2")] })), [
      "evses[0].connectors[0] mine",
      "evses[1].connectors[0] mine",
      "evses[1].status mine",
    ]);
    assert.deepEqual(issuesOf(validators, "EVSE", evse("E2")), ["connectors[0] mine", "status mine"]);
    assert.deepEqual(seen, ["E1", "E2", "E2"]);
  });

  test("waits until nothing in its own object has an issue, and is not kept waiting by the objects around it", () => {
    const seen: string[] = [];
    const see = (name: string) => () => {
      seen.push(name);
      return undefined;
    };
    const validators: v221.Validators = { Location: { mine: see("Location") }, EVSE: { mine: (e) => see(e.uid)() }, Connector: { mine: see("Connector") } };
    issuesOf(validators, "Location", location({ evses: [evse("E1", { status: "nope" }), evse("E2")] }));
    assert.deepEqual(seen, ["Connector", "E2", "Connector"]);
    // A field OCPI does not define is no issue, so it does not stop it.
    seen.length = 0;
    issuesOf(validators, "Location", location({ extra: 1 }));
    assert.deepEqual(seen, ["Location"]);
  });

  test("gets a copy of its own, so it cannot change what is sent or kept, nor what another check sees", () => {
    const given = tariff();
    issuesOf(
      {
        Tariff: {
          mine(t) {
            t.elements.length = 0;
            return undefined;
          },
        },
      },
      "Tariff",
      given,
    );
    assert.equal(given.elements.length, 1);
    const seen: number[] = [];
    const check = (l: unknown) => void seen.push((l as { directions: unknown[] }).directions.splice(0).length);
    const validator = validatorWith("2.2.1", { Location: { first: check, second: check } } as unknown as Validators);
    validator.validate("Location", location({ directions: [{ language: "en", text: "left" }] }));
    assert.deepEqual(seen, [1, 1]);
  });

  test("runs on a value that is an instance of a class, as it is sent", () => {
    class Mine {
      constructor(from: object) {
        Object.assign(this, from);
      }
    }
    assert.deepEqual(issuesOf({ Tariff: { mine: () => Issue.of("id", "is wrong") } }, "Tariff", new Mine(tariff())), ["id mine"]);
  });
});

describe("overriding a rule", () => {
  const unknown = tariff({ currency: "XYZ" });

  test("of a field: off, or a check of your own in its place", () => {
    assert.deepEqual(issuesOf({}, "Tariff", unknown), ["currency unknown_code"]);
    assert.deepEqual(issuesOf({ Tariff: { unknown_code: false } }, "Tariff", unknown), []);
    const only = (t: v221.Tariff) => (["INR", "XYZ"].includes(t.currency) ? undefined : Issue.of("currency", "is not one we use"));
    assert.deepEqual(issuesOf({ Tariff: { unknown_code: only } }, "Tariff", unknown), []);
    assert.deepEqual(issuesOf({ Tariff: { unknown_code: only } }, "Tariff", tariff({ currency: "EUR" })), ["currency unknown_code"]);
    // Other objects and other rules stay as they are.
    assert.deepEqual(issuesOf({ Tariff: { unknown_code: false } }, "Location", location({ country: "XXX" })), ["country unknown_code"]);
    assert.deepEqual(issuesOf({ Tariff: { unknown_code: false } }, "Tariff", tariff({ currency: "XYZ", id: "x".repeat(37) })), ["id max_length"]);
  });

  test("of ocpikit's logic, the same two ways", () => {
    const back = tariff({ start_date_time: at, end_date_time: earlier });
    assert.deepEqual(issuesOf({}, "Tariff", back), ["end_date_time end_before_start"]);
    assert.deepEqual(issuesOf({ Tariff: { end_before_start: false } }, "Tariff", back), []);
    assert.deepEqual(issuesOf({ Tariff: { end_before_start: () => Issue.of("id", "is wrong") } }, "Tariff", back), ["id end_before_start"]);
    assert.deepEqual(issuesOf({ CDR: { end_before_start: false } }, "Tariff", back), ["end_date_time end_before_start"]);
  });

  test("counts for the objects inside too", () => {
    const broken = location({ country: "XXX", evses: [evse("E1", { status: "nope", connectors: [{ ...evse("E1").connectors[0], format: "nope" }] })] });
    assert.deepEqual(issuesOf({ Location: { enum: false } }, "Location", broken), ["country unknown_code"]);
    assert.deepEqual(issuesOf({ Connector: { enum: false } }, "Location", broken), ["country unknown_code", "evses[0].status enum"]);
    // A path that only starts like the object's is not inside it.
    const eleven = location({ evses: Array.from({ length: 11 }, (_, i) => evse(`E${i}`, i === 10 ? { status: "nope" } : {})) });
    assert.deepEqual(issuesOf({ Connector: { enum: false } }, "Location", eleven), ["evses[10].status enum"]);
  });

  test("counts for a PATCH, whose fields are the object's; a check needs the whole object, so it does not run on one", () => {
    const validators: v221.Validators = {
      Location: { max_length: false, mine: () => Issue.of("id", "is wrong") },
      Hours: { mine: () => Issue.of("", "is wrong") },
    };
    assert.deepEqual(issuesOf(validators, "LocationPatch", { city: "x".repeat(46), last_updated: at }), []);
    // An object the PATCH carries whole is checked.
    assert.deepEqual(issuesOf(validators, "LocationPatch", { opening_times: { twentyfourseven: true }, last_updated: at }), ["opening_times mine"]);
  });

  test("of what an object must have never breaks ocpikit's own logic, which waits for its fields", () => {
    const off = { required: false, type: false, format: false } as const;
    assert.deepEqual(issuesOf({ Hours: off, CDR: off }, "Hours", {}), []);
    assert.deepEqual(issuesOf({ Hours: off }, "Hours", { twentyfourseven: "yes", regular_hours: 5 }), []);
    assert.deepEqual(issuesOf({ Tariff: off }, "Tariff", tariff({ start_date_time: 5, end_date_time: "x" })), []);
  });

  test("changes nothing for another server, nor for v221.validate", () => {
    issuesOf({ Tariff: { unknown_code: false, mine: () => Issue.of("id", "is wrong") } }, "Tariff", unknown);
    assert.deepEqual(
      v221.validate("Tariff", unknown).map((i) => i.rule),
      ["unknown_code"],
    );
    assert.deepEqual(validatorFor("2.2.1").validate("Tariff", tariff()), []);
  });
});

test("a value with a hundred thousand wrong entries, or a field name full of dots, is not slow because of it", () => {
  const hours = {
    twentyfourseven: true,
    regular_hours: Array.from({ length: 20_000 }, () => ({ weekday: 9, period_begin: "10:00", period_end: "09:00" })),
    [".".repeat(500_000)]: 1,
  };
  const time = (validators: v221.Validators): number => {
    const start = performance.now();
    issuesOf(validators, "Hours", hours);
    return performance.now() - start;
  };
  time({});
  const plain = time({});
  assert.ok(time({ Hours: { maximum: false } }) < plain * 5 + 500);
});

describe("the validators setting", () => {
  const us: Party = { country_code: "NL", party_id: "EMS", role: "EMSP", business_details: { name: "Example" } };
  const acme: Party = { role: "CPO", country_code: "IN", party_id: "ACM" };
  const endpoints = [
    { identifier: "tokens", role: "RECEIVER", url: "https://acme.test/tokens" },
    { identifier: "tariffs", role: "SENDER", url: "https://acme.test/tariffs" },
  ] as const;
  const validators: v221.Validators = {
    Tariff: {
      unknown_code: false,
      too_expensive: (t) =>
        t.elements.some((e) => e.price_components.some((p) => Number(p.price) > 50)) ? Issue.of("elements", "are too expensive") : undefined,
    },
    Token: { group_missing: (t) => (t.group_id ? undefined : Issue.of("group_id", "is required here")) },
  };
  const dear = { elements: [{ price_components: [{ type: "ENERGY", price: 90, step_size: 1 }] }] };
  let got: { id: string; issues: Issue[] }[] = [];
  const serverWith = (more: Partial<Setup<"2.2.1">> = {}) => {
    got = [];
    return ocpi({
      baseUrl: "https://emsp.test/ocpi",
      ocpiVersion: "2.2.1",
      identities: [us],
      registry: connected("acme", us, [acme], { endpoints: [...endpoints] }),
      retry: { attempts: 1 },
      validators,
      handlers: {
        tariffs: {
          receiver: {
            getTariff() {
              throw OcpiError.notFound();
            },
            putTariff(req, t) {
              got.push({ id: t.id, issues: req.issues });
            },
            deleteTariff() {},
          },
        },
        tokens: { sender: { listTokens: () => ({ items: [token()], total: 1 }), authorizeToken: notImplemented } },
      },
      ...more,
    });
  };
  const headers = { Authorization: "Token from-acme" };
  const put = (server: Ocpi<"2.2.1">, body: object) =>
    server.fetch(new Request("https://emsp.test/ocpi/2.2.1/tariffs/IN/ACM/T1", { method: "PUT", headers, body: JSON.stringify(body) }));
  const mine = { path: "elements", rule: "too_expensive", message: "are too expensive" };

  test("refuse a request, or add to req.issues when blockInvalidRequests is off", async () => {
    assert.deepEqual(await statusesOf(put(serverWith({ blockInvalidRequests: false }), tariff({ ...dear, currency: "XYZ" }))), [200, 1000]);
    assert.deepEqual(got, [{ id: "T1", issues: [mine] }]);
    const refused = await put(serverWith(), tariff(dear));
    assert.equal(refused.status, 200);
    assert.match(await refused.text(), /"status_code":2001,"status_message":"elements: are too expensive"/);
    assert.deepEqual(got, []);
    assert.deepEqual(await statusesOf(put(serverWith(), tariff({ currency: "XYZ" }))), [200, 1000]);
  });

  test("stop a call and a handler's answer, or let them go when blockInvalidRequests and blockInvalidResponses are off", async () => {
    let sent = 0;
    network(() => {
      sent++;
      return Response.json({ status_code: 1000, timestamp: at });
    });
    const push = (server: Ocpi<"2.2.1">) => server.party(acme).tokens.putToken(token());
    const list = (server: Ocpi<"2.2.1">) => server.fetch(new Request("https://emsp.test/ocpi/2.2.1/tokens", { headers }));
    await assert.rejects(
      push(serverWith()),
      (err: unknown) =>
        hasCode("invalid_object")(err) && err.issues[0]?.rule === "group_missing" && err.message === "Token is not valid: group_id: is required here",
    );
    assert.equal(sent, 0);
    assert.deepEqual(await statusesOf(list(serverWith())), [200, 3000]);
    await readOf(push(serverWith({ blockInvalidRequests: false })));
    assert.equal(sent, 1);
    assert.deepEqual(await statusesOf(list(serverWith({ blockInvalidResponses: false }))), [200, 1000]);
  });

  test("go for a list, one object at a time", async () => {
    network(() => Response.json({ status_code: 1000, timestamp: at, data: [tariff(), tariff({ id: "T2", ...dear })] }, { headers: { "X-Total-Count": "2" } }));
    const read = async (server: Ocpi<"2.2.1">) => {
      const { data, page, issues } = await outcomeOf(server.party(acme).tariffs.listTariffs(), "invalid");
      // The issue is the second object's, at its own path.
      assert.deepEqual(
        issues.map((i) => `${i.item} ${i.path} ${i.rule}`),
        ["1 elements too_expensive"],
      );
      return [data.map((t) => String(t.id)), page.rejected.map((r) => [r.item.id, ...r.issues.map((i) => `${i.path} ${i.rule}`)])];
    };
    const server = serverWith();
    const flagged: string[] = [];
    server.client.on("object.flagged", (e) => void flagged.push(...e.issues.map((i) => `${i.path} ${i.rule}`)));
    assert.deepEqual(await read(server), [["T1", "T2"], []]);
    assert.deepEqual(flagged, ["[1].elements too_expensive"]);
  });

  test("one that is async is refused as any other wrong answer, and its failure ends nothing", async () => {
    const unhandled: unknown[] = [];
    const note = (err: unknown): void => void unhandled.push(err);
    process.on("unhandledRejection", note);
    try {
      const server = serverWith({ validators: { Token: { mine: (() => Promise.reject(new Error("the database is down"))) as never } } });
      const put = server.party(acme).tokens.putToken(token());
      await assert.rejects(put, (err: unknown) => err instanceof OcpikitError && err.code === "validator_failed");
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  test("one that fails, or answers something else, is an error with a code that names it, and the platform is told nothing of it", async () => {
    const failing = (check: () => unknown) =>
      serverWith({ validators: { Tariff: { mine: check as () => undefined }, Token: { mine: check as () => undefined } } });
    const throwing = () => {
      throw new Error("no price list");
    };
    const res = await put(failing(throwing), tariff());
    assert.deepEqual(await statusesOf(res), [200, 3000]);
    assert.doesNotMatch(await res.text(), /price list|validators/);
    assert.deepEqual(written.error, ["ocpikit: handler failed"]);

    let sent = 0;
    network(() => {
      sent++;
      return Response.json({ status_code: 1000, timestamp: at });
    });
    const push = (check: () => unknown) => failing(check).party(acme).tokens.putToken(token());
    const refused = (message: RegExp) => (err: unknown) => err instanceof OcpikitError && err.code === "validator_failed" && message.test(err.message);
    await assert.rejects(push(throwing), refused(/^config\.validators\.Token\.mine failed: no price list$/));
    for (const answer of [true, 5, "uid", {}, { path: "uid" }, { message: "is wrong" }, [Issue.of("uid", "is wrong"), undefined], Promise.resolve([])]) {
      await assert.rejects(
        push(() => answer),
        refused(/^config\.validators\.Token\.mine must return an issue/),
      );
    }
    assert.equal(sent, 0);
  });

  test("are checked when the client is created", () => {
    const refused: [unknown, RegExp][] = [
      [5, /config\.validators must be object/],
      [{ Tarif: {} }, /config\.validators\.Tarif: OCPI 2\.2\.1 has no object Tarif/],
      [{ Currency: {} }, /has no object Currency/],
      [{ Booking: {} }, /OCPI 2\.2\.1 has no object Booking/],
      [{ LocationPatch: {} }, /config\.validators\.LocationPatch: give them for Location/],
      [{ Credentials: {} }, /config\.validators\.Credentials: ocpikit always validates this object itself/],
      [{ ClientInfo: {} }, /ocpikit always validates this object itself/],
      [{ Tariff: () => undefined }, /config\.validators\.Tariff must be object/],
      [{ Tariff: { mine: true } }, /config\.validators\.Tariff\.mine must be a function or false/],
      [{ Tariff: { unknown_code: "warning" } }, /config\.validators\.Tariff\.unknown_code must be a function or false/],
      [{ Tariff: { end_before_strat: false } }, /config\.validators\.Tariff: no rule end_before_strat to turn off/],
      [{ Token: { end_before_start: false } }, /config\.validators\.Token: no rule end_before_start to turn off/],
    ];
    for (const [given, message] of refused) {
      assert.throws(
        () => serverWith({ validators: given as v221.Validators }),
        (err: unknown) => hasCode("invalid_config")(err) && message.test(err.message),
        JSON.stringify(given),
      );
    }
    assert.doesNotThrow(() => serverWith({ validators: undefined }));
    assert.doesNotThrow(() => serverWith({ validators: { Tariff: {}, Hours: { hours_missing: false } } }));
  });

  test("never change what a handshake accepts", async () => {
    // BusinessDetails stands in Credentials too: there it is validated as ocpikit does.
    const server = serverWith({ validators: { BusinessDetails: { mine: () => Issue.of("name", "is wrong"), required: false } } });
    const credentials = (business_details: object) =>
      server.fetch(
        new Request("https://emsp.test/ocpi/2.2.1/credentials", {
          method: "PUT",
          headers,
          body: JSON.stringify({ token: "t", url: "https://acme.test/versions", roles: [{ ...acme, business_details }] }),
        }),
      );
    const refused = await credentials({});
    assert.match(await refused.text(), /business_details\.name: is required/);
    network(() => new Response("", { status: 500 }));
    assert.doesNotMatch(await (await credentials({ name: "Acme" })).text(), /mine/);
  });
});

test("validators are typed by the version's objects", () => {
  const typed: OcpiClientConfig<"2.3.0">["validators"] = {
    Booking: { mine: (b) => (b.country_code === "IN" ? Issue.of("country_code", "is not ours") : undefined) },
    Tariff: { mine: () => undefined, unknown_code: false, end_before_start: false },
  };
  const same: v230.Validators = typed ?? {};
  // @ts-expect-error OCPI 2.2.1 has no bookings
  const booking: v221.Validators = { Booking: {} };
  // @ts-expect-error a PATCH's fields are its object's
  const patch: v221.Validators = { LocationPatch: {} };
  // @ts-expect-error ocpikit validates these itself
  const credentials: v221.Validators = { Credentials: {} };
  // @ts-expect-error a currency is not an object
  const currency: v221.Validators = { Currency: {} };
  // @ts-expect-error a CDR has no price_total
  const field: v221.Validators = { CDR: { mine: (cdr) => (cdr.price_total ? Issue.of("id", "is wrong") : undefined) } };
  // @ts-expect-error a path alone is not an issue
  const answer: v221.Validators = { Session: { mine: () => "id" } };
  // @ts-expect-error a rule is turned off, not weighed
  const severity: v221.Validators = { Token: { enum: "warning" } };
  void [same, booking, patch, credentials, currency, field, answer, severity];
});

describe("an object with many issues", () => {
  const many = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i));

  test("is not looked into once it has 100, so a body of broken entries does not keep the server busy", () => {
    // Three fields are missing from each: the 34th EVSE is the one that passes 100.
    const value = location({ evses: many(200_000, (i) => ({ uid: `E${i}` })) });
    const found = validatorFor("2.2.1").validate("Location", value);
    assert.equal(found.length, 100);
    assert.equal(new Set(found.map((i) => i.path.split(".")[0])).size, 34);
    // The location, its coordinates and 34 EVSEs: nothing after them was looked at.
    assert.equal(validatorFor("2.2.1").fields("Location", value, () => true).objects.length, 36);
  });

  test("a list of values stops too", () => {
    const found = validatorFor("2.2.1").validate("EVSE", evse("E1", { capabilities: many(1000, () => "FLYING") }));
    assert.equal(found.length, 100);
    assert.ok(found.every((i) => /^capabilities\[\d\d?\]$/.test(i.path)));
  });

  test("a rule turned off does not count, so the search goes on past what it would have found", () => {
    const evses = many(500, (i) => evse(`E${i}`, i === 499 ? { last_updated: undefined } : { status: "CLOSED" }));
    assert.deepEqual(issuesOf({ EVSE: { enum: false } }, "Location", location({ evses })), ["evses[499].last_updated required"]);
  });

  test("your own checks stop at 100 as well, also one that finds many at once", () => {
    let calls = 0;
    const value = location({ evses: many(500, (i) => evse(`E${i}`)) });
    const one = { EVSE: { ours: () => Issue.of("uid", `is refused, call ${++calls}`) } };
    assert.equal(validatorWith("2.2.1", one).validate("Location", value).length, 100);
    assert.equal(calls, 100);
    const all = { Location: { ours: () => many(500_000, (i) => Issue.of(`evses[${i}]`, "is refused")) } };
    assert.equal(validatorWith("2.2.1", all).validate("Location", value).length, 100);
  });
});

test("a rule turned off in OCPI 2.3.0 is off there too, such as an enum that OCPI leaves open", () => {
  const plug = (standard: string) => ({ ...evse("E1").connectors[0], standard });
  const off: v230.Validators = { Connector: { enum: false } };
  assert.deepEqual(validatorWith("2.3.0", off as Validators).validate("Connector", plug("ACME_PLUG")), []);
});
