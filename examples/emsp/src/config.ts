// The eMSP's settings: who we are, and what the environment can change.

import { CiString } from "@evpanda/ocpikit";

/** Who we are: the owner of every token we publish. */
export const OWNER = { country_code: "IN", party_id: CiString.of("VLT") } as const;
export const NAME = "Volt Mobility";

/** The port the service listens on. */
export const PORT = Number(process.env.PORT ?? 4200);

/**
 * What platforms call us at: it is in our versions, in every link to a next
 * page and in every response_url. Localhost by default, for development; in
 * production (NODE_ENV=production) it must be set, or partners would be told
 * to call localhost.
 */
export const BASE_URL = process.env.BASE_URL ?? required("BASE_URL", `http://localhost:${PORT}/ocpi`);

/** The default of a setting the environment leaves out, but in production, where it must be set. */
function required(name: string, fallback: string): string {
  if (process.env.NODE_ENV === "production") throw new Error(`${name} must be set when NODE_ENV is production`);
  return fallback;
}

/** The most objects in one page of a list. */
export const PAGE_SIZE = Number(process.env.PAGE_SIZE ?? 100);

/** Where MongoDB is, and the database in it. */
export const MONGODB_URL = process.env.MONGODB_URL ?? required("MONGODB_URL", "mongodb://localhost:27017");
export const MONGODB_DATABASE = process.env.MONGODB_DATABASE ?? "emsp";
