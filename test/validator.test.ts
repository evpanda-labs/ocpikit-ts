// Runs every case in test/cases/ through the validator: each input must give
// exactly the listed issues, sorted by path and then rule. The cases are the same
// for every language and hold no messages, whose words are each language's own,
// and no values: what each issue shows of its field is tested below.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { parse } from "../src/core/types.ts";
import type { Issue, Validator } from "../src/core/validator.ts";
import { issuesText } from "../src/core/validator.ts";
import { validatorFor } from "../src/core/versions.ts";

interface CaseFile {
  ocpi_version: string;
  object: string;
  cases: { name: string; input: unknown; issues: Omit<Issue, "message">[] }[];
}

const validators: Record<string, Validator> = {
  "2.2.1": validatorFor("2.2.1"),
  "2.3.0": validatorFor("2.3.0"),
};

const root = join(import.meta.dirname, "cases");
for (const version of readdirSync(root).sort()) {
  for (const file of readdirSync(join(root, version)).sort()) {
    // Read with exact numbers, as the framework reads OCPI traffic.
    const cf = parse(readFileSync(join(root, version, file), "utf8")) as CaseFile;
    describe(`${version}/${cf.object}`, () => {
      assert.equal(cf.ocpi_version, version, `${file} is in ${version}/`);
      const validator = validators[version];
      assert.ok(validator, `no tables for ${version}`);
      for (const c of cf.cases) {
        test(c.name, () => {
          const issues = validator.validate(cf.object, c.input);
          assert.deepEqual(
            issues.map(({ message: _, value: __, ...issue }) => issue),
            c.issues,
          );
          for (const issue of issues) assert.match(issue.message, /^(is|has|must|may) .*[^.]$/, `${issue.path} ${issue.rule}`);
        });
      }
    });
  }
}

describe("messages", () => {
  const said = (object: string, value: unknown): string[] =>
    validatorFor("2.2.1")
      .validate(object, value)
      .map((i) => `${i.path}: ${i.message}`);

  test("say what a field must be, in words that follow its path", () => {
    const token = {
      country_code: "XX",
      party_id: "TOOLONG",
      uid: "x".repeat(37),
      type: "CARD",
      contract_id: "caf\u00e9",
      issuer: 5,
      valid: "yes",
      last_updated: "yesterday",
      colour: 1,
    };
    assert.deepEqual(said("Token", token), [
      "contract_id: has characters OCPI does not allow",
      "country_code: must be a code of ISO 3166-1 alpha-2, such as NL",
      "issuer: must be text",
      "last_updated: must be a date and time in UTC, such as 2026-01-31T10:00:00Z",
      "party_id: must match ^[A-Za-z0-9]{3}$",
      "type: is not one of the values OCPI lists",
      "uid: must have at most 36 characters",
      "valid: must be true or false",
      "whitelist: is required",
    ]);
    assert.deepEqual(said("GeoLocation", { latitude: "91.00000", longitude: "4.90016" }), ["latitude: must be at most 90"]);
    assert.deepEqual(said("RegularHours", { weekday: 0, period_begin: "08:00", period_end: "07:00" }), ["weekday: must be at least 1"]);
    assert.deepEqual(said("Hours", { twentyfourseven: true, regular_hours: {} }), ["regular_hours: must be a list"]);
    assert.deepEqual(
      said("Tariff", { ...JSON.parse('{"country_code":"NL","party_id":"TNM","id":"1","currency":"EUR","last_updated":"2026-01-31T10:00:00Z"}'), elements: [] }),
      ["elements: must have at least 1 in its list"],
    );
    assert.deepEqual(said("BusinessDetails", { name: "x", website: "example" }), ["website: must be a full URL"]);
  });

  test("a refusal names ten issues at most, each by its path", () => {
    const issue = (n: number) => ({ path: n === 0 ? "" : `f${n}`, rule: "type", message: "must be a string" }) as const;
    assert.equal(issuesText([issue(0), issue(1)], "(body)"), "(body): must be a string; f1: must be a string");
    const many = issuesText(Array.from({ length: 12 }, (_, n) => issue(n)));
    assert.equal(many.split("; ").length, 10);
  });

  test("never hold the value: it may be a token", () => {
    const secret = "s3cr3t-\u00e9-".repeat(12);
    const issues = validatorFor("2.2.1").validate("Credentials", { token: secret, url: secret, roles: secret });
    assert.ok(issues.length >= 3);
    assert.doesNotMatch(issues.map((i) => i.message).join(), /s3cr3t/);
    // The token's value is not shown either; the URL's is, cut.
    assert.deepEqual(
      issues.map((i) => [i.path, i.rule, i.value]),
      [
        ["roles", "type", undefined],
        ["token", "max_length", undefined],
        ["url", "charset", `${secret.slice(0, 99)}\u2026`],
        ["url", "format", `${secret.slice(0, 99)}\u2026`],
      ],
    );
  });
});

describe("values", () => {
  const shown = (version: "2.2.1" | "2.3.0", object: string, value: unknown) =>
    validatorFor(version)
      .validate(object, value)
      .map((i) => [i.path, i.rule, i.value]);
  const connectors = [
    { id: "1", standard: "IEC_62196_T2", format: "SOCKET", power_type: "AC_3_PHASE", max_voltage: 230, max_amperage: 16, last_updated: "2026-12-31T10:00:00Z" },
  ];
  const evse = (uid: unknown) => ({ uid, status: "AVAILABLE", connectors, last_updated: "2026-12-31T10:00:00Z" });

  test("an issue of a field shows what the field holds: text, a number, or true or false", () => {
    const evse = {
      uid: "E1",
      status: "FREE",
      last_updated: "2026-12-31 10:00",
      connectors: [
        {
          id: "1",
          standard: "IEC_62196_T2",
          format: "SOCKET",
          power_type: "AC_3_PHASE",
          max_voltage: "230",
          max_amperage: 16,
          last_updated: "2026-12-31T10:00:00Z",
        },
      ],
    };
    assert.deepEqual(shown("2.2.1", "EVSE", evse), [
      ["connectors[0].max_voltage", "type", "230"],
      ["last_updated", "format", "2026-12-31 10:00"],
      ["status", "enum", "FREE"],
    ]);
    assert.deepEqual(shown("2.2.1", "GeoLocation", { latitude: "91.00000", longitude: "4.90016" }), [["latitude", "maximum", "91.00000"]]);
    assert.deepEqual(shown("2.2.1", "RegularHours", { weekday: 0, period_begin: "08:00", period_end: "09:00" }), [["weekday", "minimum", 0]]);
    assert.deepEqual(shown("2.2.1", "Hours", { twentyfourseven: "yes" }), [["twentyfourseven", "type", "yes"]]);
  });

  test("there is none where nothing was there, for an object or a list, and for ocpikit's logic", () => {
    assert.deepEqual(shown("2.2.1", "EVSE", { status: "AVAILABLE", connectors, last_updated: "2026-12-31T10:00:00Z" }), [["uid", "required", undefined]]);
    assert.deepEqual(shown("2.2.1", "Hours", { twentyfourseven: true, regular_hours: {} }), [["regular_hours", "type", undefined]]);
    assert.deepEqual(shown("2.2.1", "RegularHours", { weekday: 1, period_begin: "08:00", period_end: "07:00" }), [
      ["period_end", "end_before_start", undefined],
    ]);
  });

  test("long text is cut at 100 characters, and a character is never split in two", () => {
    const id = "L".repeat(500);
    assert.deepEqual(shown("2.2.1", "EVSE", evse(id)), [["uid", "max_length", `${"L".repeat(99)}\u2026`]]);
    const wide = `${"x".repeat(98)}\u{1F50C}${"x".repeat(40)}`;
    const cut = shown("2.2.1", "EVSE", evse(wide))[0]?.[2];
    assert.equal(cut, `${"x".repeat(98)}\u2026`);
    const exactly = "y".repeat(100);
    assert.deepEqual(shown("2.2.1", "EVSE", evse(exactly)), [["uid", "max_length", exactly]]);
  });

  test("a token's value, and what identifies a driver's token, is never shown", () => {
    const long = "04A2B3C4".repeat(10);
    const token = {
      country_code: "NL",
      party_id: "TNM",
      uid: long,
      type: "RFID",
      contract_id: long,
      visual_number: long,
      issuer: "TNM",
      whitelist: "ALWAYS",
      last_updated: "2026-12-31T10:00:00Z",
      valid: true,
    };
    for (const version of ["2.2.1", "2.3.0"] as const) {
      const issues = shown(version, "Token", token);
      assert.ok(issues.length >= 3, `${version}: ${JSON.stringify(issues)}`);
      assert.ok(
        issues.every(([, , value]) => value === undefined),
        `${version}: ${JSON.stringify(issues)}`,
      );
    }
    const session = {
      cdr_token: long,
      country_code: "NL",
      party_id: "TNM",
      id: "S1",
      start_date_time: "2026-12-31T10:00:00Z",
      kwh: 1,
      auth_method: "WHITELIST",
      location_id: "L1",
      evse_uid: "E1",
      connector_id: "1",
      currency: "EUR",
      status: "ACTIVE",
      last_updated: "2026-12-31T10:00:00Z",
    };
    // Text in place of a token is not shown: it may be its uid.
    assert.deepEqual(
      shown("2.2.1", "Session", session).filter(([path]) => path === "cdr_token"),
      [["cdr_token", "type", undefined]],
    );
    const cdrToken = { country_code: "NL", party_id: "TNM", uid: long, type: "RFID", contract_id: long };
    assert.deepEqual(
      shown("2.2.1", "Session", { ...session, cdr_token: cdrToken }).filter(([path]) => String(path).startsWith("cdr_token")),
      [
        ["cdr_token.contract_id", "max_length", undefined],
        ["cdr_token.uid", "max_length", undefined],
      ],
    );
  });
});

test("a number written with a million digits costs a server nothing", () => {
  const timed = (latitude: string): [number, string[]] => {
    const started = performance.now();
    const issues = validatorFor("2.2.1").validate("GeoLocation", { latitude, longitude: "4.90016" });
    return [performance.now() - started, issues.map((i) => i.rule).sort()];
  };
  timed(`x.${"x".repeat(5_000_000)}`);
  // As long a text that is no number costs as much to look at.
  const [plain] = timed(`x.${"x".repeat(5_000_000)}`);
  const [digits, rules] = timed(`1.${"9".repeat(5_000_000)}`);
  assert.deepEqual(rules, ["max_length", "pattern"]);
  // It took 1.4 seconds while the digits were read as one exact number.
  assert.ok(digits < plain * 5 + 500, `${digits} ms, against ${plain} ms`);
});
