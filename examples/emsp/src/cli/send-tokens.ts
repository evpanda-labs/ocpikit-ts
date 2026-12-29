// Sends every token to every connected CPO.
//
//   node src/cli/send-tokens.ts
//
// A new CPO gets them all this way. After that, call pushToken (push/tokens.ts)
// for each token that is new or has changed.

import { close, page } from "../db.ts";
import { pushToken } from "../push/tokens.ts";

try {
  for (let offset = 0; ; offset += 100) {
    const { items } = await page("tokens", { offset, limit: 100 });
    if (items.length === 0) break;
    for (const token of items) console.log(`token ${token.uid} sent to ${(await pushToken(token)).join(", ") || "nobody"}`);
  }
} finally {
  await close();
}
