// Hooks: what is checked before a handler runs, once ocpikit has validated the
// request. A check that needs the database goes here, and the handlers stay
// about keeping what they are given.

import { OcpiError } from "@evpanda/ocpikit";
import * as ocpi from "@evpanda/ocpikit/v221";
import { find, tokenId } from "./db.ts";

/**
 * Whether the token of a session or a CDR is ours: we bill the driver it was
 * given to. A token is never deleted here, so the CDR of an old session still
 * finds its own. pull.ts asks the same of what it reads.
 */
export const isOurs = async (token: ocpi.CdrToken): Promise<boolean> => (await find("tokens", { ...token, id: tokenId(token) })) !== undefined;

/** A session or a CDR for a token we do not know is refused, with OCPI's own code for that. */
export const forOurToken: ocpi.BeforeHandle = ocpi.only(["putSession", "postCdr"], async (req) => {
  const { cdr_token } = req.body;
  if (!(await isOurs(cdr_token))) throw new OcpiError(2004, `cdr_token: we have no ${cdr_token.type} token with that uid`);
});
