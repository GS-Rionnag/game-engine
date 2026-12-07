/**
 * The slice of Node's `fs` the project store uses, behind an interface so tests can wrap or fail individual calls
 * (an injected EBUSY, a torn write) over a real temp dir. Node only; the engine never imports Electron.
 */
import { mkdir, open, readdir, rename, rm, stat, unlink } from "node:fs/promises";

/** What a stat answers: the fields the verified cache and the link check read. */
export interface FsStat {
  readonly size: number;
  readonly mtimeMs: number;
  /** 0 where the platform has no usable inode. */
  readonly ino: number;
  readonly nlink: number;
  isFile(): boolean;
}

/** An open file. `stat` is the handle's own (fstat), so it describes the bytes `readFile` then returns. */
interface FsHandle {
  stat(): Promise<FsStat>;
  readFile(): Promise<Uint8Array>;
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface FsDeps {
  /** `process.platform`: decides whether a directory can be fsynced. */
  readonly platform: string;
  /** Recursive; answers the first folder it created, if any. */
  mkdir(path: string): Promise<string | undefined>;
  /** One folder, exclusively: throws EEXIST when it is already there (a new game's folder). */
  mkdirOne(path: string): Promise<void>;
  /** `"wx"` creates exclusively (a temp file); `"r"` reads a file or, off win32, a folder to fsync it. */
  open(path: string, flags: "r" | "wx"): Promise<FsHandle>;
  stat(path: string): Promise<FsStat>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  /** Entry names. */
  readdir(path: string): Promise<string[]>;
  /** Recursive and forceful: a missing path is not an error. */
  rm(path: string): Promise<void>;
}

export const nodeFs: FsDeps = {
  platform: process.platform,
  mkdir: (path) => mkdir(path, { recursive: true }),
  mkdirOne: async (path) => {
    await mkdir(path);
  },
  open: (path, flags) => open(path, flags),
  stat: (path) => stat(path),
  rename,
  unlink,
  readdir: (path) => readdir(path),
  rm: (path) => rm(path, { recursive: true, force: true }),
};
