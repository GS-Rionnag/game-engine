/**
 * `FsPort` over the live store (WO12.W9, Phase W §1.14–1.16): one running order's view is B1a's overlay (inside
 * `createFsPort`) over the committed `wb.files`, read fresh on every call, so another order's commit or an engine
 * write (`files.engine`, A1) makes this order's reads stale at once. Its write leases are the globs B3a acquired at
 * `order.admit` (`heldBy`); the Builder's paths are the error files of the current failing test build, as B3a's
 * `checkWrites` resolves them. The reducer re-checks everything at `order.complete` and is authoritative.
 */
import { type OrderId, StudioRole } from "@ce/contracts";
import { heldBy } from "../burrow/paths-leases";
import type { Workbench } from "../burrow/types";
import { createFsPort, type FsPort, type PortBlobs } from "./fs-port";

export interface StorePortDeps {
  /** The live workbench; re-read on every call. */
  wb(): Pick<Workbench, "files" | "orders" | "leases" | "build">;
  orderId: OrderId;
  /** The game's blob store (`put` + `get`). */
  blobs: PortBlobs;
}

/** The order cannot have a port: unknown, not running, or not a studio role. */
export class StorePortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorePortError";
  }
}

/** The current failing test build's error files (as spelled, first seen first); none when it passes. */
function diagnosedFiles(wb: Pick<Workbench, "build">): string[] {
  const test = wb.build?.test;
  if (!test || test.ok) return [];
  const out: string[] = [];
  for (const d of test.diagnostics) {
    if (d.severity === "error" && d.file !== undefined && !out.includes(d.file)) out.push(d.file);
  }
  return out;
}

/** A port for the running order `orderId`. Throws `StorePortError` when the order cannot have one. */
export function openStorePort(d: StorePortDeps): FsPort {
  const wb = d.wb();
  const order = wb.orders[d.orderId];
  if (order === undefined) throw new StorePortError(`No order ${d.orderId}`);
  if (order.state !== "running") {
    throw new StorePortError(`Order ${d.orderId} is ${order.state}, not running`);
  }
  const role = StudioRole.safeParse(order.botType);
  if (!role.success) throw new StorePortError(`A ${order.botType} order has no file tools`);
  return createFsPort({
    role: role.data,
    orderId: d.orderId,
    leases: heldBy(wb.leases, d.orderId),
    builderPaths: role.data === "builder" ? diagnosedFiles(wb) : [],
    files: () => d.wb().files ?? {},
    blobs: d.blobs,
  });
}
