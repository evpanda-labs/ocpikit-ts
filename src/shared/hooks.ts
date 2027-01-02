// Hooks: checks and follow-ups of your own right around a handler of yours, and
// right around a call you make. Middleware is out at the network, and sees a
// request before its body is read. A hook is next to your code, inside
// validation, and gets the object, typed by the operation it is for:
//
//   a request: middleware, validation, beforeHandle, the handler, afterHandle, validation, middleware
//   a call:    validation, beforeCall, middleware, the platform, middleware, validation, afterCall
//
// Each is a list, run from the first to the last, each hook to its end before
// the next. One that throws stops the others, and the request or the call.
import type { Side } from "../core/versions.ts";
import { TABLES } from "../core/versions.ts";
import type { ClientCall, OcpiResponse } from "./middleware.ts";
import type { NotImplemented, OcpiRequest, Page, Stored, VersionNumber } from "./types.ts";
import { OcpikitError } from "./types.ts";

/** A hook. It throws to refuse, and returns nothing: what it finds for a handler goes in req.values. */
export type Hook<Subject> = (subject: Subject) => void | Promise<void>;

/** One request as a hook receives it: what the handler gets, with the operation it is for and the object it carries. */
export interface HookRequest<Module, Operation, Params, Query, Body> extends Omit<OcpiRequest<Params, Query>, "module" | "operation"> {
  readonly module: Module;
  readonly operation: Operation;
  /** The object the platform sent, or undefined when there is none. It has been validated, and the handler gets this very object: check it, and leave it as it is. */
  readonly body: Readonly<Body>;
}

/** One call as a hook receives it: what client middleware gets, to read only, with the operation it is and the object it sends. */
export interface HookCall<Module, Operation, Body> extends Omit<ClientCall, "module" | "operation" | "headers" | "body"> {
  readonly module: Module;
  readonly operation: Operation;
  /** The headers of the call, without the token. Middleware may set more after this. */
  readonly headers: Omit<Headers, "append" | "delete" | "set">;
  /** The object that is sent, or undefined. Changing it changes nothing: it is already written as JSON. */
  readonly body: Readonly<Body>;
}

/** The answer, as a hook that runs after a handler or a call receives it. It is a success: middleware is what sees the others too. */
export interface HookResponse<Data> extends Readonly<Pick<OcpiResponse, "httpStatus" | "message" | "headers">> {
  /** OCPI's own status_code: 1000 is success. */
  readonly ocpiStatus: number;
  /** The object, or the objects of the page, with numbers exact. Undefined when the operation answers with none. */
  data: Data;
}

/** What an answer carries, by what the handler returns: the objects of a page, the object, or nothing. An object is not changed in place: it may be the handler's own copy, and after a call it is what the call answers with. */
type DataOf<Result> = Result extends Page<infer Item> ? Readonly<Item>[] : Result extends Stored ? undefined : Readonly<Result>;

type BodyOf<Body extends unknown[]> = Body extends [] ? undefined : Body[0];

type When = "beforeHandle" | "afterHandle" | "beforeCall" | "afterCall";

/** What a hook receives for one operation, derived from its handler method. */
type SubjectOf<W extends When, Module, Operation, Method> =
  Exclude<Method, NotImplemented> extends (req: OcpiRequest<infer P, infer Q>, ...body: infer B) => infer R
    ? {
        beforeHandle: HookRequest<Module, Operation, P, Q, BodyOf<B>>;
        /** Data put in response.data is what is sent, once it has been validated. */
        afterHandle: HookRequest<Module, Operation, P, Q, BodyOf<B>> & { readonly response: HookResponse<DataOf<Awaited<R>>> };
        beforeCall: HookCall<Module, Operation, BodyOf<B>>;
        afterCall: HookCall<Module, Operation, BodyOf<B>> & { readonly response: Readonly<HookResponse<DataOf<Awaited<R>>>> };
      }[W]
    : never;

/** The side of Hub Client Info that is only a hub's: you never serve its list, and never push to it. */
type HubsOwn<W extends When, Module> = Module extends "hubclientinfo" ? (W extends "beforeHandle" | "afterHandle" ? "sender" : "receiver") : never;

/** Every operation of a version as its hooks receive it: a union, so that a look at the operation says what the body is. */
type Subjects<W extends When, M> = M extends unknown
  ? {
      [Module in keyof M]: {
        [S in Exclude<keyof M[Module], HubsOwn<W, Module>>]: {
          [Operation in keyof M[Module][S]]-?: SubjectOf<W, Module, Operation, M[Module][S][Operation]>;
        }[keyof M[Module][S]];
      }[Exclude<keyof M[Module], HubsOwn<W, Module>>];
    }[keyof M]
  : never;

/** A hook that runs before the handler. */
export type BeforeHandleOf<M> = Hook<Subjects<"beforeHandle", M>>;
/** A hook that runs after the handler, when it succeeded. */
export type AfterHandleOf<M> = Hook<Subjects<"afterHandle", M>>;
/** A hook that runs before a call. */
export type BeforeCallOf<M> = Hook<Subjects<"beforeCall", M>>;
/** A hook that runs after a call, when its outcome is valid or invalid. */
export type AfterCallOf<M> = Hook<Subjects<"afterCall", M>>;

/** What a hook can be limited to: modules and operations, by name. */
type NamesIn<Subject> = Subject extends { module: infer Module; operation: infer Operation } ? Module | Operation : never;

/** Of all requests or calls, those of the modules and operations named. */
type Named<Subject, Name> = Subject extends { module: infer Module; operation: infer Operation }
  ? Module extends Name
    ? Subject
    : Operation extends Name
      ? Subject
      : never
  : never;

/**
 * Limits a hook to the modules or operations named, one or a list of them, and
 * types what it receives. Subject is what the hook that comes out receives: a
 * list of the configuration, or a type you give it, says whether that is before
 * or after. Without either it runs before, and does in both places.
 */
type Only<Before> = <const Name extends NamesIn<Before>, Subject extends Before = Before>(
  names: Name | readonly Name[],
  hook: Hook<Named<Subject, Name>>,
) => Hook<Subject>;

/** What both functions are once their types are left aside. */
type AnyHook = Hook<{ module: string; operation: string }>;

/** The two functions that limit a hook: only for a server's hooks, and onlyCalls for a client's. */
export interface HookFilters<M> {
  only: Only<Subjects<"beforeHandle", M>>;
  onlyCalls: Only<Subjects<"beforeCall", M>>;
}

/** Both functions for one version. */
export function hookFilters<M>(version: VersionNumber): HookFilters<M> {
  const limiter = (called: string, hubsOwn: Side, does: string) => {
    const known = Object.entries(TABLES[version]).flatMap(([module, sides]) => [
      module,
      ...Object.entries(sides).flatMap(([side, rule]) => (module === "hubclientinfo" && side === hubsOwn ? [] : rule.operations.map((op) => op.name))),
    ]);
    return (names: string | readonly string[], hook: AnyHook): AnyHook => {
      const wanted = [names].flat();
      // A name that is none would make a hook that never runs, and nobody would notice.
      const unknown = wanted.filter((name) => !known.includes(name));
      if (unknown.length > 0) {
        throw new OcpikitError("invalid_config", `${called}: OCPI ${version} has no module or operation that you ${does} named ${unknown.join(", ")}`);
      }
      if (wanted.length === 0) throw new OcpikitError("invalid_config", `${called}: name at least one module or operation`);
      if (typeof hook !== "function") throw new OcpikitError("invalid_config", `${called}: its second argument, the hook, must be a function`);
      return (subject) => (wanted.includes(subject.module) || wanted.includes(subject.operation) ? hook(subject) : undefined);
    };
  };
  return {
    only: limiter("only", "sender", "serve") as Only<Subjects<"beforeHandle", M>>,
    onlyCalls: limiter("onlyCalls", "receiver", "call") as Only<Subjects<"beforeCall", M>>,
  };
}

/** Runs hooks from the first to the last. What one throws stops the rest, and is thrown. */
export async function runHooks(hooks: readonly Hook<never>[], subject: object): Promise<void> {
  for (const hook of hooks) await hook(subject as never);
}
