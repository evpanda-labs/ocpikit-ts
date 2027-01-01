// CDRs, receiver side: a CPO posts the charge detail record of a session that
// has ended. What we bill the driver comes from it.

import { OcpiError } from "@evpanda/ocpikit";
import type * as ocpi from "@evpanda/ocpikit/v221";
import { find, save } from "../db.ts";

export const cdrs: ocpi.CDRsReceiver = {
  // A CDR is never changed: db.ts keeps one that arrives a second time as it first came.
  // ocpikit answers with the URL of our copy, in the Location header: our CDRs URL with the CDR's id after it.
  postCdr: (_req, cdr) => save("cdrs", cdr),

  // That URL has the CDR's id and not its owner, and OCPI makes the id unique for one CPO only: the party that asks says whose it is.
  // A CPO may also ask as it does for every other object, with the owner before the id. ocpikit has checked that the owner is one of its parties.
  async getCdr(req) {
    const { country_code, party_id, cdr_id } = req.params;
    const owner = country_code && party_id ? { country_code, party_id } : req.fromParty;
    if (!owner) throw OcpiError.invalid("OCPI-from-country-code and OCPI-from-party-id must name the party that asks");
    const found = await find("cdrs", { ...owner, id: cdr_id });
    if (!found) throw OcpiError.notFound();
    return found;
  },
};
