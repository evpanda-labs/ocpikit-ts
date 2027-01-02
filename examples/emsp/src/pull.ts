// Catching up: reads from every CPO what changed since the last pull.
//
// CPOs push their changes to us as they happen (handlers/). A push can be
// lost, and a CPO that connects today has years of locations, so the lists are
// read too: all of it the first time, then only what changed since. Run it
// from a timer or a queue; ocpikit keeps nothing between runs.

import type { ClientResult, Issue, ListPage, Party } from "@evpanda/ocpikit";
import { DateTime } from "@evpanda/ocpikit";
import { db, type Kind, type ObjectOf, save } from "./db.ts";
import { isOurs } from "./hooks.ts";
import { errorText, failed, issuesText, party } from "./ocpi.ts";
import { connectedCpos } from "./registry.ts";

/** What one page is asked for with: OCPI's filters, and page.next of the page before. */
type Asked = { date_from: DateTime; date_to: DateTime; next?: string | undefined };

/** The date_from of a first pull: it asks for everything. */
const THE_BEGINNING = DateTime.of("1970-01-01T00:00:00Z");

/** The lists a CPO has for us. Each call answers with one page. */
const LISTS: { [K in Exclude<Kind, "tokens">]: (cpo: Party, asked: Asked) => Promise<ClientResult<ObjectOf<K>[], ListPage<ObjectOf<K>>>> } = {
  locations: (cpo, asked) => party(cpo).locations.listLocations(asked),
  tariffs: (cpo, asked) => party(cpo).tariffs.listTariffs(asked),
  sessions: (cpo, asked) => party(cpo).sessions.listSessions(asked),
  cdrs: (cpo, asked) => party(cpo).cdrs.listCdrs(asked),
};
type ListName = keyof typeof LISTS;

/** How far each list of each CPO has been read: the date_to of the last pull that read it to its end. */
const marks = db.collection<{ _id: string; until: string }>("pulls");

/** How the pull of one list from one CPO went. With an error, it stopped there: what came before is stored. */
export interface Pulled {
  /** The list and the CPO, such as IN-ACM/locations. */
  id: string;
  objects: number;
  pages: number;
  error?: string;
}

export async function pull(): Promise<Pulled[]> {
  const pulled: Pulled[] = [];
  for (const cpo of await connectedCpos()) {
    for (const name of Object.keys(LISTS) as ListName[]) pulled.push(await read(name, cpo));
  }
  return pulled;
}

/** Reads one list of one CPO from where its last pull ended, up to now, and stores it page by page. */
async function read<K extends ListName>(name: K, cpo: Party): Promise<Pulled> {
  const pulled: Pulled = { id: `${cpo.country_code}-${cpo.party_id}/${name}`, objects: 0, pages: 0 };
  const mark = await marks.findOne({ _id: pulled.id });
  const until = DateTime.now();
  // From a minute before the mark: the CPO's clock is not ours, and reading an object twice changes nothing.
  // The first time, everything: OCPI requires a date_from on the sessions list, so the beginning is sent.
  const from = mark ? DateTime.from(new Date(DateTime.toDate(mark.until).getTime() - 60_000)) : THE_BEGINNING;
  try {
    let next: string | undefined;
    do {
      const result = await LISTS[name](cpo, { date_from: from, date_to: until, next });
      // A page that cannot be used ends the pull of this list. The mark stays, so the next pull asks from the same moment again.
      if (result.outcome !== "valid" && result.outcome !== "invalid") return { ...pulled, error: `page ${pulled.pages + 1}: ${failed(result)}` };
      const { data, page, issues } = result;
      // A list comes as the CPO sent it, and each issue names the object it is in: grouped once, as a page can hold thousands.
      const byItem = new Map<number | undefined, Issue[]>();
      for (const issue of issues) {
        const its = byItem.get(issue.item);
        if (its) its.push(issue);
        else byItem.set(issue.item, [issue]);
      }
      for (const [index, object] of data.entries()) {
        // We save only what is valid, as we take only what is valid when it is pushed.
        const its = byItem.get(index) ?? [];
        if (its.length > 0) {
          console.error(`left out of ${pulled.id}: ${object.id} is not valid: ${issuesText(its)}`);
          continue;
        }
        // A pull passes no hook, so what forOurToken checks of a push is checked here too.
        if ("cdr_token" in object && !(await isOurs(object.cdr_token))) {
          console.error(`left out of ${pulled.id}: ${object.id} is for a token we do not have`);
          continue;
        }
        await save(name, object);
        pulled.objects += 1;
      }
      // ocpikit leaves out what is another company's, and nothing else says that it is missing.
      for (const { item } of page.rejected) console.error(`left out of ${pulled.id}: ${item.id} is not this CPO's`);
      pulled.pages += 1;
      next = page.next;
    } while (next);
  } catch (err) {
    // Your own code failed: storing a page, say. The mark stays here too, and the other lists go on.
    return { ...pulled, error: errorText(err) };
  }
  // Read to its end: the next pull starts here.
  await marks.replaceOne({ _id: pulled.id }, { until }, { upsert: true });
  return pulled;
}
