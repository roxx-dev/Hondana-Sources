/**
 * The kind the runtime attached to an error thrown by `http.*` or `errors.*` ("httpStatus",
 * "unsupported", "firewallBlocked"…). For a status code use `errors.httpStatus` from "hondana".
 */
export function errorKind(e: unknown): string | undefined {
  const wire = (e as { __hondana?: { kind?: unknown } } | null)?.__hondana;
  return typeof wire?.kind === "string" ? wire.kind : undefined;
}
