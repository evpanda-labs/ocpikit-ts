-- The CPO's tables, on SQLite. src/db.ts runs this file whenever the database
-- is opened, so every statement can run again.

-- The platform registry: the two tables ocpikit asks for. A platform is another
-- company's system, connected to one identity of ours. A party is one company
-- on it: a country code, a party id and a role. Nothing is deleted: a platform
-- that leaves is SUSPENDED, and one that comes back is a new row, with its
-- parties beside it.
create table if not exists platforms (
  id                    text primary key,   -- made by ocpikit
  name                  text,               -- our label for it, such as volt
  identity_country_code text not null,      -- the identity of ours it is connected to
  identity_party_id     text not null,
  hub                   integer not null,   -- 1 when it is a hub
  status                text not null,      -- PENDING, REGISTERED or SUSPENDED
  incoming_token        text unique,        -- what it calls us with
  outgoing_token        text,               -- what we call it with
  versions_url          text,
  version               text,
  hub_party_id          text,
  endpoints             text not null,      -- JSON, from its version details
  last_updated          text not null
) strict;

create table if not exists parties (
  platform_id      text not null references platforms (id),
  country_code     text not null collate nocase,
  party_id         text not null collate nocase,
  role             text not null,
  status           text not null,    -- CONNECTED, OFFLINE, PLANNED or SUSPENDED
  business_details text,             -- JSON
  last_updated     text not null,
  primary key (platform_id, country_code, party_id, role)
) strict;

create index if not exists parties_by_code on parties (country_code, party_id, role);

-- What we publish to every eMSP. Each OCPI object is kept whole, as JSON, next
-- to the columns it is found by. OCPI compares ids without regard to case.
create table if not exists locations (
  id           text primary key collate nocase,
  last_updated integer not null,     -- in milliseconds, for date_from and date_to
  object       text not null
) strict;

create table if not exists tariffs (
  id           text primary key collate nocase,
  last_updated integer not null,
  object       text not null
) strict;

-- A session and its CDR are one eMSP's: the one that issued the token. Only
-- that eMSP is shown them.
create table if not exists sessions (
  id           text primary key collate nocase,
  country_code text not null collate nocase,   -- the eMSP's
  party_id     text not null collate nocase,
  last_updated integer not null,
  object       text not null
) strict;

create table if not exists cdrs (
  id           text primary key collate nocase,
  country_code text not null collate nocase,
  party_id     text not null collate nocase,
  last_updated integer not null,
  emsp_url     text,                 -- where the eMSP keeps its copy: its answer to our POST. Null until it has answered, empty when it gave no URL or refused the CDR
  object       text not null
) strict;

-- An eMSP's list of sessions or CDRs shows only its own, by last_updated.
create index if not exists sessions_by_emsp on sessions (country_code, party_id, last_updated);
create index if not exists cdrs_by_emsp on cdrs (country_code, party_id, last_updated);

-- What eMSPs send us: the tokens their drivers charge with.
create table if not exists tokens (
  country_code text not null collate nocase,
  party_id     text not null collate nocase,
  uid          text not null collate nocase,
  type         text not null,
  last_updated integer not null,     -- an older copy that arrives late does not replace a newer one
  object       text not null,
  primary key (country_code, party_id, uid, type)
) strict;

-- A card held to a charger says only its uid: which eMSP issued it is looked up.
create index if not exists tokens_by_uid on tokens (uid, type);

-- Commands taken from eMSPs. The charger answers later, and the result goes to
-- the command's response_url, addressed to the eMSP that sent it.
create table if not exists commands (
  id             integer primary key,
  type           text not null,      -- START_SESSION or STOP_SESSION
  country_code   text not null,      -- the eMSP's
  party_id       text not null,
  correlation_id text not null,      -- the flow it belongs to, kept for the calls made later
  command        text not null,      -- JSON, as it came
  result         text                -- empty until the charger has answered
) strict;
