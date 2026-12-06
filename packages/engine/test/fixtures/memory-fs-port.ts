import { createHash } from "node:crypto";
import {
  FILE_LIMITS,
  type OrderId,
  type PathGlob,
  ROLE_WRITE_ROOTS,
  type Sha256,
  type StudioRole,
} from "@ce/contracts";
import { applyEngineWrites, type FileTable } from "../../src/burrow/files";
import type { FileWrite } from "../../src/burrow/types";
import { createFsPort, type FsPort, type PortBlobs } from "../../src/project/fs-port";

/**
 * An in-memory project for `FsPort` users (W6–W9, B10): a hash-checked blob map, a committed file table and a way to
 * commit to it from outside a running order (the engine or another order), so a test can make an order's reads stale.
 */

const sha256 = (b: Uint8Array): Sha256 => createHash("sha256").update(b).digest("hex");
const encode = (s: string): Uint8Array => new TextEncoder().encode(s);

/** `BlobStore.put`/`get` in memory: bytes copied in and out; `get` checks the cap and the hash. @public */
export class MemoryBlobs implements PortBlobs {
  readonly blobs = new Map<Sha256, Uint8Array>();
  puts = 0;

  async put(b: Uint8Array): Promise<{ hash: Sha256; bytes: number }> {
    return this.putSync(b);
  }

  putSync(b: Uint8Array): { hash: Sha256; bytes: number } {
    const hash = sha256(b);
    this.blobs.set(hash, b.slice());
    this.puts++;
    return { hash, bytes: b.byteLength };
  }

  async get(h: Sha256, maxBytes: number = FILE_LIMITS.binaryBytes): Promise<Uint8Array> {
    const b = this.blobs.get(h);
    if (!b) throw new Error(`missing blob ${h}`);
    if (b.byteLength > maxBytes) throw new Error(`blob ${h} is above ${maxBytes} bytes`);
    if (sha256(b) !== h) throw new Error(`corrupt blob ${h}`);
    return b.slice();
  }
}

/** Optional parts of a port; the rest default to the role's write roots as leases and no diagnostics. @public */
export interface MemoryPortOptions {
  role: StudioRole;
  orderId?: OrderId;
  leases?: readonly PathGlob[];
  builderPaths?: readonly string[];
}

/** @public */
export interface MemoryProject {
  readonly blobs: MemoryBlobs;
  files(): FileTable;
  version(): number;
  /** Commit from outside any port: text (or bytes) puts, `null` deletes. Throws when the store refuses. */
  commit(changes: Record<string, string | Uint8Array | null>): void;
  /** A port over this project; its overlay is its own. */
  port(o: MemoryPortOptions): FsPort;
}

/** A project holding `seed` (text or bytes by path), committed by the engine at version 1. @public */
export function memoryProject(seed: Record<string, string | Uint8Array> = {}): MemoryProject {
  const blobs = new MemoryBlobs();
  let files: FileTable = {};
  let version = 0;
  const project: MemoryProject = {
    blobs,
    files: () => files,
    version: () => version,
    commit(changes) {
      const writes: FileWrite[] = Object.entries(changes).map(([path, v]) => {
        if (v === null) return { path, deleted: true };
        const { hash, bytes } = blobs.putSync(typeof v === "string" ? encode(v) : v);
        return { path, hash, bytes };
      });
      const r = applyEngineWrites({ files, version, writes });
      if (!r.ok) throw new Error(`commit refused: ${r.refusal.code} ${r.refusal.message}`);
      files = r.files;
      version = r.version;
    },
    port: (o) =>
      createFsPort({
        role: o.role,
        orderId: o.orderId ?? "o-1",
        leases: o.leases ?? ROLE_WRITE_ROOTS[o.role],
        builderPaths: o.builderPaths ?? [],
        files: () => files,
        blobs,
      }),
  };
  if (Object.keys(seed).length > 0) project.commit(seed);
  return project;
}
