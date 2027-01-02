// ocpikit: the open-source TypeScript framework for OCPI.
//
// You write a handler for each module you support and a platform registry over
// your database. ocpikit serves the endpoints, registers with partners, checks
// the token of every request, validates every object in both directions, and
// pages and routes the calls.
//
// Each OCPI version is its own module, with its objects, enums and handler interfaces:
//   import * as v221 from "@evpanda/ocpikit/v221";
//   import * as v230 from "@evpanda/ocpikit/v230";
// or, from here, `import { v221, v230 } from "@evpanda/ocpikit"`.

export type { OcpiClient, OcpiClientConfig } from "./client/ocpi-client.ts";
// The client: calls to the parties your identities are connected to.
export { createOcpiClient } from "./client/ocpi-client.ts";
export type { ContractIdOptions, EvseIdOptions } from "./core/ids.ts";
// Ids with a format of their own, the same in every OCPI version.
export { contractId, evseId } from "./core/ids.ts";
export { CiString, DateTime, Decimal, UrlString } from "./core/types.ts";
export type { Check, ChecksOf, Rule } from "./core/validator.ts";
export { Issue } from "./core/validator.ts";
export type { Decoded, Method, Side } from "./core/versions.ts";
export type { OcpiServer, OcpiServerConfig } from "./server/ocpi-server.ts";
// The server: answers platforms, and connects them.
export { createOcpiServer } from "./server/ocpi-server.ts";
export type { About, EventOf, EventType, Listener, OcpiEvent, On, RefusedReason } from "./shared/events.ts";
export type { Hook, HookCall, HookRequest, HookResponse } from "./shared/hooks.ts";
export type {
  Authentication,
  ClientCall,
  ClientMiddleware,
  Logging,
  LogLine,
  ModuleName,
  Next,
  OcpiResponse,
  OperationName,
  ServerMiddleware,
  ServerRequest,
} from "./shared/middleware.ts";
export type { ClientSettings, ServerSettings } from "./shared/protocol.ts";
export type { OcpiConfig } from "./shared/settings.ts";
export type {
  BusinessDetails,
  CallOptions,
  ClientResult,
  Endpoint,
  ErrorCode,
  Exchange,
  Handle,
  Invite,
  InviteOptions,
  ListPage,
  NewInvite,
  None,
  NotImplemented,
  OcpiRequest,
  OptionalHandle,
  Page,
  PageQuery,
  Party,
  Platform,
  PlatformRegistry,
  Role,
  Stored,
  VersionNumber,
} from "./shared/types.ts";
export { memoryPlatformRegistry, notImplemented, OcpiError, OcpikitError, PlatformError } from "./shared/types.ts";
export * as v221 from "./v221.ts";
export * as v230 from "./v230.ts";
