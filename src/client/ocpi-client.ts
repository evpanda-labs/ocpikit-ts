// The client, made from one configuration object: it calls the parties your
// identities are connected to.
import type { On } from "../shared/events.ts";
import { listening } from "../shared/events.ts";
import type { AfterCallOf, BeforeCallOf } from "../shared/hooks.ts";
import type { ClientMiddleware, ModulesOf } from "../shared/middleware.ts";
import { chosenIdentity } from "../shared/parties.ts";
import type { ClientContext, ClientSettings } from "../shared/protocol.ts";
import { codesOf } from "../shared/protocol.ts";
import type { OcpiConfig } from "../shared/settings.ts";
import { checkedFunctions, checkedSettings, flag, SHARED_SETTINGS, settingsSchema, sharedContext } from "../shared/settings.ts";
import type { CallsOf, Party, Role, VersionNumber } from "../shared/types.ts";
import { OcpikitError, ROLES } from "../shared/types.ts";
import type { CalledParty } from "./calls.ts";
import { partyCalls } from "./calls.ts";

/**
 * What createOcpiClient takes: who you are, where platforms are kept, and how
 * calls behave. Only ocpiVersion, identities and registry are required; every
 * other key has a default.
 */
export interface OcpiClientConfig<V extends VersionNumber = VersionNumber> extends OcpiConfig<V> {
  /**
   * What happens to an object with issues that you send in a call. true, the
   * default: it is not sent, and the call throws invalid_object. false: it is
   * sent. What a platform answers reaches your code as it came, issues and
   * all: the call's result is invalid and lists them, and an object.flagged
   * event says them too. Only an object of a company the platform may not
   * speak for (the rule owner) is held back: alone it makes the result
   * unreadable, and in a list it is in page.rejected.
   */
  blockInvalidRequests?: boolean | undefined;
  /** Runs around every call, in this order, after logging. */
  middleware?: ClientMiddleware[] | undefined;
  /**
   * Hooks that run before each call, in this order, once its object has been
   * validated and before middleware. What one throws stops the call: nothing is
   * sent. v221.onlyCalls (or v230.onlyCalls) limits one to modules or operations.
   */
  beforeCall?: BeforeCallOf<ModulesOf[V]>[] | undefined;
  /**
   * Hooks that run after each call whose answer was read (outcome valid or
   * invalid), in this order, once the answer has been validated and before your
   * code has it: call.response is the answer. A refusal, an answer that cannot
   * be used and no answer go to your code as the call's result alone.
   */
  afterCall?: AfterCallOf<ModulesOf[V]>[] | undefined;
}

/** An OCPI client: it calls the parties your identities are connected to, as platform(id) or party(...). Make one with createOcpiClient. */
export interface OcpiClient<V extends VersionNumber = VersionNumber> {
  /** The settings, with every default applied. */
  readonly config: ClientSettings;
  /**
   * The calls to one party, by module and operation. Its country code and
   * party id say which, and its role may be left out: each call then looks for
   * the party in the roles its operation goes to. Give the role when the same
   * codes are on two platforms in those roles, or for a GET on both sides of a
   * module (getLocation) to a company in both roles. With several companies of
   * yours, say which is calling. A party behind a hub is named by its own codes.
   *
   * Each call returns a ClientResult: its outcome says how the call went, and
   * data is the partner's object when outcome is valid or invalid. A call
   * throws only when it sends nothing: OcpikitError invalid_object for your
   * object, or with another code (unknown_party, missing_party, not_registered,
   * no_endpoint, foreign_party, missing_param, invalid_param, unsafe_url and
   * the others of the reference); the reason of your own signal when it
   * aborts; and what your own hooks and middleware throw.
   * @throws OcpikitError missing_identity, when the configuration does not list exactly one and none is given, or
   * invalid_param, when the party or the identity is not named by its codes, or the party's role is not one of OCPI's.
   * @example
   * const result = await client.party({ country_code: "US", party_id: "EVG" }).cdrs.postCdr(cdr);
   * if (result.outcome === "valid") console.log("stored at", result.data);
   */
  party(
    party: Pick<Party, "country_code" | "party_id"> & { role?: Role | undefined },
    options?: { identity?: Pick<Party, "country_code" | "party_id"> | undefined },
  ): CallsOf<ModulesOf[V]>;
  /**
   * Watches what happens on this client: client.on("call.retried", (e) => ...),
   * or "*" for every event. Returns a function that detaches the listener.
   * Listeners only observe, are not awaited, and never break a call.
   */
  on: On;
}

/** Every key of OcpiClientConfig as a JSON Schema: typed so that a key added there must be added here. */
const SETTINGS: Record<keyof OcpiClientConfig, object> = {
  ...SHARED_SETTINGS,
  blockInvalidRequests: flag(true),
  middleware: { type: "array" },
  beforeCall: { type: "array" },
  afterCall: { type: "array" },
};
const checkSettings = settingsSchema<ClientSettings & OcpiClientConfig>(SETTINGS, ["ocpiVersion", "identities", "registry"]);

/**
 * Makes the client that calls your partners, from who you are and where
 * platforms are kept. Name a party, and it finds the platform, sends the
 * request with the right token and routing headers, retries, follows the pages
 * of a list and validates the response. Every call returns a ClientResult.
 * @throws OcpikitError invalid_config, naming the setting that is missing, unknown or invalid.
 * @example
 * const client = createOcpiClient({ ocpiVersion: "2.2.1", identities: [us], registry });
 */
export function createOcpiClient<V extends VersionNumber>(config: OcpiClientConfig<V>): OcpiClient<V> {
  const given = checkedSettings(checkSettings, config);
  const { ocpiVersion, timeoutMs, retry, httpsOnly, maxBodyBytes, blockInvalidRequests } = given;
  const settings: ClientSettings = { ocpiVersion, timeoutMs, retry, httpsOnly, maxBodyBytes, blockInvalidRequests };
  const ctx: ClientContext = {
    ...sharedContext(config, settings),
    middleware: checkedFunctions("middleware", config.middleware),
    beforeCall: checkedFunctions("beforeCall", config.beforeCall),
    afterCall: checkedFunctions("afterCall", config.afterCall),
  };
  return {
    config: ctx.config,
    party: (party, options) => partyCalls(ctx, partyFrom(party), chosenIdentity(ctx.identities, options?.identity)) as CallsOf<ModulesOf[V]>,
    on: listening(ctx),
  };
}

/** The party a call names, in capitals: its codes, and its role when it is given. */
function partyFrom(party: CalledParty): CalledParty {
  const { country_code, party_id, role } = party ?? {};
  const said = (value: unknown): boolean => typeof value === "string" && value !== "";
  if (![country_code, party_id].every(said) || (role !== undefined && !said(role))) {
    throw new OcpikitError("invalid_param", "a party is named by { country_code, party_id }, and its role if you give one");
  }
  if (role === undefined) return codesOf({ country_code, party_id });
  const known = ROLES.find((one) => one === role.toUpperCase());
  if (!known) throw new OcpikitError("invalid_param", `a party's role is one of ${ROLES.join(", ")}, and not ${role}`);
  return { ...codesOf({ country_code, party_id }), role: known };
}
