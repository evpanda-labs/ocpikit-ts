// CDRs, sender side: an eMSP reads the charge detail records of its own drivers.

import type * as ocpi from "@evpanda/ocpikit/v221";
import { page } from "../db.ts";
import { emspOf } from "./sessions.ts";

export const cdrs: ocpi.CDRsSender = {
  listCdrs: (req) => page("cdrs", req.query, emspOf(req)),
};
