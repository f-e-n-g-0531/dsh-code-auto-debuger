import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { fail, type Owner } from "../protocol/types.js";

export type ProfilerRecordingInput = {
  traceId: string;
  owner: Owner;
  pid?: number;
  kind: "capture" | "import";
};

/** Host-internal routing metadata. Omit owner when exposing an entry outside the host. */
export type ProfilerRecordingEntry = ProfilerRecordingInput & {
  createdAt: number;
};

const maxEntries = 64;
const maxIndexBytes = 2 * 1024 * 1024;
const indexName = "recordings.json";
// One active host per profile. Serialize read-modify-write across instances in that host.
const queued = new Map<string, Promise<void>>();
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code === "ENOENT";
const sameIdentity = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino;
const unsafeStore = () =>
  fail("PROFILER_LIBRARY_STORE", "共享录制目录或索引不安全");
const invalidIndex = () => fail("PROFILER_LIBRARY_INDEX", "共享录制索引无效");
const invalidInput = () => fail("PROFILER_LIBRARY_INPUT", "共享录制条目无效");

function record(value: unknown, keys: string[], invalid: () => never) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid();
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some((key) => !keys.includes(key))) return invalid();
  return o;
}

function traceId(value: unknown, invalid: () => never) {
  if (
    typeof value !== "string" ||
    value.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      value,
    )
  )
    return invalid();
  return value;
}

function entryFields(
  value: Record<string, unknown>,
  invalid: () => never,
): ProfilerRecordingInput {
  const { sessionId, cwd } = record(value.owner, ["sessionId", "cwd"], invalid);
  const id = traceId(value.traceId, invalid);
  const { pid, kind } = value;
  if (
    typeof sessionId !== "string" ||
    !sessionId.trim() ||
    sessionId.length > 256 ||
    /[\\/\u0000-\u001f\u007f]/.test(sessionId) ||
    typeof cwd !== "string" ||
    cwd.length > 4096 ||
    cwd.includes("\0") ||
    !path.isAbsolute(cwd) ||
    (process.platform === "win32" && path.parse(cwd).root.length < 2) ||
    (kind !== "capture" && kind !== "import") ||
    (pid !== undefined &&
      (typeof pid !== "number" ||
        !Number.isInteger(pid) ||
        pid < 1 ||
        pid > 0x7fffffff))
  )
    return invalid();
  return {
    traceId: id,
    owner: { sessionId, cwd },
    kind,
    ...(pid === undefined ? {} : { pid }),
  };
}

function parseIndex(text: string): ProfilerRecordingEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return invalidIndex();
  }
  const { version, entries } = record(
    data,
    ["version", "entries"],
    invalidIndex,
  );
  if (version !== 1 || !Array.isArray(entries) || entries.length > maxEntries)
    return invalidIndex();
  const seen = new Set<string>();
  return entries.map((item) => {
    const fields = record(
      item,
      ["traceId", "owner", "pid", "kind", "createdAt"],
      invalidIndex,
    );
    const entry = entryFields(fields, invalidIndex);
    const { createdAt } = fields;
    if (
      typeof createdAt !== "number" ||
      !Number.isSafeInteger(createdAt) ||
      createdAt <= 0 ||
      createdAt > 8_640_000_000_000_000 ||
      seen.has(entry.traceId)
    )
      return invalidIndex();
    seen.add(entry.traceId);
    return { ...entry, createdAt };
  });
}

export class ProfilerRecordingLibrary {
  private readonly directory: string;
  private readonly queueKey: string;

  constructor(directory: string) {
    if (typeof directory !== "string" || !directory || directory.includes("\0"))
      unsafeStore();
    this.directory = path.resolve(directory);
    this.queueKey =
      process.platform === "win32"
        ? this.directory.toLowerCase()
        : this.directory;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = (queued.get(this.queueKey) ?? Promise.resolve()).then(fn);
    const tail = result.then(
      () => {},
      () => {},
    );
    queued.set(this.queueKey, tail);
    return result.finally(() => {
      if (queued.get(this.queueKey) === tail) queued.delete(this.queueKey);
    });
  }

  private async verifyDirectory(
    create: boolean,
  ): Promise<BigIntStats | undefined> {
    const root = path.parse(this.directory).root;
    const components = this.directory
      .slice(root.length)
      .split(path.sep)
      .filter(Boolean);
    let dir = root;
    let info = await lstat(dir, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink()) return unsafeStore();
    for (const name of components) {
      dir = path.join(dir, name);
      try {
        info = await lstat(dir, { bigint: true });
      } catch (error) {
        if (!missing(error)) throw error;
        if (!create) return undefined;
        await mkdir(dir, { mode: 0o700 }).catch(
          (mkdirError: NodeJS.ErrnoException) => {
            if (mkdirError.code !== "EEXIST") throw mkdirError;
          },
        );
        info = await lstat(dir, { bigint: true });
      }
      if (!info.isDirectory() || info.isSymbolicLink()) return unsafeStore();
    }
    return info;
  }

  private async checkDirectory(expected: BigIntStats) {
    const current = await this.verifyDirectory(false);
    if (!current || !sameIdentity(expected, current)) return unsafeStore();
  }

  private async read(directory: BigIntStats) {
    const file = path.join(this.directory, indexName);
    const info = await lstat(file, { bigint: true }).catch((error) => {
      if (!missing(error)) throw error;
      return undefined;
    });
    await this.checkDirectory(directory);
    if (!info) return { entries: [] as ProfilerRecordingEntry[], info };
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n)
      return unsafeStore();
    if (info.size <= 0n || info.size > maxIndexBytes) return invalidIndex();
    const fd = await open(
      file,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    try {
      const opened = await fd.stat({ bigint: true });
      if (
        !sameIdentity(info, opened) ||
        !opened.isFile() ||
        opened.nlink !== 1n
      )
        return unsafeStore();
      if (opened.size !== info.size) return invalidIndex();
      // One spare byte ensures a concurrently enlarged file cannot exceed the read budget.
      const buffer = Buffer.alloc(Number(info.size) + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await fd.read(
          buffer,
          length,
          buffer.length - length,
          length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== Number(info.size)) return invalidIndex();
      await this.checkIndex(directory, info);
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, length),
        );
      } catch {
        return invalidIndex();
      }
      return { entries: parseIndex(text), info };
    } finally {
      await fd.close();
    }
  }

  private async checkIndex(
    directory: BigIntStats,
    previous: BigIntStats | undefined,
  ) {
    await this.checkDirectory(directory);
    const current = await lstat(path.join(this.directory, indexName), {
      bigint: true,
    }).catch((error) => {
      if (!missing(error)) throw error;
      return undefined;
    });
    if (
      previous
        ? !current ||
          !sameIdentity(previous, current) ||
          !current.isFile() ||
          current.nlink !== 1n ||
          current.size !== previous.size ||
          current.mtimeNs !== previous.mtimeNs
        : current !== undefined
    )
      return unsafeStore();
  }

  private async write(
    directory: BigIntStats,
    previous: BigIntStats | undefined,
    entries: ProfilerRecordingEntry[],
  ) {
    const raw = JSON.stringify({ version: 1, entries }) + "\n";
    if (Buffer.byteLength(raw) > maxIndexBytes) return invalidIndex();
    const file = path.join(this.directory, indexName);
    const temp = file + "." + randomUUID() + ".tmp";
    await this.checkDirectory(directory);
    const fd = await open(temp, "wx", 0o600);
    let created: BigIntStats | undefined;
    let committed = false;
    try {
      try {
        created = await fd.stat({ bigint: true });
        await fd.writeFile(raw, "utf8");
        await fd.sync();
      } finally {
        await fd.close();
      }
      await this.checkIndex(directory, previous);
      const current = await lstat(temp, { bigint: true });
      if (
        !sameIdentity(created, current) ||
        !current.isFile() ||
        current.nlink !== 1n
      )
        return unsafeStore();
      await rename(temp, file);
      committed = true;
    } finally {
      // Do not clean up through a replaced directory or unlink a replacement file.
      if (created && !committed) {
        const expected = created;
        await this.checkDirectory(directory)
          .then(async () => {
            const current = await lstat(temp, { bigint: true });
            if (sameIdentity(expected, current)) await unlink(temp);
          })
          .catch(() => {});
      }
    }
  }

  async list(): Promise<ProfilerRecordingEntry[]> {
    return this.enqueue(async () => {
      const dir = await this.verifyDirectory(false);
      return dir ? (await this.read(dir)).entries : [];
    });
  }

  async get(id: string): Promise<ProfilerRecordingEntry | undefined> {
    traceId(id, invalidInput);
    return (await this.list()).find((entry) => entry.traceId === id);
  }

  async put(input: ProfilerRecordingInput): Promise<ProfilerRecordingEntry> {
    const valid = entryFields(
      record(input, ["traceId", "owner", "pid", "kind"], invalidInput),
      invalidInput,
    );
    return this.enqueue(async () => {
      const dir = await this.verifyDirectory(true);
      if (!dir) return unsafeStore();
      const { entries, info } = await this.read(dir);
      const existing = entries.find((entry) => entry.traceId === valid.traceId);
      if (existing) {
        if (
          existing.owner.sessionId !== valid.owner.sessionId ||
          existing.owner.cwd !== valid.owner.cwd ||
          existing.kind !== valid.kind ||
          existing.pid !== valid.pid
        )
          return fail(
            "PROFILER_LIBRARY_CONFLICT",
            "该录制已登记为其他来源或元数据",
          );
        return existing;
      }
      if (entries.length >= maxEntries)
        return fail("PROFILER_LIMIT", "共享录制已满，请先移除不用的条目");
      const entry = { ...valid, createdAt: Date.now() };
      await this.write(dir, info, [entry, ...entries]);
      return entry;
    });
  }

  async remove(id: string): Promise<boolean> {
    traceId(id, invalidInput);
    return this.enqueue(async () => {
      const dir = await this.verifyDirectory(false);
      if (!dir) return false;
      const { entries, info } = await this.read(dir);
      const retained = entries.filter((entry) => entry.traceId !== id);
      if (retained.length === entries.length) return false;
      await this.write(dir, info, retained);
      return true;
    });
  }
}
