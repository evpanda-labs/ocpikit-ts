// OCPI 2.2.1: every object and enum of this version (generated from
// openapi/2.2.1.yaml); validation, JSON reading and OCPI's rules for a change
// (validate, decode, patch, withEvse and withConnector); the cost of
// charging periods and the checks of a tariff and of charging periods
// (calculateCost, checkTariff, checkChargingPeriods);
// and what each module side serves: one line per operation of the document,
// against the generated types. The specification requires a Handle, and makes
// an OptionalHandle optional; test/handlers.test.ts checks both against the
// document. The Modules map at the end lists every side; the server's handlers
// and the client's calls are typed from it.

import type { CiString, DateTime, UrlString } from "./core/types.ts";
import type { Issue, ValidatorsOf } from "./core/validator.ts";
import type { VersionFunctions } from "./core/versions.ts";
import { versionFunctions } from "./core/versions.ts";
import type * as m from "./gen/v221/types.ts";
import { checkTariffIn } from "./pricing/check.ts";
import { calculateCostIn, checkPeriodsIn } from "./pricing/cost.ts";
import type { CdrTotalsOf, CostInputOf, CostResultOf } from "./pricing/types.ts";
import type { AfterCallOf, AfterHandleOf, BeforeCallOf, BeforeHandleOf, HookFilters } from "./shared/hooks.ts";
import { hookFilters } from "./shared/hooks.ts";
import type { CallsOf, Handle, HandlersOf, InPairs, None, OptionalHandle, Page, PageQuery, Stored } from "./shared/types.ts";

export type * from "./gen/v221/types.ts";

// Each constant has its type written out: TypeScript would otherwise write every object into the package again.
const functions: VersionFunctions<m.Objects> = versionFunctions("2.2.1");

/** validate(object, value) validates a value as an OCPI 2.2.1 object: its issues, or an empty list. */
export const validate: VersionFunctions<m.Objects>["validate"] = functions.validate;

/** decode(object, json) reads JSON as an OCPI 2.2.1 object: numbers exact, validated, typed. */
export const decode: VersionFunctions<m.Objects>["decode"] = functions.decode;

/** patch(object, current, fields) is the object after a PATCH, by OCPI's rules. */
export const patch: VersionFunctions<m.Objects>["patch"] = functions.patch;

/** What calculateCost prices: OCPI 2.2.1 charging periods, under the tariffs they name. */
export type CostInput = CostInputOf<m.Tariff, m.ChargingPeriod>;

/** What calculateCost returns: the CDR's totals and the issues. */
export type CostResult = CostResultOf<m.Price>;

/** The totals of a CDR, as OCPI 2.2.1 names them. */
export type CdrTotals = CdrTotalsOf<m.Price>;

/**
 * calculateCost(input) prices OCPI 2.2.1 charging periods under their tariffs,
 * exactly, by every element, restriction, step_size and limit, and returns the
 * CDR's totals and the issues. Throws OcpikitError invalid_object when a tariff
 * or a period is not valid, and a TypeError when the input, tariffs, periods or
 * an option is not of its type.
 */
export const calculateCost: (input: CostInput) => CostResult = (input) => calculateCostIn<m.Price>("2.2.1", input);

/**
 * checkTariff(tariff) returns the issues of validate("Tariff", tariff), and when
 * there are none, the problems the schema cannot see: a number too large or too
 * precise to read exactly, an element that is never active, a component that
 * is never used, a negative tax, limits that cannot both hold, and
 * restrictions that OCPI leaves open. It never throws.
 */
export const checkTariff: (tariff: m.Tariff) => Issue[] = (tariff) => checkTariffIn("2.2.1", tariff);

/**
 * checkChargingPeriods(periods, { end }) returns the issues of validate("ChargingPeriod")
 * for each period, and when there are none, what the periods say together:
 * periods out of order or starting together, a type twice in one period, a
 * negative duration, a minimum above its maximum, times longer than the
 * period, and numbers too large or too precise to read exactly. Each period
 * ends when the next starts; end, when given, is when the last one ends.
 * Paths start at the list: [1].start_date_time. It never throws.
 */
export const checkChargingPeriods: (periods: m.ChargingPeriod[], options?: { end?: DateTime | undefined }) => Issue[] = (periods, options) =>
  checkPeriodsIn("2.2.1", periods, options);

// A location with an EVSE put in, and an EVSE with a connector put in: each moves the last_updated above it, as OCPI asks.
export { withConnector, withEvse } from "./core/versions.ts";

/** Validators for a server of OCPI 2.2.1, by object: what they add to ocpikit's own, or override. For the validators setting. */
export type Validators = ValidatorsOf<m.Objects>;

// CDRs

/** CDRs, sender side (CPO). */
export interface CDRsSender {
  /** Get list of CDRs. */
  listCdrs: Handle<None, never, Page<m.CDR>, PageQuery>;
}

/** CDRs, receiver side (EMSP). */
export interface CDRsReceiver {
  /** Create a new CDR. */
  postCdr: Handle<None, m.CDR, Stored>;
  /** Retrieve an existing CDR. Asked for at your CDRs URL with its id, or with its owner before its id: country_code and party_id are set then. */
  getCdr: Handle<{ cdr_id: string; country_code?: CiString; party_id?: CiString }, never, m.CDR>;
}

// ChargingProfiles

/** ChargingProfiles, sender side (EMSP, SCSP). */
export interface ChargingProfilesSender {
  /** Receive asynchronous charging profile result. */
  postChargingProfileResult: Handle<{ ref?: string }, m.ActiveChargingProfileResult | m.ChargingProfileResult | m.ClearProfileResult, Stored>;
  /** Receive updated ActiveChargingProfile. */
  putActiveChargingProfile: Handle<{ session_id: CiString }, m.ActiveChargingProfile, Stored>;
}

/** ChargingProfiles, receiver side (CPO). */
export interface ChargingProfilesReceiver {
  /** Get the ActiveChargingProfile for a session. */
  getActiveChargingProfile: Handle<{ session_id: CiString }, never, m.ChargingProfileResponse, { duration: number; response_url: UrlString }>;
  /** Create or update a ChargingProfile for a session. */
  putChargingProfile: Handle<{ session_id: CiString }, m.SetChargingProfile, m.ChargingProfileResponse>;
  /** Clear a ChargingProfile for a session. */
  deleteChargingProfile: Handle<{ session_id: CiString }, never, m.ChargingProfileResponse, { response_url: UrlString }>;
}

// Commands

/** Commands, sender side (EMSP). */
export interface CommandsSender {
  /** Receive asynchronous command result. */
  postCommandResult: Handle<{ ref?: string }, m.CommandResult, Stored>;
}

/** The methods of the Commands receiver, each on its own. A class that is the handler implements this one. */
export interface CommandsReceiverMethods {
  /** Send a CANCEL_RESERVATION command. Optional. */
  sendCancelReservation: OptionalHandle<None, m.CancelReservation, m.CommandResponse>;
  /** Send a RESERVE_NOW command. Optional. */
  sendReserveNow: OptionalHandle<None, m.ReserveNow, m.CommandResponse>;
  /** Send a START_SESSION command. Optional. */
  sendStartSession: OptionalHandle<None, m.StartSession, m.CommandResponse>;
  /** Send a STOP_SESSION command. Optional. */
  sendStopSession: OptionalHandle<None, m.StopSession, m.CommandResponse>;
  /** Send an UNLOCK_CONNECTOR command. Optional. */
  sendUnlockConnector: OptionalHandle<None, m.UnlockConnector, m.CommandResponse>;
}

/**
 * Commands, receiver side (CPO). Start and stop go together, and so do reserve
 * and cancel: implement both of a pair, or set both to notImplemented.
 */
export type CommandsReceiver = InPairs<CommandsReceiverMethods>;

// HubClientInfo

/** HubClientInfo, sender side (HUB). */
export interface HubClientInfoSender {
  /** Get list of ClientInfo objects. */
  listClientInfos: Handle<None, never, Page<m.ClientInfo>, PageQuery>;
}

/** HubClientInfo, receiver side (CPO, EMSP, NAP, NSP, OTHER, SCSP). */
export interface HubClientInfoReceiver {
  /** Get a ClientInfo object. */
  getClientInfo: Handle<{ country_code: CiString; party_id: CiString }, never, m.ClientInfo>;
  /** Push new/updated ClientInfo object to the connect client. */
  putClientInfo: Handle<{ country_code: CiString; party_id: CiString }, m.ClientInfo, Stored>;
}

// Locations

/** Locations, sender side (CPO, NAP). */
export interface LocationsSender {
  /** Get list of Locations. */
  listLocations: Handle<None, never, Page<m.Location>, PageQuery>;
  /** Get a Location. */
  getLocation: Handle<{ location_id: CiString }, never, m.Location>;
  /** Get an EVSE. */
  getEvse: Handle<{ location_id: CiString; evse_uid: CiString }, never, m.EVSE>;
  /** Get a Connector. */
  getConnector: Handle<{ location_id: CiString; evse_uid: CiString; connector_id: CiString }, never, m.Connector>;
}

/** Locations, receiver side (EMSP, NAP, NSP). */
export interface LocationsReceiver {
  /** Get a Location. */
  getLocation: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString }, never, m.Location>;
  /** Create or replace a Location. */
  putLocation: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString }, m.Location, Stored>;
  /** Partially update a Location. */
  patchLocation: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString }, m.LocationPatch, void>;
  /** Get an EVSE. */
  getEvse: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString; evse_uid: CiString }, never, m.EVSE>;
  /** Create or replace an EVSE. */
  putEvse: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString; evse_uid: CiString }, m.EVSE, Stored>;
  /** Partially update an EVSE. */
  patchEvse: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString; evse_uid: CiString }, m.EVSEPatch, void>;
  /** Get a Connector. */
  getConnector: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString; evse_uid: CiString; connector_id: CiString }, never, m.Connector>;
  /** Create or replace a Connector. */
  putConnector: Handle<{ country_code: CiString; party_id: CiString; location_id: CiString; evse_uid: CiString; connector_id: CiString }, m.Connector, Stored>;
  /** Partially update a Connector. */
  patchConnector: Handle<
    { country_code: CiString; party_id: CiString; location_id: CiString; evse_uid: CiString; connector_id: CiString },
    m.ConnectorPatch,
    void
  >;
}

// Sessions

/** Sessions, sender side (CPO). */
export interface SessionsSender {
  /** Get list of Sessions. */
  listSessions: Handle<None, never, Page<m.Session>, PageQuery>;
  /** Set Charging Preferences. Needed when an EVSE of the session has the CHARGING_PREFERENCES_CAPABLE capability. */
  putChargingPreferences: OptionalHandle<{ session_id: CiString }, m.ChargingPreferences, m.ChargingPreferencesResponse>;
}

/** Sessions, receiver side (EMSP, SCSP). */
export interface SessionsReceiver {
  /** Get a Session. */
  getSession: Handle<{ country_code: CiString; party_id: CiString; session_id: CiString }, never, m.Session>;
  /** Create or replace a Session. */
  putSession: Handle<{ country_code: CiString; party_id: CiString; session_id: CiString }, m.Session, Stored>;
  /** Partially update a Session. */
  patchSession: Handle<{ country_code: CiString; party_id: CiString; session_id: CiString }, m.SessionPatch, void>;
}

// Tariffs

/** Tariffs, sender side (CPO, NAP). */
export interface TariffsSender {
  /** Get list of Tariffs. */
  listTariffs: Handle<None, never, Page<m.Tariff>, PageQuery>;
}

/** Tariffs, receiver side (EMSP, NAP, NSP). */
export interface TariffsReceiver {
  /** Retrieve a Tariff. */
  getTariff: Handle<{ country_code: CiString; party_id: CiString; tariff_id: CiString }, never, m.Tariff>;
  /** Create or update a Tariff. */
  putTariff: Handle<{ country_code: CiString; party_id: CiString; tariff_id: CiString }, m.Tariff, Stored>;
  /** Delete a Tariff. */
  deleteTariff: Handle<{ country_code: CiString; party_id: CiString; tariff_id: CiString }, never, void>;
}

// Tokens

/** Tokens, sender side (EMSP). */
export interface TokensSender {
  /** Get list of Tokens. */
  listTokens: Handle<None, never, Page<m.Token>, PageQuery>;
  /** Real-time authorization request. Needed when the eMSP has Tokens whose whitelist is not ALWAYS (real-time authorization). */
  authorizeToken: OptionalHandle<{ token_uid: CiString }, m.LocationReferences | undefined, m.AuthorizationInfo, { type?: m.TokenType }>;
}

/** Tokens, receiver side (CPO). */
export interface TokensReceiver {
  /** Retrieve a Token. */
  getToken: Handle<{ country_code: CiString; party_id: CiString; token_uid: CiString }, never, m.Token, { type?: m.TokenType }>;
  /** Create or update a Token. */
  putToken: Handle<{ country_code: CiString; party_id: CiString; token_uid: CiString }, m.Token, Stored, { type?: m.TokenType }>;
  /** Partially update a Token. */
  patchToken: Handle<{ country_code: CiString; party_id: CiString; token_uid: CiString }, m.TokenPatch, void, { type?: m.TokenType }>;
}

/**
 * Every module side of OCPI 2.2.1, by module and side. The server takes
 * handlers in this shape, { locations: { receiver: {...} } }, and party(...)
 * gives the calls to a party by module and operation, without the side.
 */
export interface Modules {
  cdrs: {
    sender: CDRsSender;
    receiver: CDRsReceiver;
  };
  chargingprofiles: {
    sender: ChargingProfilesSender;
    receiver: ChargingProfilesReceiver;
  };
  commands: {
    sender: CommandsSender;
    receiver: CommandsReceiverMethods;
  };
  hubclientinfo: {
    sender: HubClientInfoSender;
    receiver: HubClientInfoReceiver;
  };
  locations: {
    sender: LocationsSender;
    receiver: LocationsReceiver;
  };
  sessions: {
    sender: SessionsSender;
    receiver: SessionsReceiver;
  };
  tariffs: {
    sender: TariffsSender;
    receiver: TariffsReceiver;
  };
  tokens: {
    sender: TokensSender;
    receiver: TokensReceiver;
  };
}

/** The handlers a server serves for this version: any module, any side. */
export type Handlers = HandlersOf<Modules>;

/** The calls to a party, by module and operation, as party({ ... }) gives them on a client of this version. */
export type Calls = CallsOf<Modules>;

/** A hook for the server's beforeHandle: it gets each request that a handler of yours serves, once it has been validated, and throws an OcpiError to refuse it. */
export type BeforeHandle = BeforeHandleOf<Modules>;

/** A hook for the server's afterHandle: it gets each request a handler of yours has served, with the answer in req.response, before that is validated and sent. */
export type AfterHandle = AfterHandleOf<Modules>;

/** A hook for the client's beforeCall: it gets each call you make, once it has been validated, and what it throws stops the call. */
export type BeforeCall = BeforeCallOf<Modules>;

/** A hook for the client's afterCall: it gets each call whose outcome is valid or invalid, with the validated answer in call.response, before your code has it. */
export type AfterCall = AfterCallOf<Modules>;

const filters: HookFilters<Modules> = hookFilters("2.2.1");

/**
 * only(names, hook) limits a server's hook to modules or operations, and types
 * its req: only("postCdr", (req) => ...), only(["locations", "putTariff"], ...).
 * A hook that reads the answer says that it runs after:
 * const audit: AfterHandle = only("postCdr", (req) => ...).
 * @throws OcpikitError invalid_config, for a name that OCPI 2.2.1 does not have.
 */
export const only: HookFilters<Modules>["only"] = filters.only;

/**
 * onlyCalls(names, hook) limits a client's hook to modules or operations, and
 * types its call, as only does for a server's.
 * @throws OcpikitError invalid_config, for a name that OCPI 2.2.1 does not have.
 */
export const onlyCalls: HookFilters<Modules>["onlyCalls"] = filters.onlyCalls;
