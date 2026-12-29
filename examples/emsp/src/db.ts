// The eMSP's database: MongoDB, through the official driver. The service and
// the command line tools open the same database.

import type { Page, PageQuery } from "@evpanda/ocpikit";
import { DateTime, Decimal, v221 } from "@evpanda/ocpikit";
import type { Document, Filter } from "mongodb";
import { Decimal128, MongoClient, MongoServerError, MongoServerSelectionError } from "mongodb";
import { MONGODB_DATABASE, MONGODB_URL } from "./config.ts";

const client = new MongoClient(MONGODB_URL, {
  ignoreUndefined: true, // a field that is absent stays absent, never null
  serverSelectionTimeoutMS: 5000,
});

export const db = client.db(MONGODB_DATABASE);

/** Closes the connection: a command line tool calls it when it is done, so that it can end. */
export const close = (): Promise<void> => client.close();

/** The collections that hold OCPI objects, and the object each holds. */
const OBJECTS = { locations: "Location", tariffs: "Tariff", sessions: "Session", cdrs: "CDR", tokens: "Token" } as const;
export type Kind = keyof typeof OBJECTS;
export type ObjectOf<K extends Kind> = v221.Objects[(typeof OBJECTS)[K]];

/** One OCPI object, kept whole under `object`, next to the fields it is found by. */
interface Stored {
  /** Its owner and its id, such as IN/ACM/BLR-01. In upper case: OCPI compares ids without regard to case. */
  _id: string;
  /** The party it belongs to: a CPO, or for our tokens, us. In upper case, like the _id. */
  country_code: string;
  party_id: string;
  /** Its last_updated as a date, for date_from and date_to. */
  updated: Date;
  /** One more with every write: how a change sees that somebody else wrote in between. */
  version: number;
  object: Document;
}

const collection = (kind: Kind) => db.collection<Stored>(kind);

/** The owner of an object and its id, as the parameters of a request or the object itself give them. */
export interface Key {
  country_code: string;
  party_id: string;
  id: string;
}

const keyOf = (key: Key): string => `${key.country_code}/${key.party_id}/${key.id}`.toUpperCase();

/** What stands for a token's id: OCPI knows a token by its uid and its type together. */
export const tokenId = ({ type, uid }: Pick<v221.Token, "type" | "uid">): string => `${type}/${uid}`;

/**
 * An OCPI object as MongoDB keeps it. Each Decimal becomes a Decimal128,
 * which holds the number exactly, zeros at the end included: 18.50 is stored
 * as 18.50, where a double would make it 18.5. It holds 34 digits, far more
 * than a price or a meter reading has.
 */
function toDocument(value: unknown): unknown {
  if (value instanceof Decimal) return Decimal128.fromString(value.toString());
  if (Array.isArray(value)) return value.map(toDocument);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([name, v]) => [name, toDocument(v)]));
  return value;
}

/** The way back: each Decimal128 becomes a Decimal again. */
function fromDocument(value: unknown): unknown {
  if (value instanceof Decimal128) return Decimal.of(value.toString());
  if (Array.isArray(value)) return value.map(fromDocument);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([name, v]) => [name, fromDocument(v)]));
  return value;
}

/** One object by its owner and its id, or undefined. */
export function find<K extends Kind>(kind: K, key: Key): Promise<ObjectOf<K> | undefined> {
  return first(kind, { _id: keyOf(key) });
}

/** The first object whose document matches, or undefined. A field of the object itself is under `object`, such as "object.status". */
export async function first<K extends Kind>(kind: K, filter: Filter<Stored>): Promise<ObjectOf<K> | undefined> {
  const stored = await collection(kind).findOne(filter);
  return stored ? (fromDocument(stored.object) as ObjectOf<K>) : undefined;
}

/**
 * Adds an object, or replaces it whole. An object is replaced only by one that
 * is as new or newer: last_updated decides. So a page that pull read a moment
 * ago never undoes a change a CPO has pushed since. A CDR is never replaced: a
 * CPO may send one twice, but not change it, and the first copy is what we bill.
 */
export async function save<K extends Kind>(kind: K, object: ObjectOf<K>): Promise<void> {
  const id = "uid" in object ? tokenId(object) : object.id;
  const updated = DateTime.toDate(object.last_updated);
  const fields = {
    country_code: object.country_code.toUpperCase(),
    party_id: object.party_id.toUpperCase(),
    updated,
    object: toDocument(object) as Document,
  };
  const older = { _id: keyOf({ ...object, id }), updated: kind === "cdrs" ? { $exists: false } : { $lte: updated } };
  const write = { $set: fields, $inc: { version: 1 } };
  try {
    await collection(kind).updateOne(older, write, { upsert: true });
  } catch (err) {
    // The object is there after all: the filter passed it over, and the insert that followed met its _id.
    if (!(err instanceof MongoServerError && err.code === 11000)) throw err;
    // It stays as it is, or another write added it a moment ago and may be older: once more, without adding.
    await collection(kind).updateOne(older, write);
  }
}

/**
 * Changes an object that is there: reads it, makes the new one from it, and
 * writes that only if nobody has written in between, reading again when
 * somebody has. So two changes to one object that arrive together are both
 * kept. False when the object is not there.
 */
export async function change<K extends Kind>(kind: K, key: Key, make: (current: ObjectOf<K>) => ObjectOf<K>): Promise<boolean> {
  for (let tries = 0; tries < 10; tries++) {
    const stored = await collection(kind).findOne({ _id: keyOf(key) });
    if (!stored) return false;
    const next = make(fromDocument(stored.object) as ObjectOf<K>);
    const written = await collection(kind).updateOne(
      { _id: stored._id, version: stored.version },
      { $set: { updated: DateTime.toDate(next.last_updated), object: toDocument(next) as Document }, $inc: { version: 1 } },
    );
    if (written.matchedCount === 1) return true;
  }
  throw new Error(`${kind} ${keyOf(key)} kept changing: not written`);
}

/**
 * v221.patch, unless the fields are older than what we hold: two changes can
 * arrive in the wrong order, and a late one must not undo the newer. What it
 * said comes with the next pull.
 */
export function patched<K extends "Location" | "EVSE" | "Connector" | "Session">(
  object: K,
  current: v221.Objects[K],
  fields: v221.Objects[`${K}Patch`],
): v221.Objects[K] {
  return newest(current, fields) === current ? current : v221.patch(object, current, fields as never);
}

/** The one of two that changed last. The second, when both changed at once. */
export function newest<A extends Changed, B extends Partial<Changed>>(held: A, given: B): A | B {
  return given.last_updated && DateTime.toDate(given.last_updated) < DateTime.toDate(held.last_updated) ? held : given;
}

/** What OCPI objects say of their last change. */
interface Changed {
  last_updated: DateTime;
}

/** Deletes an object. Nothing happens when it is not there. */
export async function remove(kind: Kind, key: Key): Promise<void> {
  await collection(kind).deleteOne({ _id: keyOf(key) });
}

/**
 * One page of a collection and the count of all that match: what a list
 * handler returns. date_from and date_to are OCPI's filter on last_updated.
 */
export async function page<K extends Kind>(kind: K, query: PageQuery): Promise<Page<ObjectOf<K>>> {
  const matching: Filter<Stored> = {};
  if (query.date_from || query.date_to) {
    matching.updated = {
      ...(query.date_from && { $gte: DateTime.toDate(query.date_from) }),
      ...(query.date_to && { $lt: DateTime.toDate(query.date_to) }),
    };
  }
  // An order that a change does not move an object in, so that a platform reading page after page misses none.
  const stored = await collection(kind).find(matching).sort({ _id: 1 }).skip(query.offset).limit(query.limit).toArray();
  return { items: stored.map((s) => fromDocument(s.object) as ObjectOf<K>), total: await collection(kind).countDocuments(matching) };
}

// The indexes, made whenever the database is opened: asking for one that is there changes nothing.
try {
  await Promise.all([
    // A token names one platform. Platforms without a token are left out of the index.
    db.collection("platforms").createIndex({ incomingToken: 1 }, { unique: true, sparse: true }),
    // A country code, a party id and a role are one party of a platform. One that came back is on its old platform too.
    db.collection("parties").createIndex({ country_code: 1, party_id: 1, role: 1, platformId: 1 }, { unique: true }),
    db.collection("parties").createIndex({ platformId: 1 }),
    ...Object.keys(OBJECTS).map((kind) => db.collection(kind).createIndex({ updated: 1 })),
  ]);
} catch (err) {
  await close();
  if (!(err instanceof MongoServerSelectionError)) throw err;
  throw new Error("MongoDB cannot be reached. Start it with `docker compose up -d` in examples/emsp, or set MONGODB_URL.", { cause: err });
}
