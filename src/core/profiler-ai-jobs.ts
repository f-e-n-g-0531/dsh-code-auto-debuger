import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  opendir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export type ProfilerAiScope = Readonly<{
  traceId: string;
  processIndex: number;
  startMs: number;
  endMs: number;
  focus: "cpu" | "heap" | "memory" | "network";
  pdbDir: string;
}>;

export type ProfilerAiSelection = ProfilerAiScope &
  Readonly<{ provider: string; model: string; reasoningEffort?: string }>;

export type ProfilerAiJob = Readonly<{
  id: string;
  selection: ProfilerAiSelection;
  status:
    | "queued"
    | "collecting"
    | "generating"
    | "completed"
    | "failed"
    | "interrupted";
  createdAt: number;
  updatedAt: number;
  result?: string;
  error?: string;
}>;

const maxAgeMs = 30 * 24 * 3600_000;
const maxJobs = 256;
const maxSnapshotBytes = 512 * 1024;
const maxResultBytes = 64 * 1024;
const modelFailure: Record<string, string> = {
  ROUTE: "当前模型不可用，请检查会话模型配置。",
  AUTH: "模型认证失败，请检查登录或 API 配置。",
  RATE_LIMIT: "模型请求过于频繁，请稍后再试。",
  QUOTA: "模型额度不足，请检查额度。",
  CONTEXT: "选区证据超出模型上下文，请缩小时间范围。",
  PROVIDER: "模型服务调用失败，请稍后再试。",
  REFUSED: "模型拒绝生成本次诊断。",
  ABORTED: "模型请求已中止。",
  INCOMPLETE: "模型响应未完整结束，请重试。",
  MAX_TOKENS: "模型输出达到上限，请缩小时间范围。",
  TOOLS: "模型返回了不支持的工具调用，请重试。",
  EMPTY: "模型未返回诊断正文，请重试。",
  FORMAT: "诊断格式不完整，请重试。",
  REFERENCE: "报告的事件引用无法核实，请重试。",
  RESULT_LIMIT: "报告和完整调用栈超过上限，请缩小时间范围。",
};
const maxRecordBytes = 448 * 1024;
const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const traceIdPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/iu;
const jobSuffix = ".job.json";
const interrupted = "诊断已中断，不会自动重新发送模型请求。";

function row(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function scopeOf(value: unknown): ProfilerAiScope {
  const { traceId, processIndex, startMs, endMs, focus, pdbDir } = row(value);
  if (
    typeof traceId !== "string" ||
    !traceIdPattern.test(traceId) ||
    typeof processIndex !== "number" ||
    !Number.isSafeInteger(processIndex) ||
    processIndex < 0 ||
    processIndex > 0x7fffffff ||
    typeof startMs !== "number" ||
    !Number.isFinite(startMs) ||
    startMs < 0 ||
    typeof endMs !== "number" ||
    !Number.isFinite(endMs) ||
    endMs > maxAgeMs ||
    startMs >= endMs ||
    (focus !== "cpu" &&
      focus !== "heap" &&
      focus !== "memory" &&
      focus !== "network") ||
    typeof pdbDir !== "string" ||
    pdbDir.length > 4096 ||
    /[\x00-\x1f]/u.test(pdbDir)
  )
    throw Error("性能诊断选区无效。");
  return {
    traceId,
    processIndex,
    startMs,
    endMs,
    focus,
    pdbDir: pdbDir.trim(),
  };
}

function selectionOf(value: unknown): ProfilerAiSelection {
  const { provider, model, reasoningEffort } = row(value);
  if (
    typeof provider !== "string" ||
    provider.length > 256 ||
    !provider.trim() ||
    typeof model !== "string" ||
    model.length > 512 ||
    !model.trim() ||
    /[\x00-\x1f\x7f]/u.test(provider) ||
    /[\x00-\x1f\x7f]/u.test(model) ||
    (reasoningEffort !== undefined &&
      (typeof reasoningEffort !== "string" ||
        !reasoningEffort.trim() ||
        reasoningEffort.length > 64 ||
        /[\x00-\x1f\x7f]/u.test(reasoningEffort)))
  )
    throw Error("性能诊断模型无效。");
  return Object.freeze({
    ...scopeOf(value),
    provider,
    model,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  });
}

function sameScope(a: ProfilerAiScope, b: ProfilerAiScope) {
  return (
    a.traceId === b.traceId &&
    a.processIndex === b.processIndex &&
    a.startMs === b.startMs &&
    a.endMs === b.endMs &&
    a.focus === b.focus &&
    a.pdbDir === b.pdbDir
  );
}

function activeStatus(status: ProfilerAiJob["status"]) {
  return (
    status === "queued" || status === "collecting" || status === "generating"
  );
}

function storedJob(value: unknown, id: string): ProfilerAiJob | undefined {
  const { version, selection, status, createdAt, updatedAt, result, error } =
    row(value);
  if (
    version !== 1 ||
    row(value).id !== id ||
    typeof createdAt !== "number" ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0 ||
    typeof updatedAt !== "number" ||
    !Number.isSafeInteger(updatedAt) ||
    updatedAt < createdAt
  )
    return;
  const base = { id, selection: selectionOf(selection), createdAt, updatedAt };
  switch (status) {
    case "queued":
    case "collecting":
    case "generating":
      return { ...base, status };
    case "interrupted":
      return { ...base, status, error: interrupted };
    case "failed":
      if (typeof error === "string" && error.length <= 256)
        return { ...base, status, error };
      return;
    case "completed":
      if (
        typeof result === "string" &&
        result.trim() &&
        Buffer.byteLength(result) <= maxResultBytes
      )
        return { ...base, status, result };
      return;
  }
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function atomicWrite(file: string, content: string) {
  const temporary = path.join(path.dirname(file), `${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    // On Windows an antivirus or concurrent reader may briefly hold the
    // destination against replacement. Retry only local sharing failures.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== "win32" ||
          attempt >= 4 ||
          (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")
        )
          throw error;
        await delay(5 * (attempt + 1));
      }
    }
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function readRecord(file: string): Promise<string | undefined> {
  try {
    const expected = await lstat(file);
    if (!expected.isFile() || expected.size > maxRecordBytes) return;
    const handle = await open(file, "r");
    try {
      const actual = await handle.stat();
      if (
        !actual.isFile() ||
        actual.size > maxRecordBytes ||
        expected.dev !== actual.dev ||
        expected.ino !== actual.ino
      )
        return;
      const buffer = Buffer.allocUnsafe(actual.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          offset,
          buffer.length - offset,
          offset,
        );
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset === actual.size) return buffer.toString("utf8", 0, offset);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

function snapshot(selection: ProfilerAiSelection, evidence: unknown) {
  // Stop before arbitrarily large serializer output; the final byte check also
  // counts JSON escapes. Non-JSON values must not silently disappear.
  let bytes = 0;
  const input = JSON.stringify(
    { version: 1, selection, evidence },
    (key, value: unknown) => {
      bytes += 1 + Buffer.byteLength(key);
      if (typeof value === "string") bytes += Buffer.byteLength(value);
      else if (typeof value === "number") {
        if (!Number.isFinite(value)) throw Error("Evidence is not JSON data");
      } else if (
        value !== null &&
        typeof value !== "boolean" &&
        typeof value !== "object"
      ) {
        throw Error("Evidence is not JSON data");
      }
      if (bytes > maxSnapshotBytes)
        throw Error("Evidence exceeds the snapshot limit");
      return value;
    },
  );
  if (Buffer.byteLength(input) > maxSnapshotBytes)
    throw Error("Evidence exceeds the snapshot limit");
  return input;
}

async function abortable<T>(
  signal: AbortSignal,
  invoke: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let aborted: () => void = () => {};
  const stopped = new Promise<never>((_, reject) => {
    aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
  });
  try {
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return invoke();
    });
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener("abort", aborted);
  }
}

/** One instance owns one dedicated profile subdirectory; authorization belongs to its caller. */
export class ProfilerAiJobs {
  private active?: {
    id: string;
    job?: ProfilerAiJob;
    controller: AbortController;
    done: Promise<void>;
  };
  private disposed = false;

  constructor(
    private readonly directory: string,
    private readonly collect: (
      selection: ProfilerAiSelection,
      signal: AbortSignal,
    ) => Promise<unknown>,
    private readonly generate: (
      selection: ProfilerAiSelection,
      evidence: unknown,
      signal: AbortSignal,
    ) => Promise<string>,
  ) {
    if (
      !path.isAbsolute(directory) ||
      path.resolve(directory) === path.parse(directory).root
    )
      throw Error("性能诊断存储应使用配置档子目录的绝对路径。");
    this.directory = path.resolve(directory);
  }

  async start(selection: ProfilerAiSelection): Promise<ProfilerAiJob> {
    if (this.disposed) throw Error("性能诊断服务已关闭。");
    if (this.active) throw Error("已有一项性能诊断正在处理。");
    const now = Date.now();
    const job: ProfilerAiJob = Object.freeze({
      id: randomUUID(),
      selection: selectionOf(selection),
      status: "queued",
      createdAt: now,
      updatedAt: now,
    });
    const controller = new AbortController();
    const ready = this.initialize(job, controller.signal);
    const done = ready
      .then(
        () => this.run(job, controller.signal),
        () => {}, // start reports an initialization failure; model was not called.
      )
      .finally(() => {
        this.active = undefined;
      });
    this.active = { id: job.id, controller, done };
    await ready;
    return job;
  }

  async get(id: string): Promise<ProfilerAiJob | undefined> {
    if (
      typeof id !== "string" ||
      !idPattern.test(id) ||
      !(await this.verifyDirectory())
    )
      return;
    return this.readJob(id);
  }

  async list(selection: ProfilerAiScope): Promise<ProfilerAiJob[]> {
    const scope = scopeOf(selection);
    return this.listMatching((entry) => sameScope(entry, scope));
  }

  async listRecording(traceId: string): Promise<ProfilerAiJob[]> {
    if (typeof traceId !== "string" || !traceIdPattern.test(traceId))
      throw Error("性能诊断录制标识无效。");
    return this.listMatching((entry) => entry.traceId === traceId);
  }

  private async listMatching(
    match: (selection: ProfilerAiSelection) => boolean,
  ) {
    if (!(await this.verifyDirectory())) return [];
    const jobs: ProfilerAiJob[] = [];
    for (const id of await this.jobIds()) {
      const job = await this.readJob(id);
      if (job && match(job.selection)) jobs.push(job);
    }
    return jobs.sort(
      (a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id),
    );
  }

  async dispose() {
    this.disposed = true;
    const active = this.active;
    active?.controller.abort();
    await active?.done;
  }

  private recordPath(id: string) {
    return path.join(this.directory, `${id}${jobSuffix}`);
  }

  private async verifyDirectory() {
    try {
      if (!(await lstat(this.directory)).isDirectory())
        throw Error("性能诊断存储不是普通目录。");
      await this.verifyCanonical(this.directory);
      return true;
    } catch (error) {
      if (missing(error)) return false;
      throw error;
    }
  }

  private async verifyCanonical(directory: string) {
    const actual = await realpath(directory);
    const same =
      process.platform === "win32"
        ? actual.toLowerCase() === directory.toLowerCase()
        : actual === directory;
    if (!same) throw Error("性能诊断存储不能经过目录链接。");
  }

  private async jobIds() {
    const ids: string[] = [];
    for await (const entry of await opendir(this.directory)) {
      if (!entry.name.endsWith(jobSuffix)) continue;
      const id = entry.name.slice(0, -jobSuffix.length);
      if (!idPattern.test(id)) continue;
      ids.push(id);
      if (ids.length > maxJobs) throw Error("性能诊断历史已超过容量上限。");
    }
    return ids;
  }

  private async readJob(id: string) {
    // Read the last committed live snapshot from memory instead of holding a
    // Windows file handle against the worker’s next atomic replacement.
    const active = this.active;
    if (active?.id === id) return active.job;
    const text = await readRecord(this.recordPath(id));
    if (text === undefined) return;
    try {
      const job = storedJob(JSON.parse(text), id);
      if (job && activeStatus(job.status))
        return { ...job, status: "interrupted" as const, error: interrupted };
      return job;
    } catch {
      return; // One invalid record must not hide the rest of the history.
    }
  }

  private async initialize(job: ProfilerAiJob, signal: AbortSignal) {
    // The host must create and authorize the parent profile directory first.
    await this.verifyCanonical(path.dirname(this.directory));
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!(await this.verifyDirectory())) throw Error("性能诊断存储不可用。");
    if ((await this.jobIds()).length >= maxJobs)
      throw Error("性能诊断历史已达到容量上限。");
    signal.throwIfAborted();
    await this.save(job);
  }

  private async save(job: ProfilerAiJob) {
    await this.write(
      this.recordPath(job.id),
      JSON.stringify({ version: 1, ...job }),
    );
    if (this.active) this.active.job = Object.freeze(job);
  }

  private async write(file: string, content: string) {
    if (!(await this.verifyDirectory())) throw Error("性能诊断存储不可用。");
    await atomicWrite(file, content);
  }

  private async run(job: ProfilerAiJob, signal: AbortSignal) {
    const update = (
      status: ProfilerAiJob["status"],
      extra?: { result?: string; error?: string },
    ) => {
      return this.save({
        ...job,
        status,
        ...extra,
        updatedAt: Math.max(job.createdAt, Date.now()),
      });
    };
    let failure = "未能采集性能诊断数据。";
    let generating = false;
    try {
      signal.throwIfAborted();
      await update("collecting");
      const evidence = await abortable(signal, () =>
        this.collect(job.selection, signal),
      );
      signal.throwIfAborted();

      failure = "性能诊断数据无法保存，或超出大小上限。";
      const input = snapshot(job.selection, evidence);
      await this.write(
        path.join(this.directory, `${job.id}.input.json`),
        input,
      );
      signal.throwIfAborted();
      await update("generating");

      failure = "模型未返回有效的性能诊断结果，或结果超出大小上限。";
      generating = true;
      const staged: { evidence: unknown } = JSON.parse(input);
      const result = await abortable(signal, () =>
        this.generate(job.selection, staged.evidence, signal),
      );
      signal.throwIfAborted();
      if (
        typeof result !== "string" ||
        Buffer.byteLength(result) > maxResultBytes ||
        !result.trim()
      )
        throw Error("Invalid model result");
      generating = false;
      failure = "未能保存性能诊断结果。";
      await update("completed", { result });
    } catch (error) {
      const code = row(error).code;
      const suffix =
        typeof code === "string" && code.startsWith("PROFILER_MODEL_")
          ? code.slice("PROFILER_MODEL_".length)
          : "";
      if (generating && Object.hasOwn(modelFailure, suffix))
        failure = modelFailure[suffix];
      // If storage itself failed, keep the last durable state. A resulting
      // orphaned active record is exposed as interrupted, never replayed.
      const final = signal.aborted
        ? update("interrupted", { error: interrupted })
        : update("failed", { error: failure });
      await final.catch(() => {});
    }
  }
}
