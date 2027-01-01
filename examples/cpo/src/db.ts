// The CPO's database: one SQLite file, through Node's own node:sqlite. The
// service and the command line tools open the same file.

import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";
import type { Page, PageQuery, Party } from "@evpanda/ocpikit";
import { DateTime } from "@evpanda/ocpikit";
import * as ocpi from "@evpanda/ocpikit/v221";
import { DATABASE_FILE } from "./config.ts";

mkdirSync(dirname(DATABASE_FILE), { recursive: true });

export const db = new DatabaseSync(DATABASE_FILE);
// The file holds every platform's tokens: only its owner may read it.
chmodSync(DATABASE_FILE, 0o600);
// WAL lets a command line tool write while the service reads; a writer waits five seconds for another.
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000; pragma foreign_keys = on;");
db.exec(readFileSync(join(import.meta.dirname, "..", "schema.sql"), "utf8"));

/**
 * Runs a check and the writes that follow it as one: no other process writes
 * in between, and all of it is saved or none of it. Nothing in it may wait.
 */
export function transaction<T>(work: () => T): T {
  db.exec("begin immediate");
  try {
    const result = work();
    db.exec("commit");
    return result;
  } catch (err) {
    db.exec("rollback");
    throw err;
  }
}

/** The tables that hold our own OCPI objects, and the object each holds. */
const OBJECTS = { locations: "Location", tariffs: "Tariff", sessions: "Session", cdrs: "CDR" } as const;
type Table = keyof typeof OBJECTS;
type ObjectOf<T extends Table> = ocpi.Objects[(typeof OBJECTS)[T]];

/** A moment as the last_updated columns keep it: in milliseconds. */
export const millis = (moment: string): number => DateTime.toDate(moment).getTime();

/** An OCPI object from its JSON column. decode keeps its numbers exact: 18.000 is read as 18.000. */
export function fromJson<K extends keyof ocpi.Objects & string>(object: K, json: unknown): ocpi.Objects[K] {
  return ocpi.decode(object, String(json)).value;
}

/** One of our objects by its id, or undefined. */
export function find<T extends Table>(table: T, id: string): ObjectOf<T> | undefined {
  const row = db.prepare(`select object from ${table} where id = ?`).get(id);
  return row && (fromJson(OBJECTS[table], row.object) as ObjectOf<T>);
}

/** Adds a row to a table whose key is id, or replaces the row with the same id: each column the row names is written. */
export function upsert(table: Table | "platforms", row: Record<string, SQLInputValue>): void {
  const columns = Object.keys(row);
  // The names go into the SQL itself, so they must be names: never take a row's keys from a request.
  if (!columns.every((column) => /^[a-z_]+$/.test(column))) throw new Error(`not a column name: ${columns.join(", ")}`);
  db.prepare(
    `insert into ${table} (${columns.join(", ")}) values (${columns.map(() => "?").join(", ")})
     on conflict (id) do update set ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}`,
  ).run(...Object.values(row));
}

/** Adds one of our objects, or replaces it. A session and a CDR are kept under the eMSP that issued the token. */
export function save<T extends Table>(table: T, object: ObjectOf<T>): void {
  const row: Record<string, SQLInputValue> = { id: object.id, last_updated: millis(object.last_updated), object: JSON.stringify(object) };
  if ("cdr_token" in object) Object.assign(row, { country_code: object.cdr_token.country_code, party_id: object.cdr_token.party_id });
  upsert(table, row);
}

/**
 * One page of a table and the count of all that match: what a list handler
 * returns. date_from and date_to are OCPI's filter on last_updated. With an
 * eMSP, only what is that eMSP's.
 */
export function page<T extends Table>(table: T, query: PageQuery, emsp?: Pick<Party, "country_code" | "party_id">): Page<ObjectOf<T>> {
  const where = ["last_updated >= ?", "last_updated < ?"];
  const values: (string | number)[] = [query.date_from ? millis(query.date_from) : 0, query.date_to ? millis(query.date_to) : Number.MAX_SAFE_INTEGER];
  if (emsp) {
    where.push("country_code = ?", "party_id = ?");
    values.push(emsp.country_code, emsp.party_id);
  }
  const matching = `from ${table} where ${where.join(" and ")}`;
  // In the order they were added, as OCPI advises: a change does not move an object, so a platform reading page after page misses none.
  const rows = db.prepare(`select object ${matching} order by rowid limit ? offset ?`).all(...values, query.limit, query.offset);
  const total = db.prepare(`select count(*) as total ${matching}`).get(...values)?.total;
  return { items: rows.map((row) => fromJson(OBJECTS[table], row.object) as ObjectOf<T>), total: Number(total) };
}
