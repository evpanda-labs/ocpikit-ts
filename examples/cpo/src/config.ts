// The CPO's settings: who we are, and what the environment can change.

import { join } from "node:path";
import { CiString } from "@evpanda/ocpikit";

/** Who we are: the owner of every object we publish. */
export const OWNER = { country_code: "IN", party_id: CiString.of("ACM") } as const;
export const NAME = "Acme Charging";

/** The port the service listens on. */
export const PORT = Number(process.env.PORT ?? 4100);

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

/** The SQLite file. */
export const DATABASE_FILE = process.env.DATABASE_FILE ?? join(import.meta.dirname, "..", "data", "cpo.db");
