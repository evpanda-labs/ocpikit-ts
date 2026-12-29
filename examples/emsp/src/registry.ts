// The platform registry on MongoDB: where ocpikit keeps the CPOs we are connected
// to, their tokens and their parties. Six methods over two collections.

import type { Party, Platform, PlatformRegistry } from "@evpanda/ocpikit";
import { db } from "./db.ts";

/** A platform as a document: its id is the document's _id. */
type PlatformDocument = Omit<Platform, "id"> & { _id: string };

/** A party as a document, with the id of its platform. */
type PartyDocument = Party & { platformId: string };

const platformDocuments = db.collection<PlatformDocument>("platforms");
const partyDocuments = db.collection<PartyDocument>("parties");

function platformOf(document: PlatformDocument | null): Platform | undefined {
  if (!document) return undefined;
  const { _id, ...rest } = document;
  return { id: _id, ...rest };
}

/** A party without the _id MongoDB gave its document. */
const partyOf = ({ _id, platformId, ...party }: PartyDocument & { _id: unknown }): Party => party;

export const registry: PlatformRegistry = {
  getPlatformById: async (id) => platformOf(await platformDocuments.findOne({ _id: id })),

  getPlatformByToken: async (incomingToken) => platformOf(await platformDocuments.findOne({ incomingToken })),

  // A party that came back is on its old platform too, which is SUSPENDED: only the one it is on now counts.
  async getPlatformByParty({ country_code, party_id, role }, identity) {
    const on = await partyDocuments.distinct("platformId", { country_code, party_id, role, status: { $ne: "SUSPENDED" } });
    return platformOf(
      await platformDocuments.findOne({
        _id: { $in: on },
        "identity.country_code": identity.country_code,
        "identity.party_id": identity.party_id,
        status: { $ne: "SUSPENDED" },
      }),
    );
  },

  // Replaces the document whole: a token that is absent is cleared.
  async savePlatform({ id, ...rest }) {
    await platformDocuments.replaceOne({ _id: id }, rest, { upsert: true });
  },

  listParties: async (platformId) => (await partyDocuments.find({ platformId }).sort({ country_code: 1, party_id: 1, role: 1 }).toArray()).map(partyOf),

  // One write for all of them. On a replica set, a transaction would make it all or none.
  async saveParties(platformId, parties) {
    if (parties.length === 0) return;
    await partyDocuments.bulkWrite(
      parties.map((party) => {
        const { country_code, party_id, role } = party;
        return { replaceOne: { filter: { platformId, country_code, party_id, role }, replacement: { ...party, platformId }, upsert: true } };
      }),
    );
  },
};

/** The CPOs we can call now: each connected party with that role, on a registered platform. */
export async function connectedCpos(): Promise<Party[]> {
  const registered = (await platformDocuments.find({ status: "REGISTERED" }).toArray()).map((platform) => platform._id);
  const parties = await partyDocuments.find({ role: "CPO", status: "CONNECTED", platformId: { $in: registered } }).toArray();
  return parties.map(partyOf);
}

/** Every platform, for our own code: ocpikit never needs them all. */
export const listPlatforms = async (): Promise<Platform[]> =>
  (await platformDocuments.find().sort({ _id: 1 }).toArray()).flatMap((document) => platformOf(document) ?? []);
