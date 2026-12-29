// Runs every case in test/cases/ through the validator: each input must give
// exactly the listed issues, sorted by path and then rule. The cases are the same
// for every language and hold no messages, whose words are each language's own.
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
            issues.map(({ message: _, ...issue }) => issue),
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
    assert.doesNotMatch(JSON.stringify(issues), /s3cr3t/);
  });
});

test("a number written with a million digits costs a server nothing", () => {
  const started = performance.now();
  const issues = validatorFor("2.2.1").validate("GeoLocation", { latitude: `1.${"9".repeat(5_000_000)}`, longitude: "4.90016" });
  assert.deepEqual(issues.map((i) => i.rule).sort(), ["max_length", "pattern"]);
  // It took 1.4 seconds while the digits were read as one exact number.
  assert.ok(performance.now() - started < 700);
});
