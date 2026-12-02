/** Compact model-facing evidence; never pass the native JSON through wholesale. */
export type ProfilerEvidenceKind = "cpu" | "memory" | "heap" | "network";

const memoryIntervalMs = 250;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
const finite = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const nonnegative = (value: unknown) => {
  const n = finite(value);
  return n !== null && n >= 0 ? n : null;
};
const integer = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
const flag = (value: unknown) => (typeof value === "boolean" ? value : null);

// Warnings are collector-owned messages, not a free-form text channel. Keep known
// native cautions (including bounded diagnostic counts); count unfamiliar ones.
const nativeWarnings = new Set([
  "所选区间样本较少；可合并相邻帧再分析。",
  "部分样本没有调用栈，只统计采样地址。",
  "ETL 有丢失事件，结果可能不完整。",
  "统计结果已达到样本、函数或线程数量上限。",
  "没有加载匹配的本地原生 PDB；未解析的地址显示模块及偏移。",
  "部分模块没有匹配的 PDB，仍显示模块及偏移。",
  "符号目录搜索不完整：有不可访问的子目录，或达到扫描上限。",
  "源码行统计已达到上限（最多收集 65,536 个不同指令位置，查询其中采样最多的 16,384 个）；未覆盖所有位置，排序不代表完整热点排名。",
  "未解析的堆栈地址显示模块及偏移，或原始地址；没有匹配的本地原生 PDB。",
  "部分堆栈模块没有匹配的本地原生 PDB，仍显示模块及偏移。",
  "PDB 目录扫描不完整。",
  "堆栈源码位置查询达到上限，剩余地址只显示函数或偏移。",
  "堆栈源码行映射到 ETL 中记录的地址；上层帧为返回地址，不保证精确指向调用指令。",
  "ETL 报告丢失事件，存活量、释放量和净变化仅反映可追踪的记录。",
  "ETL 事件被截断，存活量、释放量和净变化可能不完整。",
  "ETL 事件时间乱序，无法可靠重放堆分配生命周期。",
  "ETL 缺少确认所选进程实例的进程启动或起始快照事件，未按 PID 推测堆数据。",
  "截至 B 未在所选进程实例中找到可用的 Windows HeapAlloc/Realloc/Free 事件；不能把无记录解释为零分配。",
  "只统计 ETL 中观察到的生命周期，不是进程堆的完整快照；录制或堆事件启用前已存在的块通常不可追溯。",
  "该进程在录制开始时已存在，初始堆状态未知。",
  "所选区间部分超出该进程实例的生命周期。",
  "部分堆分配没有 ETL 分配栈，归入无栈项；不使用 CPU 采样栈替代。",
  "字节总数超出客户端整数精确表示范围，显示值可能舍入。",
  "ETL 缺少确认所选进程实例的进程启动或起始快照事件，未按 PID 推测网络数据。",
  "所选进程实例和区间内没有可用的网络收发事件；可能未采集网络数据，也可能没有发生可记录的收发。",
  "ETL 存在事件丢失或被截断，统计可能不完整。",
  "已跳过无法识别或不完整的网络事件格式。",
  "对端统计达到容量上限，排名可能不完整；区间与分桶总量仍包含已匹配事件。",
]);
const countedWarningPatterns = [
  /^堆事件达到 [0-9,.   ]{1,12} 条处理上限，未重放到 B；可选择更早的 B 或使用更短的 ETL。$/u,
  /^跳过 [0-9]{1,9} 个格式不受支持的堆生命周期事件，已丢弃此前无法继续确认的存活项。$/u,
  /^有 [0-9]{1,9} 个操作找不到匹配的原分配或发生地址冲突；无法确认的原始字节不计入移除。$/u,
  /^部分分配栈仅显示距分配点最近的 [0-9]{1,3} 层。$/u,
  /^仅显示前 [0-9]{1,3} 组分配栈；总量包含未显示的组。$/u,
];

function projection() {
  let truncated = false;
  let redacted = false;
  const selected = <T>(total: number, items: T[]) => {
    const omitted = total - items.length;
    truncated ||= omitted > 0;
    return { total, omitted, items };
  };
  const take = <T>(
    value: unknown,
    limit: number,
    map: (entry: unknown) => T,
  ) => {
    const entries = array(value);
    return selected(entries.length, entries.slice(0, limit).map(map));
  };
  function label(value: unknown) {
    if (typeof value !== "string" || !value.trim()) return null;
    // Reject path-bearing or multiline symbol labels rather than leak a path.
    if (
      /[\\/\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]|\.etlx?\b|^[a-z]:(?!:)/i.test(
        value,
      )
    ) {
      redacted = true;
      return null;
    }
    if (value.length <= 96) return value;
    truncated = true;
    return `${value.slice(0, 95)}…`;
  }
  const file = (value: unknown) =>
    typeof value === "string" ? label(value.split(/[\\/]/u).at(-1)) : null;
  function heapFrame(value: unknown) {
    if (typeof value !== "string") return { symbol: null, source: null };
    const match = /^(.*?) \((.+):([0-9]{1,10})\)$/u.exec(value);
    if (!match) return { symbol: label(value), source: null };
    const sourceFile = file(match[2]);
    const line = integer(Number(match[3]));
    return {
      symbol: label(match[1]),
      source: sourceFile && line ? { file: sourceFile, line } : null,
    };
  }
  function warnings(value: unknown, kind: ProfilerEvidenceKind) {
    const entries = array(value);
    const known = entries.filter(
      (entry): entry is string =>
        typeof entry === "string" &&
        entry.length <= 160 &&
        (nativeWarnings.has(entry) ||
          (kind === "heap" &&
            countedWarningPatterns.some((pattern) => pattern.test(entry)))),
    );
    const unrecognized = entries.length - known.length;
    redacted ||= unrecognized > 0;
    return { ...selected(entries.length, known.slice(0, 16)), unrecognized };
  }
  return {
    selected,
    take,
    label,
    file,
    heapFrame,
    warnings,
    flags: () => ({ truncated, redacted }),
  };
}

const windowOf = (raw: Record<string, unknown>) => ({
  startMs: nonnegative(raw.startMs),
  endMs: nonnegative(raw.endMs),
});

function summarizeCpu(
  raw: Record<string, unknown>,
  project: ReturnType<typeof projection>,
) {
  const samples = integer(raw.samples);
  const mainThreadId = integer(raw.mainThreadId);
  const allThreads = array(raw.threads).map(record);
  const threads = allThreads.slice(0, 4);
  const main =
    mainThreadId === null
      ? undefined
      : allThreads.find((row) => row.tid === mainThreadId);
  if (main && !threads.includes(main)) threads.push(main);
  return {
    available: samples === null ? null : samples > 0,
    window: windowOf(raw),
    samples,
    stackSamples: integer(raw.stackSamples),
    intervalMs: nonnegative(raw.intervalMs),
    mainThreadId,
    matchedPdbs: integer(raw.matchedPdbs),
    matchedSymbolModules: project.take(
      raw.matchedSymbolModules,
      4,
      project.label,
    ),
    unmatchedSymbolModules: project.take(
      raw.unmatchedSymbolModules,
      4,
      project.label,
    ),
    sourceLines: project.take(raw.sourceLines, 8, (entry) => {
      const row = record(entry);
      return {
        file: project.file(row.file),
        line: integer(row.line),
        samples: integer(row.samples),
        function: project.label(row.function),
      };
    }),
    threads: project.selected(
      allThreads.length,
      threads.map((thread) => {
        const functions = array(thread.functions).map(record);
        const topSelf = [...functions]
          .sort((a, b) => (integer(b.self) ?? -1) - (integer(a.self) ?? -1))
          .slice(0, 3);
        const top = [...new Set([...functions.slice(0, 3), ...topSelf])];
        return {
          tid: integer(thread.tid),
          samples: integer(thread.samples),
          topFunctionsByInclusiveOrSelf: project.selected(
            functions.length,
            top.map((row) => ({
              name: project.label(row.name),
              inclusive: integer(row.inclusive),
              self: integer(row.self),
            })),
          ),
          stacks: project.take(thread.stacks, 1, (entry) => {
            const row = record(entry);
            const frames = array(row.frames);
            return {
              samples: integer(row.samples),
              framesNearestSample: project.selected(
                frames.length,
                frames.slice(-6).map(project.label),
              ),
            };
          }),
        };
      }),
    ),
  };
}

function evenlySpaced<T>(entries: T[], limit: number) {
  return entries.length <= limit
    ? entries
    : Array.from(
        { length: limit },
        (_, i) => entries[Math.round((i * (entries.length - 1)) / (limit - 1))],
      );
}

function summarizeMemory(
  raw: Record<string, unknown>,
  project: ReturnType<typeof projection>,
) {
  const durationMs = integer(raw.durationMs);
  const missedSamples = integer(raw.missedSamples);
  const sampleSlots =
    durationMs !== null &&
    durationMs >= 5_000 &&
    durationMs <= 15_000 &&
    durationMs % 1_000 === 0
      ? durationMs / memoryIntervalMs
      : null;
  const input = array(raw.samples);
  const samples: {
    elapsedMs: number;
    workingSetBytes: number;
    privateBytes: number;
  }[] = [];
  const gaps: { startMs: number; endMs: number; missedSamples: number }[] = [];
  let nextSlot = 0;
  function gap(afterSlot: number) {
    if (afterSlot > nextSlot)
      gaps.push({
        startMs: nextSlot * memoryIntervalMs,
        endMs: afterSlot * memoryIntervalMs,
        missedSamples: afterSlot - nextSlot,
      });
  }
  if (sampleSlots !== null) {
    for (const entry of input) {
      const row = record(entry);
      const elapsedMs = integer(row.elapsedMs);
      const workingSetBytes = integer(row.workingSetBytes);
      const privateBytes = integer(row.privateBytes);
      if (
        elapsedMs === null ||
        workingSetBytes === null ||
        privateBytes === null
      )
        continue;
      const slot = Math.floor(elapsedMs / memoryIntervalMs);
      if (slot < nextSlot || slot >= sampleSlots) continue;
      gap(slot);
      nextSlot = slot + 1;
      samples.push({ elapsedMs, workingSetBytes, privateBytes });
    }
    gap(sampleSlots);
  }
  const accepted =
    Array.isArray(raw.samples) &&
    sampleSlots !== null &&
    missedSamples !== null &&
    samples.length === input.length &&
    samples.length + missedSamples === sampleSlots;
  const peak = (metric: "workingSetBytes" | "privateBytes") =>
    samples.reduce<(typeof samples)[number] | null>(
      (best, sample) =>
        best === null || sample[metric] > best[metric] ? sample : best,
      null,
    );
  return {
    available: accepted && samples.length > 0,
    durationMs: accepted ? durationMs : null,
    intervalMs: memoryIntervalMs,
    missedSamples: accepted ? missedSamples : null,
    sampleCount: accepted ? samples.length : null,
    first: accepted ? (samples[0] ?? null) : null,
    last: accepted ? (samples.at(-1) ?? null) : null,
    workingSetPeak: accepted ? peak("workingSetBytes") : null,
    privateBytesPeak: accepted ? peak("privateBytes") : null,
    trend: accepted
      ? project.selected(samples.length, evenlySpaced(samples, 8))
      : null,
    gaps: accepted ? project.take(gaps, 8, (entry) => entry) : null,
    warnings: !accepted
      ? ["没有可用的保存内存采样序列。"]
      : samples.length === 0
        ? ["全部采样时隙均漏采，无法计算内存峰值。"]
        : (missedSamples ?? 0) > 0
          ? ["存在漏采；峰值是已采样最大值，不能排除两次采样间存在更高值。"]
          : [],
  };
}

function heapBytes(value: unknown) {
  const row = record(value);
  return {
    retainedBytes: nonnegative(row.retainedBytes),
    temporaryBytes: nonnegative(row.temporaryBytes),
    removedBytes: nonnegative(row.removedBytes),
    netBytes: finite(row.netBytes),
  };
}

function summarizeHeap(
  raw: Record<string, unknown>,
  project: ReturnType<typeof projection>,
) {
  const available = flag(raw.available);
  return {
    available,
    window: windowOf(raw),
    partial: flag(raw.partial),
    events: integer(raw.events),
    eventsLost: integer(raw.eventsLost),
    missingStacks: integer(raw.missingStacks),
    unmatchedOperations: integer(raw.unmatchedOperations),
    unsupportedEvents: integer(raw.unsupportedEvents),
    totals: available === true ? heapBytes(raw.totals) : null,
    rows:
      available === true
        ? project.take(raw.rows, 8, (entry) => {
            const row = record(entry);
            const stack = array(row.stack);
            return {
              ...heapBytes(row),
              framesNearestAllocation: project.selected(
                stack.length,
                stack.slice(-6).map(project.heapFrame),
              ),
            };
          })
        : null,
  };
}

function networkBytes(row: Record<string, unknown>) {
  return {
    sentBytes: nonnegative(row.sentBytes),
    receivedBytes: nonnegative(row.receivedBytes),
  };
}

function summarizeNetwork(
  raw: Record<string, unknown>,
  project: ReturnType<typeof projection>,
) {
  const available = flag(raw.available);
  const buckets = array(raw.buckets).map(record);
  const peakBucket = (key: "sentBytes" | "receivedBytes") => {
    let peak: Record<string, unknown> | undefined;
    for (const bucket of buckets) {
      if ((nonnegative(bucket[key]) ?? -1) > (nonnegative(peak?.[key]) ?? -1))
        peak = bucket;
    }
    return peak;
  };
  const bucketSummary = (bucket: Record<string, unknown>) => ({
    ...windowOf(bucket),
    ...networkBytes(bucket),
  });
  const peakSent = peakBucket("sentBytes");
  const peakReceived = peakBucket("receivedBytes");
  return {
    available,
    window: {
      startMs: nonnegative(raw.startMs) ?? nonnegative(buckets[0]?.startMs),
      endMs: nonnegative(raw.endMs) ?? nonnegative(buckets.at(-1)?.endMs),
    },
    totals: available === true ? networkBytes(raw) : null,
    peakSentBucket:
      available === true && peakSent ? bucketSummary(peakSent) : null,
    peakReceivedBucket:
      available === true && peakReceived ? bucketSummary(peakReceived) : null,
    sampledBuckets:
      available === true
        ? project.selected(
            buckets.length,
            evenlySpaced(buckets, 8).map(bucketSummary),
          )
        : null,
    topPeersWithoutEndpoints:
      available === true
        ? project.take(raw.peers, 6, (entry) => {
            const peer = record(entry);
            return {
              protocol:
                peer.protocol === "TCP" || peer.protocol === "UDP"
                  ? peer.protocol
                  : null,
              ...networkBytes(peer),
            };
          })
        : null,
  };
}

export function summarizeProfilerEvidence(
  kind: ProfilerEvidenceKind,
  input: unknown,
): unknown {
  const raw = record(input);
  const project = projection();
  const base = { kind, textTrust: "untrusted-data" };
  if (kind === "memory") {
    return {
      ...base,
      source: "saved-process-memory-samples",
      scope: "whole-capture",
      ...summarizeMemory(raw, project),
      ...project.flags(),
    };
  }
  const source =
    kind === "cpu"
      ? "etl-sampled-profile"
      : kind === "heap"
        ? "etl-heap-events"
        : "etl-network-events";
  const data =
    kind === "cpu"
      ? summarizeCpu(raw, project)
      : kind === "heap"
        ? summarizeHeap(raw, project)
        : summarizeNetwork(raw, project);
  return {
    ...base,
    source,
    scope: "selected-etl-interval",
    ...data,
    warnings: project.warnings(raw.warnings, kind),
    ...project.flags(),
  };
}
