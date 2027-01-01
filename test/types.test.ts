import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ClientResult, Issue, ListPage, UrlString } from "../src/index.ts";
import { CiString, DateTime, Decimal, v221, v230 } from "../src/index.ts";

describe("Decimal", () => {
  test("keeps its exact text through reading and writing, also digits a float would round", () => {
    const { value, issues } = v221.decode("Price", '{"excl_vat":18.000,"incl_vat":21.7800}');
    assert.deepEqual(issues, []);
    assert.ok(value.excl_vat instanceof Decimal);
    assert.equal(value.excl_vat.toString(), "18.000");
    assert.equal(JSON.stringify(value), '{"excl_vat":18.000,"incl_vat":21.7800}');
    const { value: long } = v230.decode("Price", '{"before_taxes":0.1000000000000000055511151231257827}');
    assert.equal(JSON.stringify(long), '{"before_taxes":0.1000000000000000055511151231257827}');
  });

  test("one is equal only to one with the same text, for whatever compares objects", () => {
    assert.deepEqual(Decimal.of("18.00"), Decimal.of("18.00"));
    assert.notDeepStrictEqual({ total: Decimal.of("18.00") }, { total: Decimal.of("9999.99") });
  });

  test("refuses text that is not a JSON number", () => {
    assert.throws(() => Decimal.of("1,5"), RangeError);
    assert.equal(Decimal.of(18).toString(), "18");
  });

  test("a number too large to hold is not a number: 1e999 is an issue, where a whole number is read and where a Decimal is", () => {
    const connector = (voltage: string) =>
      `{"id":"1","standard":"IEC_62196_T2","format":"SOCKET","power_type":"AC_3_PHASE","max_voltage":${voltage},"max_amperage":16,"last_updated":"2026-10-26T10:00:00Z"}`;
    const rules = (issues: { path: string; rule: string }[]) => issues.map((i) => `${i.path} ${i.rule}`);
    assert.deepEqual(rules(v221.decode("Connector", connector("1e999")).issues), ["max_voltage type"]);
    assert.deepEqual(rules(v221.decode("CdrDimension", '{"type":"ENERGY","volume":1e999}').issues), ["volume type"]);
    // A large number that can be held is one.
    assert.deepEqual(v221.decode("CdrDimension", '{"type":"ENERGY","volume":1e308}').issues, []);
  });

  test("a number on its own is read as a Decimal too", () => {
    const { value } = v221.decode("Decimal", "18.000");
    assert.ok(value instanceof Decimal);
    assert.equal(value.toString(), "18.000");
  });
});

describe("integers", () => {
  test("become plain numbers", () => {
    const { value } = v221.decode(
      "Connector",
      '{"id":"1","standard":"IEC_62196_T2","format":"SOCKET","power_type":"AC_3_PHASE","max_voltage":230,"max_amperage":16,"last_updated":"2026-10-26T10:00:00Z"}',
    );
    assert.equal(value.max_voltage, 230);
  });
});

describe("DateTime", () => {
  test("is written in UTC with Z", () => {
    assert.equal(DateTime.from(new Date(Date.UTC(2026, 9, 26, 10, 0, 0))), "2026-10-26T10:00:00.000Z");
  });

  test("reads a missing Z as UTC", () => {
    assert.equal(DateTime.toDate("2026-10-26T10:00:00").toISOString(), "2026-10-26T10:00:00.000Z");
  });
});

describe("CiString", () => {
  test("compares without regard to case", () => {
    assert.ok(CiString.equals("nl", "NL"));
    assert.ok(!CiString.equals("NL", "BE"));
  });
});

describe("decode", () => {
  test("returns the value even when issues are found", () => {
    const { value, issues } = v221.decode("GeoLocation", '{"latitude":"51.04","longitude":"3.729944"}');
    assert.equal(value.latitude, "51.04");
    assert.deepEqual(issues, [{ path: "latitude", rule: "pattern", message: "must match ^-?[0-9]{1,2}\\.[0-9]{5,7}$", value: "51.04" }]);
  });

  test("checks values built in code", () => {
    const issues = v230.validate("Price", { before_taxes: Decimal.of("10.00"), taxes: [{ name: "GST", amount: 1.8 }] });
    assert.deepEqual(issues, []);
  });

  test("keeps a field OCPI does not define, and says nothing of it", () => {
    const { value, issues } = v221.decode("GeoLocation", '{"latitude":"51.04500","longitude":"3.72994","ours":1}');
    assert.deepEqual([(value as { ours?: unknown }).ours, issues], [1, []]);
  });

  test("a missing or wrong value gives issues, never an exception", () => {
    assert.deepEqual(v221.validate("Tariff", undefined), [{ path: "", rule: "type", message: "must be an object" }]);
    const wrong = v221.decode("PriceComponent", '{"type":"ENERGY","price":"abc","step_size":1}');
    assert.ok(wrong.issues.some((i) => i.path === "price" && i.rule === "type"));
  });

  test("a __proto__ key is a field like any other, not the object's prototype", () => {
    const { value, issues } = v221.decode("GeoLocation", '{"latitude":"1.00000","longitude":"2.00000","__proto__":{"country_code":"DE"}}');
    assert.equal(Object.getPrototypeOf(value), Object.prototype);
    assert.ok(Object.hasOwn(value, "__proto__"));
    assert.equal((value as { country_code?: string }).country_code, undefined);
    assert.deepEqual(issues, []);
  });
});

describe("an object changed in part", () => {
  const at = (second: string) => `2026-12-22T10:00:${second}Z`;
  const period = (second: string) => ({ start_date_time: at(second), dimensions: [{ type: "ENERGY", volume: 1.5 }] });
  const connector = (id: string, second = "00") => ({
    id,
    standard: "IEC_62196_T2",
    format: "SOCKET",
    power_type: "AC_3_PHASE",
    max_voltage: 400,
    max_amperage: 32,
    last_updated: at(second),
  });
  const evse = (uid: string, second = "00") => ({ uid, status: "AVAILABLE", connectors: [connector("1"), connector("2")], last_updated: at(second) });
  const read = <K extends keyof v221.Objects & string>(object: K, value: unknown): v221.Objects[K] => {
    const { value: decoded, issues } = v221.decode(object, JSON.stringify(value));
    assert.deepEqual(issues, []);
    return decoded;
  };
  const session = read("Session", {
    country_code: "IN",
    party_id: "ACM",
    id: "S1",
    start_date_time: at("00"),
    kwh: 1.5,
    cdr_token: { country_code: "NL", party_id: "EMS", uid: "T1", type: "RFID", contract_id: "NL-EMS-C00000001-A" },
    auth_method: "COMMAND",
    location_id: "L1",
    evse_uid: "E1",
    connector_id: "1",
    currency: "INR",
    charging_periods: [period("01"), period("02")],
    status: "ACTIVE",
    last_updated: at("02"),
  });
  const location = read("Location", {
    country_code: "IN",
    party_id: "ACM",
    id: "L1",
    publish: true,
    name: "Depot",
    address: "1 Road",
    city: "Pune",
    country: "IND",
    coordinates: { latitude: "18.520430", longitude: "73.856743" },
    evses: [evse("E1"), evse("E2")],
    time_zone: "Asia/Kolkata",
    last_updated: at("00"),
  });

  test("a PATCH replaces the fields it carries and leaves the others", () => {
    const patched = v221.patch(
      "Location",
      location,
      read("LocationPatch", { name: "Yard", coordinates: { latitude: "18.600000", longitude: "73.900000" }, last_updated: at("30") }),
    );
    assert.deepEqual([patched.name, patched.city, patched.coordinates.latitude, patched.last_updated], ["Yard", "Pune", "18.600000", at("30")]);
    assert.equal(patched.evses?.length, 2);
    // The object given is not changed, and what a PATCH leaves undefined is left out.
    assert.equal(location.name, "Depot");
    assert.equal(v221.patch("Location", location, { name: undefined, last_updated: DateTime.of(at("31")) }).name, "Depot");
    assert.deepEqual(v221.validate("Location", patched), []);
  });

  test("a PATCH makes an optional field empty with null, which a required one cannot be", () => {
    const fields = read("LocationPatch", { name: null, evses: null, x_ours: null, last_updated: at("30") });
    assert.deepEqual([fields.name, fields.evses], [null, null]);
    const patched = v221.patch("Location", location, fields);
    assert.deepEqual([Object.hasOwn(patched, "name"), Object.hasOwn(patched, "evses"), patched.city], [false, false, "Pune"]);
    assert.deepEqual(v221.validate("Location", patched), []);
    // OCPI requires a location's city, and the PATCH's own last_updated.
    const wrong = v221.decode("LocationPatch", JSON.stringify({ city: null, last_updated: null }));
    assert.deepEqual(
      wrong.issues.map((i) => `${i.path} ${i.rule}`),
      ["city type", "last_updated required"],
    );
    assert.equal(v221.patch("Location", location, wrong.value).city, "Pune");
    // null in a session's list of periods is no periods to add, and an object inside a PATCH is a whole one.
    const session2 = v221.patch("Session", session, read("SessionPatch", { charging_periods: null, last_updated: at("30") }));
    assert.equal(session2.charging_periods?.length, 2);
    const { operator } = read("LocationPatch", { operator: { name: "Example", website: null }, last_updated: at("30") });
    assert.deepEqual(operator, { name: "Example" });
    // Outside a PATCH, null is a field left out.
    assert.ok(!Object.hasOwn(v221.decode("Location", JSON.stringify({ ...location, name: null })).value, "name"));
  });

  test("a Session PATCH adds its charging periods to those the session has, as OCPI says", () => {
    const more = v221.patch("Session", session, read("SessionPatch", { kwh: 3.5, charging_periods: [period("03")], last_updated: at("03") }));
    assert.deepEqual(
      more.charging_periods?.map((p) => p.start_date_time),
      [at("01"), at("02"), at("03")],
    );
    assert.equal(String(more.kwh), "3.5");
    // Without the list, or with an empty one, the periods stay as they are.
    const same = v221.patch("Session", more, read("SessionPatch", { status: "COMPLETED", last_updated: at("04") }));
    assert.deepEqual([same.charging_periods?.length, same.status], [3, "COMPLETED"]);
    assert.equal(v221.patch("Session", more, { charging_periods: [], last_updated: DateTime.of(at("05")) }).charging_periods?.length, 3);
    // A session that had none gets the first.
    const { charging_periods: _, ...bare } = session;
    assert.equal(v221.patch("Session", bare, read("SessionPatch", { charging_periods: [period("06")], last_updated: at("06") })).charging_periods?.length, 1);
    assert.equal(session.charging_periods?.length, 2);
    // OCPI 2.3.0 has the same rule. Every other list is replaced: a location's EVSEs.
    assert.equal(v230.patch("Session", { charging_periods: [1] } as never, { charging_periods: [2] } as never).charging_periods?.length, 2);
    assert.equal(v221.patch("Location", location, { evses: [], last_updated: DateTime.of(at("07")) }).evses?.length, 0);
  });

  test("a __proto__ field in a PATCH stays a field: it does not become what the object inherits from", () => {
    const fields = v221.decode("SessionPatch", '{"__proto__":{"authorization_reference":"EVIL"},"kwh":2.5}').value;
    const patched = v221.patch("Session", session, fields);
    assert.equal(Object.getPrototypeOf(patched), Object.prototype);
    assert.equal(patched.authorization_reference, undefined);
    assert.ok(Object.hasOwn(patched, "__proto__"));
    assert.equal(String(patched.kwh), "2.5");
  });

  test("types: only an object OCPI has a PATCH for can be patched: the compiler refuses the others", () => {
    // @ts-expect-error a CDR is never patched
    void (() => v221.patch("CDR", {}, {}));
  });

  test("an EVSE put into a location takes the place of the one with its uid, and moves the location's last_updated", () => {
    const put = v221.withEvse(location, read("EVSE", { ...evse("e1", "10"), status: "CHARGING" }));
    // Uids are compared the way OCPI does, without regard to case.
    assert.deepEqual(
      put.evses?.map((e) => `${e.uid} ${e.status}`),
      ["e1 CHARGING", "E2 AVAILABLE"],
    );
    assert.equal(put.last_updated, at("10"));
    const added = v221.withEvse(put, read("EVSE", evse("E3", "11")));
    assert.deepEqual([added.evses?.length, added.last_updated], [3, at("11")]);
    // A change that arrives after a later one is put in, and the location still says when it last changed.
    assert.equal(v221.withEvse(added, read("EVSE", evse("E2", "05"))).last_updated, at("11"));
    // A location that had no EVSEs gets its first, and the one given is not changed.
    const { evses: _, ...rest } = location;
    const bare: v221.Location = rest;
    assert.equal(v221.withEvse(bare, read("EVSE", evse("E1"))).evses?.length, 1);
    assert.deepEqual([location.evses?.[0]?.status, location.last_updated], ["AVAILABLE", at("00")]);
  });

  test("a connector put into an EVSE moves the last_updated of the EVSE and, with withEvse, of the location", () => {
    const [first] = location.evses ?? [];
    assert.ok(first);
    const changed = v221.withConnector(first, read("Connector", { ...connector("2", "20"), max_amperage: 16 }));
    assert.deepEqual(
      changed.connectors.map((c) => `${c.id} ${c.max_amperage}`),
      ["1 32", "2 16"],
    );
    assert.equal(changed.last_updated, at("20"));
    assert.equal(v221.withConnector(first, read("Connector", connector("3", "21"))).connectors.length, 3);
    assert.equal(v221.withConnector(changed, read("Connector", connector("1", "05"))).last_updated, at("20"));
    // A PATCH of a connector, all the way up: the fields, then the EVSE, then the location.
    const [, second] = first.connectors;
    assert.ok(second);
    const fields = read("ConnectorPatch", { tariff_ids: ["DC-FAST"], last_updated: at("25") });
    const whole = v221.withEvse(location, v221.withConnector(first, v221.patch("Connector", second, fields)));
    assert.deepEqual([whole.last_updated, whole.evses?.[0]?.last_updated, whole.evses?.[0]?.connectors[1]?.tariff_ids], [at("25"), at("25"), ["DC-FAST"]]);
    assert.deepEqual(v221.validate("Location", whole), []);
  });

  test("OCPI 2.3.0: a calendar put into a booking location moves the last_updated of the location", () => {
    const calendar = (id: string, second: string) => ({
      id,
      begin_from: at("00"),
      end_before: at("59"),
      timeslot_increment: 15,
      available_timeslots: [],
      last_updated: at(second),
    });
    const read = <K extends keyof v230.Objects>(object: K, value: unknown) => v230.decode(object, JSON.stringify(value)).value;
    const bookable = read("BookingLocation", {
      country_code: "IN",
      party_id: "ACM",
      id: "B1",
      location_id: "L1",
      calendars: [calendar("C1", "00"), calendar("C2", "00")],
      last_updated: at("00"),
    });
    const fields = read("CalendarPatch", { timeslot_increment: 30, last_updated: at("20") });
    const [first] = bookable.calendars ?? [];
    assert.ok(first);
    const changed = v230.withCalendar(bookable, v230.patch("Calendar", first, fields));
    assert.deepEqual([changed.last_updated, changed.calendars?.map((c) => `${c.id} ${c.timeslot_increment}`)], [at("20"), ["C1 30", "C2 15"]]);
    assert.equal(v230.withCalendar({ ...bookable, calendars: [] }, read("Calendar", calendar("C3", "30"))).calendars?.length, 1);
    assert.equal(v230.withCalendar(changed, read("Calendar", calendar("C2", "10"))).last_updated, at("20"));
    assert.equal(bookable.calendars?.[0], first);
  });
});

describe("ClientResult", () => {
  type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  const assertType = <T extends true>(): T | undefined => undefined;

  test("types: data and page are there only once the outcome says the answer was read", () => {
    // Never called: the compiler checks these.
    const read = (list: ClientResult<v221.Location[], ListPage<v221.Location>>, one: ClientResult<v221.Location>) => {
      // @ts-expect-error page is undefined until the outcome is valid or invalid
      void list.page.next;
      // @ts-expect-error so is data
      void list.data.length;
      if (list.outcome === "valid" || list.outcome === "invalid") {
        assertType<Equal<typeof list.page.next, string | undefined>>();
        assertType<Equal<typeof list.data, v221.Location[]>>();
        assertType<Equal<typeof list.page.rejected, { item: v221.Location; issues: Issue[] }[]>>();
      } else {
        assertType<Equal<typeof list.data, undefined>>();
      }
      // A call that is not a list has no page, whatever its outcome.
      assertType<Equal<typeof one.page, undefined>>();
      if (one.outcome === "invalid") assertType<Equal<typeof one.data, v221.Location>>();
      // Only an answer has statuses and headers; no answer has a cause.
      if (one.outcome === "unreachable") {
        assertType<Equal<[typeof one.httpStatus, typeof one.headers, typeof one.message], [undefined, undefined, string]>>();
        void one.cause;
      } else {
        assertType<Equal<[typeof one.httpStatus, typeof one.headers], [number, Headers]>>();
        // @ts-expect-error a platform that answered gave no cause
        void one.cause;
      }
    };
    void read;
  });

  test("types: a push has no data, and postCdr the URL the CDR is kept at", () => {
    type Calls = v221.Calls;
    assertType<Equal<Awaited<ReturnType<Calls["tokens"]["putToken"]>>, ClientResult<undefined>>>();
    assertType<Equal<Awaited<ReturnType<Calls["cdrs"]["postCdr"]>>, ClientResult<UrlString | undefined>>>();
    assertType<Equal<Awaited<ReturnType<Calls["cdrs"]["getCdr"]>>, ClientResult<v221.CDR>>>();
  });
});
