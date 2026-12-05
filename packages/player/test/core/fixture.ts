import { Blueprint } from "@ce/contracts";
import raw from "../fixtures/two-room-mystery.json";

/** A fresh, deep-copied, schema-validated copy of the two-room mystery fixture. */
export function loadTwoRoom(): Blueprint {
  return Blueprint.parse(structuredClone(raw));
}
