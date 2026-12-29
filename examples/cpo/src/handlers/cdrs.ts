// CDRs, sender side: an eMSP reads the charge detail records of its own drivers.

import type { v221 } from "@evpanda/ocpikit";
import { page } from "../db.ts";
import { emspOf } from "./sessions.ts";

export const cdrs: v221.CDRsSender = {
  listCdrs: (req) => page("cdrs", req.query, emspOf(req)),
};
