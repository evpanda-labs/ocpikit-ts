// What happens on a client or a server, for code that watches it: logs,
// metrics, audit trails, alerts. on(type, listener) attaches a listener to that
// client or that server, and "*" receives every event. Each request and each
// call is not an event: middleware sees those, with their answers.
//
// Listeners observe; they cannot change a request or an answer (that is what
// middleware does). They are called when the event happens and not awaited,
// so keep them quick and do slow work asynchronously. A listener that throws
// or rejects never breaks a request: its error is logged. Events carry
// identifiers and outcomes, never tokens or bodies.
import type { Issue } from "../core/validator.ts";
import type { Side } from "../core/versions.ts";
import { errorText, logError } from "./protocol.ts";
import type { Party, Role, VersionNumber } from "./types.ts";
import { OcpikitError } from "./types.ts";

/** What an event is about, where that applies. */
export interface About {
  /** When it happened, as an ISO timestamp. */
  time: string;
  version?: VersionNumber;
  /** The platform's id in the platform registry. */
  platformId?: string;
  /** The party concerned. */
  party?: Pick<Party, "country_code" | "party_id">;
  module?: string;
  side?: Side;
  operation?: string;
}

/** Why an incoming request was refused before reaching a handler. */
export type RefusedReason = "unknown_endpoint" | "unknown_token" | "not_registered" | "not_owner" | "invalid_request";

/** Every event, by type. */
export type OcpiEvent = About &
  (
    | { type: "request.refused"; method: string; path: string; httpStatus: number; reason: RefusedReason; message: string }
    | { type: "handler.failed"; error: string }
    | { type: "object.flagged"; direction: "incoming" | "outgoing"; object: string; issues: Issue[] }
    | { type: "call.retried"; method: string; url: string; attempt: number; reason: string }
    | { type: "platform.invited" }
    | { type: "platform.registered"; direction: "outgoing" | "incoming" }
    | { type: "platform.updated"; direction: "outgoing" | "incoming" }
    | { type: "platform.unregistered"; direction: "outgoing" | "incoming" }
    | { type: "handshake.failed"; error: string }
    | { type: "party.refused"; role: Role; heldBy: string }
  );

/** The type of an event, for example "platform.registered". */
export type EventType = OcpiEvent["type"];

/** Every type of event, for a check when the program runs. */
export const EVENTS: Readonly<Record<EventType, true>> = {
  "request.refused": true,
  "handler.failed": true,
  "object.flagged": true,
  "call.retried": true,
  "platform.invited": true,
  "platform.registered": true,
  "platform.updated": true,
  "platform.unregistered": true,
  "handshake.failed": true,
  "party.refused": true,
};

/** The event of one type. */
export type EventOf<T extends EventType> = Extract<OcpiEvent, { type: T }>;

/** A function that receives events. If it throws or rejects, that is logged and nothing else is affected. */
export type Listener<E = OcpiEvent> = (event: E) => void | Promise<void>;

/** An event as it is emitted: its time is added. */
type Emitted = OcpiEvent extends infer E ? (E extends OcpiEvent ? Omit<E, "time"> : never) : never;

/** The listeners of a client, or of a server, by event type; "*" holds those of every type. */
export type Listeners = Map<string, Set<Listener>>;

/** Tells an event to its listeners, keeping their failures away from what is going on. */
export function emit(ctx: { listeners: Listeners }, event: Emitted): void {
  const called = [...(ctx.listeners.get(event.type) ?? []), ...(ctx.listeners.get("*") ?? [])];
  if (called.length === 0) return;
  const time = new Date().toISOString();
  const failed = (err: unknown): void => logError("an event listener failed", { event: event.type, error: errorText(err) });
  for (const listener of called) {
    // A copy for each: what a listener does to it changes nothing here, nor what another listener gets.
    const copy: OcpiEvent = { ...structuredClone(event), time };
    try {
      const result = listener(copy);
      if (result instanceof Promise) result.catch(failed);
    } catch (err) {
      failed(err);
    }
  }
}

/** Attaches a listener to one type of event, or to "*" for all of them. Returns a function that detaches it. */
export interface On {
  <T extends EventType>(type: T, listener: Listener<EventOf<T>>): () => void;
  (type: "*", listener: Listener<OcpiEvent>): () => void;
}

/** The on method of a client or a server. */
export function listening({ listeners }: { listeners: Listeners }): On {
  return (type: EventType | "*", listener: Listener<never>): (() => void) => {
    // A listener for an event that is none would never be called, and nobody would notice.
    if (type !== "*" && !Object.hasOwn(EVENTS, type)) throw new OcpikitError("invalid_param", `there is no event ${type}`);
    if (typeof listener !== "function") throw new OcpikitError("invalid_param", `the listener of ${type} must be a function`);
    const set = listeners.get(type) ?? new Set();
    listeners.set(type, set);
    set.add(listener as Listener);
    return () => set.delete(listener as Listener);
  };
}
