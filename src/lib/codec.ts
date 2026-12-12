/** Strict byte/string decoders: the Rust originals fail where the host's lenient ones don't. */
import { crypto } from "hondana";

/** Padded standard base64 only (no whitespace, no missing padding), like Rust's strict decoder. */
export function strictBase64Decode(s: string): Uint8Array | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) return null;
  return crypto.base64Decode(s);
}

/** UTF-8 decode that fails (null) on invalid input; `crypto.utf8Decode` is lossy and marks it with U+FFFD. */
export function utf8DecodeStrict(bytes: Uint8Array): string | null {
  const s = crypto.utf8Decode(bytes);
  return s.includes("�") ? null : s;
}
