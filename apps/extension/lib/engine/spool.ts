// Per-job scratch files in the origin-private file system (plan 024): fetched pieces and
// parallel parts are written to disk as they arrive and kept as disk-backed Files, and the
// muxer streams its output into one — so a job holds at most a few pieces in memory however
// big the file. Cleared when Chrome has saved the file, on cancel/failure, and at startup.

const ROOT = 'spool';

async function root(): Promise<FileSystemDirectoryHandle> {
  const opfs = await navigator.storage.getDirectory();
  return opfs.getDirectoryHandle(ROOT, { create: true });
}

export class Spool {
  private dir: Promise<FileSystemDirectoryHandle> | undefined;
  private n = 0;
  /** Cleared: a write still in flight must not bring the folder back (cancel mid-fetch). */
  private closed = false;
  private writing = new Set<Promise<unknown>>();
  constructor(readonly jobId: string) {}

  private folder(): Promise<FileSystemDirectoryHandle> {
    if (this.closed) return Promise.reject(new Error('the job was cleared'));
    this.dir ??= root().then((r) => r.getDirectoryHandle(this.jobId, { create: true }));
    return this.dir;
  }

  /** Writes `blob` to its own file and returns the disk-backed File in its place. */
  async persist(blob: Blob): Promise<File> {
    const work = (async () => {
      const handle = await (await this.folder()).getFileHandle(`p${this.n++}`, { create: true });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return handle.getFile();
    })();
    this.writing.add(work);
    try {
      return await work;
    } finally {
      this.writing.delete(work);
    }
  }

  /**
   * A writable file for the muxer (positional writes, as Mediabunny's StreamTarget sends them)
   * and a way to read it back once the muxer has closed it.
   */
  async output(
    name: string,
    keep = false,
  ): Promise<{ stream: FileSystemWritableFileStream; file: () => Promise<File> }> {
    const handle = await (await this.folder()).getFileHandle(name, { create: true });
    return {
      stream: await handle.createWritable({ keepExistingData: keep }),
      file: () => handle.getFile(),
    };
  }

  /** A file in the job's folder, or undefined. */
  async file(name: string): Promise<File | undefined> {
    try {
      return await (await (await this.folder()).getFileHandle(name)).getFile();
    } catch {
      return undefined;
    }
  }

  /** Names of the files in the job's folder. */
  async names(): Promise<string[]> {
    const out: string[] = [];
    // biome-ignore lint/suspicious/noExplicitAny: directory iteration is untyped in lib.dom here
    for await (const n of ((await this.folder()) as any).keys() as AsyncIterable<string>)
      out.push(n);
    return out;
  }

  async clear(): Promise<void> {
    this.closed = true;
    this.dir = undefined;
    // Let writes already under way finish (or fail) first, so nothing lands after the removal.
    await Promise.allSettled([...this.writing]);
    await (await root()).removeEntry(this.jobId, { recursive: true }).catch(() => {});
  }
}

/** Removes every job folder not in `keep` (leftovers of a closed offscreen document). */
export async function sweepSpools(keep: Set<string> = new Set()): Promise<void> {
  const r = await root();
  // biome-ignore lint/suspicious/noExplicitAny: FileSystemDirectoryHandle iteration is untyped in lib.dom here
  for await (const name of (r as any).keys() as AsyncIterable<string>)
    if (!keep.has(name)) await r.removeEntry(name, { recursive: true }).catch(() => {});
}

const spools = new Map<string, Spool>();

/** The job's spool (one per job, shared by whichever engine runs it). */
export function spoolOf(jobId: string): Spool {
  let s = spools.get(jobId);
  if (!s) {
    s = new Spool(jobId);
    spools.set(jobId, s);
  }
  return s;
}

/** Drops a job's scratch files (after Chrome saved the output, or the job ended badly). */
export async function clearSpool(jobId: string): Promise<void> {
  const s = spools.get(jobId);
  spools.delete(jobId);
  await (s ?? new Spool(jobId)).clear();
}
