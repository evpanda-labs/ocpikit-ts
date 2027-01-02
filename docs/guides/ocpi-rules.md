# Follow the OCPI rules for your data

ocpikit checks the shape of every object: its fields, types and formats, and the [rules between its fields](../reference/validation.md). Some OCPI rules depend on your database or on the history of an object, so ocpikit cannot check them. This page lists the basic ones. Each rule is the same in OCPI 2.2.1 and 2.3.0.

| Rule | In short |
|---|---|
| [Times are in UTC](#times-are-in-utc) | Except opening hours and tariff restrictions, which are local |
| [Set last_updated on every change](#set-last_updated-on-every-change) | And on the parent objects of what changed |
| [PUT replaces an object, PATCH changes fields](#put-replaces-an-object-patch-changes-fields) | Only a `PUT` can remove a field |
| [Ids never change](#ids-never-change) | They are unique for each owner, and compared without regard to case |
| [Take objects out of use](#take-objects-out-of-use) | Most OCPI objects are never deleted |
| [Send each CDR once](#send-each-cdr-once) | Correct it with a credit CDR |
| [Return lists oldest first](#return-lists-oldest-first) | In a stable order, so that pages do not shift |
| [A partner reads what it missed](#a-partner-reads-what-it-missed) | Serve the list of everything that you push |

## Times are in UTC

Every `DateTime` in OCPI is in UTC. ocpikit refuses a time with an offset, such as `2027-01-02T20:00:00+05:30`, but it cannot tell a local time that is written with `Z`, or without a designator, which OCPI also reads as UTC. 20:00 in Mumbai is `14:30:00Z`, not `20:00:00Z`.

- **Create times with ocpikit's helpers.** [`DateTime.now()`](../reference/types.md#datetime) and `DateTime.from(date)` always write UTC.
- **Read a received time with `DateTime.toDate`.** A time without `Z` is in UTC, but `new Date("2027-01-02T14:30:00")` reads it as local time. Compare times as `Date` values, not as text, because the number of decimals can differ.
- **Opening hours and tariff restrictions are in local time.** The `period_begin` and `period_end` of `regular_hours`, and a tariff's `start_time`, `end_time`, `start_date` and `end_date`, are in the location's `time_zone`, such as `Asia/Kolkata`. Exceptional openings and closings are `DateTime` values, in UTC.
- **Keep your servers' clocks synchronized.** Partners compare your times with their own, for example to read the changes since their last run.

```ts
const started = DateTime.from(new Date()); // such as "2027-01-02T14:30:00.000Z"
const received: Date = DateTime.toDate("2027-01-02T14:30:00"); // 14:30 in UTC
```

## Set last_updated on every change

`last_updated` is the time at which an object last changed. Partners read your changes by it, so a wrong value hides a change.

- **Set it to the time of the change,** on every `PUT` and `PATCH`. ocpikit checks that a `PATCH` has it where OCPI requires it, but cannot tell whether the time is right.
- **Update the parent objects too.** When an EVSE changes, its location changes. When a connector changes, its EVSE and its location change. [`ocpi.withEvse`](objects.md#update-objects) sets the location's, and `ocpi.withConnector` the EVSE's, so use both for a connector: `ocpi.withEvse(location, ocpi.withConnector(evse, connector))`.
- **Do the same when you receive an EVSE or a connector alone,** in a `PUT` or a `PATCH`: set the new `last_updated` on its parents in your copy.
- **A hub keeps the `last_updated` of every object that it forwards.** See [Act as a hub](hub.md).

## PUT replaces an object, PATCH changes fields

- **A `PUT` replaces the whole object.** An optional field that it leaves out goes back to its default, or to nothing. Send every field that you have, and store a received `PUT` as the new object, without merging it with the old one.
- **Say when a received object is new.** Return `{ created: true }` from a `PUT` or `POST` handler when the object is new to you, so that the partner receives HTTP 201, as OCPI asks. See [`Stored`](../reference/request.md#stored).
- **A `PATCH` changes only the fields that it names,** and cannot remove a field. To remove one, such as an image or `publish_allowed_to`, send the whole object with `PUT`.
- **A `PATCH` of a session adds charging periods.** Its `charging_periods` are added to those the partner has, so send only the new ones. To correct or remove a period, send the whole session with `PUT`. [`ocpi.patch`](../reference/types.md#patch) adds them when you receive one.
- **If a `PATCH` fails, read the object with a `GET`.** If the partner does not have it, send it whole with `PUT`.

## Ids never change

- **An id is never changed or renamed.** This holds for the `id` of a location and the `uid` of an EVSE. An object with a new id is a new object.
- **An EVSE `uid` is unique across all your locations, and is never reused.** Do not make it from a charger's serial number or OCPP id: a charger moved to another location would bring its id with it.
- **An id is unique for its owner, not worldwide.** Two CPOs can both have a location `LOC1`. Store objects by their `country_code`, `party_id` and id together. For a token, also by its `type`.
- **Compare ids without regard to case.** `loc1` and `LOC1` are the same location. ocpikit writes the `country_code` and `party_id` of a URL in capitals, but looks up nothing in your database.

## Take objects out of use

Most OCPI objects cannot be deleted, because other objects refer to them: a session refers to its location and its token. Take an object out of use instead, send the change, and keep the object in your database.

| Object | How to take it out of use |
|---|---|
| EVSE | Set its `status` to `REMOVED` |
| Location | Send it with `PUT`: every EVSE `REMOVED`, `publish` set to `false`, and no `publish_allowed_to` |
| Token | Set `valid` to `false` |
| Tariff | Remove its id from the `tariff_ids` of every connector, then delete it |
| Session | It is never deleted: it ends as `COMPLETED`, or as `INVALID` if it is not billed |
| CDR | It is never deleted: see [Send each CDR once](#send-each-cdr-once) |

A location without a valid EVSE should no longer be shown. A location with `publish` set to `false` is shown only to the drivers of the tokens in its `publish_allowed_to`, so the `PUT` leaves that list out.

```ts
const now = DateTime.now();
const closed: ocpi.Location = {
  ...location,
  publish: false,
  publish_allowed_to: undefined,
  evses: location.evses?.map((evse): ocpi.EVSE => ({ ...evse, status: "REMOVED", last_updated: now })),
  last_updated: now,
};
await client.party(volt).locations.putLocation(closed);
```

## Send each CDR once

A CDR is a bill. Once the eMSP has it, it cannot be changed, replaced or deleted.

- **Send a CDR after the session has ended,** with its final values.
- **Send it once.** When the eMSP answers with an OCPI status of 1000, the [outcome](../reference/client.md#the-result-of-a-call) is `valid` or `invalid`, and the CDR is delivered. Never send it again, with the same id or another one. Until then, retry only as [Decide whether to retry](send-requests.md#decide-whether-to-retry) says: a retry after a timeout can reach the eMSP twice, and the eMSP ignores the second by its `id`. `cdrs.postCdr` returns the URL of the CDR at the eMSP, if the eMSP gave one, where `cdrs.getCdr(url)` reads it back.
- **Correct a CDR with a credit CDR.** The credit CDR contains all the data of the original, with `credit: true`, `credit_reference_id` set to the original's `id`, and a new `id`, such as the original's with `-C` appended. Only the amounts in `total_cost` are negative. Then send a new CDR with the correct values, a new `id`, and no `credit` or `credit_reference_id`.
- **Its `last_updated` is the time at which it was created,** and it never changes.
- **Copy the eMSP's `authorization_reference`** into the session and the CDR. When the eMSP gave one in a real-time authorization, a `StartSession` or a `ReserveNow`, use the same value, and the last one if it gave several.

ocpikit checks the credit fields of a CDR. It cannot tell whether a CDR was already sent, or whether a credit CDR copies the original.

## Return lists oldest first

A partner reads a long list page by page, and OCPI asks that each page holds the same objects while it does. Return the objects in a stable order, oldest first: in the order in which you created them, such as by an auto-increment id or a creation time.

- **Do not order by `last_updated`.** An object that changes during the read moves to another page, so the partner can read it twice or miss another one.
- **The order is yours.** ocpikit gives your handler `offset` and `limit`, and builds the `Link` to the next page. See [Return a list](handlers.md#return-a-list).

## A partner reads what it missed

A request that you push can be lost, for example while the partner is offline. OCPI does not depend on delivering it later: when the partner is back, it reads what changed with a `GET` of your list, from the time of its last run.

- **Serve the sender side of every module that you push:** Locations, Tariffs, Sessions and CDRs for a CPO, and Tokens for an eMSP.
- **Filter the list by `last_updated`.** `date_from` is inclusive, and `date_to` is exclusive. See [Return a list](handlers.md#return-a-list).
- **Read your partners' lists every few hours, not every few minutes,** and vary the interval a little, so that your reads do not all start at once. See [Read a list](send-requests.md#read-a-list).

## Reference

- [Validation rules](../reference/validation.md) lists everything that ocpikit checks.
- [Production checklist](production.md) lists what to check before you go live.
