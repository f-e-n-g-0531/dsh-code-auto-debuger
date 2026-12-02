import React, { useEffect, useRef, useState } from "react";
import { RpcError, errorText, type Connection, type Data } from "./protocol.js";
import { styles } from "./styles.js";
import { ProfilerReport } from "./profiler-report.js";
import {
  HeapDetails,
  NetworkDetails,
  type HeapResult,
  type NetworkResult,
} from "./trace-details.js";

type ModelRoute = { provider: string; model: string; reasoningEffort?: string };
type SharedRecording = {
  traceId: string;
  pid?: number;
  kind: string;
  createdAt: number | string;
};
type ProfilerAiJob = {
  id: string;
  selection?: ModelRoute & {
    processIndex: number;
    startMs: number;
    endMs: number;
    focus: "cpu" | "memory" | "heap" | "network";
  };
  status: string;
  result?: string;
  error?: string;
};
const activeAiJob = (job?: ProfilerAiJob) =>
  job?.status === "queued" ||
  job?.status === "collecting" ||
  job?.status === "generating";
const validSharedPdb = (value: string) => !value || /^[a-z]:[\\/]/i.test(value);
type RunningProcess = { pid: number; name: string; startTicks: string };
const processKey = (p: RunningProcess) => p.pid + ":" + p.startTicks;
const eligibleName = (name: string) => name.toLowerCase().replace(/\.exe$/, "");
function matchesProcess(p: RunningProcess, query: string) {
  if (!query) return true;
  if (/^\d+$/.test(query) && String(p.pid).includes(query)) return true;
  const term = eligibleName(query);
  if (!term) return false;
  let index = 0;
  for (const char of eligibleName(p.name)) {
    if (char === term[index] && ++index === term.length) return true;
  }
  return false;
}
type Proc = {
  index: number;
  pid: number;
  name: string;
  startMs: number;
  endMs: number;
};
type Stream = { swapChain: string; presents: number[] };
type MemoryRecording = {
  durationMs: number;
  missedSamples: number;
  samples: {
    elapsedMs: number;
    workingSetBytes: number;
    privateBytes: number;
  }[];
};
const memoryMiB = (bytes: number) => (bytes / 1048576).toFixed(2) + " MiB";

function MemorySection({
  memory,
  target,
}: {
  memory?: MemoryRecording;
  target?: Proc;
}) {
  const title = target ? `${target.name} · PID ${target.pid}` : undefined;
  const [aIndex, setAIndex] = useState(0);
  const [bIndex, setBIndex] = useState<number>();
  if (!memory || !memory.samples.length)
    return (
      <section className="ad-card" aria-label="进程内存">
        <h2>进程内存</h2>
        <p>
          {memory
            ? `本次录制未取得有效内存样本（${memory.missedSamples} 次未取得数据）。`
            : "此记录没有内存样本。请使用当前版本重新录制；导入 ETL 不会补采。"}
        </p>
      </section>
    );
  const { samples, durationMs, missedSamples } = memory;
  const metrics = [
    {
      key: "workingSetBytes",
      label: "工作集",
      description: "当前驻留在物理内存中的页，包含共享页。",
    },
    {
      key: "privateBytes",
      label: "私有字节",
      description: "该进程独占的已提交内存，不一定驻留在 RAM。",
    },
  ] as const;
  const scale = Math.max(
    1,
    ...samples.map((s) => Math.max(s.privateBytes, s.workingSetBytes)),
  );
  const endIndex = bIndex ?? samples.length - 1;
  const first = samples[aIndex],
    last = samples[endIndex];
  const ordered = first && last && aIndex < endIndex;
  const window = ordered ? samples.slice(aIndex, endIndex + 1) : [];
  const missing = ordered
    ? Math.floor(last.elapsedMs / 250) -
      Math.floor(first.elapsedMs / 250) +
      1 -
      window.length
    : 0;
  const formatSample = (s: MemoryRecording["samples"][number]) =>
    `${s.elapsedMs} ms`;
  return (
    <section className="ad-card" aria-label="进程内存">
      <h2>进程内存 · 整段录制</h2>
      {title && <p>采样进程：{title}</p>}
      <p>
        约每 250 ms 采样一次 · {samples.length} 个有效样本 ·{" "}
        {(durationMs / 1000).toFixed(2)} 秒
        {missedSamples > 0 && ` · ${missedSamples} 次采样未取得数据`}
      </p>
      {samples.length > 1 && (
        <>
          <h3>内存 A/B 对比</h3>
          <div className="ad-row">
            <label>
              基线 A
              <select
                value={aIndex}
                onChange={(e) => setAIndex(Number(e.target.value))}
              >
                {samples.map((s, i) => (
                  <option key={s.elapsedMs} value={i}>
                    {formatSample(s)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              对比 B
              <select
                value={endIndex}
                onChange={(e) => setBIndex(Number(e.target.value))}
              >
                {samples.map((s, i) => (
                  <option key={s.elapsedMs} value={i}>
                    {formatSample(s)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                setAIndex(0);
                setBIndex(undefined);
              }}
            >
              重置为首末样本
            </button>
          </div>
          <p role="status">
            {ordered
              ? `A 到 B：${last.elapsedMs - first.elapsedMs} ms · ${window.length} 个有效样本 · ${missing} 个采样点缺失`
              : "请选择晚于 A 的 B。"}
          </p>
        </>
      )}
      {samples.length === 1 && <p>有效样本不足两个，无法进行 A/B 对比。</p>}
      {ordered && (
        <div
          className="ad-profiler-table-wrap"
          role="region"
          aria-label="内存对比表滚动区"
          tabIndex={0}
        >
          <table className="ad-profiler-table" aria-label="进程内存 A/B 对比">
            <thead>
              <tr>
                <th scope="col">指标</th>
                <th scope="col">A</th>
                <th scope="col">B</th>
                <th scope="col">变化（B − A）</th>
                <th scope="col">区间采样峰值</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map(({ key, label }) => {
                const change = last[key] - first[key];
                return (
                  <tr key={key}>
                    <th scope="row">{label}</th>
                    <td>{memoryMiB(first[key])}</td>
                    <td>{memoryMiB(last[key])}</td>
                    <td>{(change > 0 ? "+" : "") + memoryMiB(change)}</td>
                    <td>{memoryMiB(Math.max(...window.map((s) => s[key])))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {samples.length > 1 && (
        <figure className="ad-memory-chart">
          <svg
            viewBox="0 0 600 110"
            role="img"
            aria-label="工作集和私有字节随录制时间的变化"
          >
            <title>进程内存趋势（共用纵轴，起点为 0 MiB）</title>
            <path
              d="M 0 0 V 108 H 600"
              fill="none"
              stroke="currentColor"
              opacity={0.4}
            />
            {ordered &&
              [first, last].map((s, i) => {
                const x = 5 + (s.elapsedMs / durationMs) * 590;
                return (
                  <g key={i}>
                    <line
                      x1={x}
                      x2={x}
                      y1={i === 0 ? 15 : 28}
                      y2={108}
                      stroke="currentColor"
                      opacity={0.5}
                      strokeDasharray="2 3"
                    />
                    <text
                      x={x}
                      y={i === 0 ? 13 : 26}
                      textAnchor={x > 565 ? "end" : "start"}
                      fill="currentColor"
                    >
                      {i === 0 ? "A" : "B"}
                    </text>
                  </g>
                );
              })}
            {metrics.map(({ key }, i) => {
              const segments: [number, number][][] = [];
              samples.forEach((s, j) => {
                if (
                  j === 0 ||
                  Math.floor(s.elapsedMs / 250) -
                    Math.floor(samples[j - 1].elapsedMs / 250) >
                    1
                )
                  segments.push([]);
                segments[segments.length - 1].push([
                  5 + (s.elapsedMs / durationMs) * 590,
                  108 - (s[key] / scale) * 106,
                ]);
              });
              return (
                <g key={key}>
                  {segments.map((segment, j) =>
                    segment.length === 1 ? (
                      <circle
                        key={j}
                        cx={segment[0][0]}
                        cy={segment[0][1]}
                        r={2}
                        fill="currentColor"
                      />
                    ) : (
                      <polyline
                        key={j}
                        points={segment.map(([x, y]) => `${x},${y}`).join(" ")}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={i ? 1.5 : 3}
                        strokeDasharray={i ? "6 4" : undefined}
                        opacity={i ? 1 : 0.55}
                      />
                    ),
                  )}
                </g>
              );
            })}
          </svg>
          <figcaption>
            实线：工作集；虚线：私有字节。纵轴 0–{memoryMiB(scale)}；横轴 0–
            {(durationMs / 1000).toFixed(2)} 秒。
          </figcaption>
        </figure>
      )}
      <p>
        {metrics
          .map(({ label, description }) => `${label}：${description}`)
          .join(" ")}
      </p>
      <p>
        内存时间以本次录制的采样起点为准，不随 CPU 进程或区间切换。PDB 可定位
        CPU 采样源码行，不能把内存差值归因给某一行。短时增长不等于泄漏。
      </p>
    </section>
  );
}
type Row = { name: string; inclusive: number; self: number };
type Thread = {
  tid: number;
  samples: number;
  functions: Row[];
  stacks?: { frames: string[]; samples: number }[];
};
type Report = {
  samples: number;
  stackSamples: number;
  warnings: string[];
  intervalMs: number | null;
  matchedPdbs?: number;
  sourceLines?: {
    file: string;
    line: number;
    samples: number;
    function: string;
  }[];
  matchedSymbolModules?: string[];
  unmatchedSymbolModules?: string[];
  threads: Thread[];
  mainThreadId?: number | null;
};
const round = (n: number) => n.toFixed(2);
const intervals = (stream?: Stream) =>
  stream
    ? stream.presents.slice(1).map((endMs, i) => ({
        startMs: stream.presents[i],
        endMs,
        i,
      }))
    : [];
const slowest = (stream?: Stream) =>
  intervals(stream).reduce<
    | {
        startMs: number;
        endMs: number;
        i: number;
      }
    | undefined
  >(
    (best, range) =>
      !best || range.endMs - range.startMs > best.endMs - best.startMs
        ? range
        : best,
    undefined,
  );

export function ProfilerPanel({
  connection,
  sessionId,
  sendPrompt,
  shared = false,
  workspaceSessionId,
}: {
  connection: Connection;
  sessionId?: string;
  shared?: boolean;
  workspaceSessionId?: string;
  sendPrompt?: (
    text: string,
    requestId: string,
  ) => Promise<{ accepted: boolean }>;
}) {
  const enabled = shared || !!sessionId;
  const [trace, setTrace] = useState("");
  const [recordings, setRecordings] = useState<SharedRecording[]>([]);
  const [recordingsNotice, setRecordingsNotice] = useState("");
  const [showRecording, setShowRecording] = useState(false);
  const [showCapture, setShowCapture] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState({
    filter: "",
    seconds: "7",
    pdb: "",
  });
  const pageRef = useRef<HTMLElement>(null);
  const settingsHeading = useRef<HTMLHeadingElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const savedScroll = useRef(0);
  const visitedSettings = useRef(false);
  React.useLayoutEffect(() => {
    const scroll = pageRef.current?.closest(".ad-profiler-scroll");
    if (showRecording) {
      visitedSettings.current = true;
      if (scroll) scroll.scrollTop = 0;
      settingsHeading.current?.focus({ preventScroll: true });
    } else if (visitedSettings.current) {
      visitedSettings.current = false;
      if (scroll) scroll.scrollTop = savedScroll.current;
      settingsButton.current?.focus({ preventScroll: true });
    }
  }, [showRecording]);
  const [view, setView] = useState<"cpu" | "memory" | "heap" | "network">(
    "cpu",
  );
  const viewId = React.useId();
  const views = [
    { id: "cpu", label: "CPU 热点" },
    { id: "memory", label: "进程内存" },
    { id: "heap", label: "堆分配" },
    { id: "network", label: "网络流量" },
  ] as const;
  const pane = (id: typeof view) => ({
    className: "ad-profiler-pane",
    id: `${viewId}-${id}`,
    role: "tabpanel",
    "aria-labelledby": `${viewId}-tab-${id}`,
    tabIndex: 0,
    hidden: view !== id,
  });
  const [memory, setMemory] = useState<{
    traceId: string;
    recording?: MemoryRecording;
    target?: Proc;
  }>();
  const [running, setRunning] = useState<RunningProcess[]>([]);
  const [targetKey, setTargetKey] = useState("");
  const [processFilter, setProcessFilter] = useState("");
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetError, setTargetError] = useState("");
  const query = processFilter.trim().toLowerCase();
  const filteredTargets = running.filter((p) => matchesProcess(p, query));
  const target = filteredTargets.find((p) => processKey(p) === targetKey);
  const [duration, setDuration] = useState("7");
  const [heap, setHeap] = useState<{ key: string; result: HeapResult }>();
  const [detailNotice, setDetailNotice] = useState<{
    key: string;
    text: string;
  }>();
  const [network, setNetwork] = useState<{
    key: string;
    result: NetworkResult;
  }>();
  const [etl, setEtl] = useState("");
  const [pdb, setPdb] = useState("");
  const [defaultsNotice, setDefaultsNotice] = useState("");
  const defaultsEdited = useRef(false);
  const [initializing, setInitializing] = useState(enabled);
  const [processes, setProcesses] = useState<Proc[]>([]);
  const [processIndex, setProcessIndex] = useState("");
  const [streams, setStreams] = useState<Stream[]>([]);
  const [streamIndex, setStreamIndex] = useState("0");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [report, setReport] = useState<Report>();
  const selectedProc = processes.find((p) => String(p.index) === processIndex);
  const rangeValid =
    !!selectedProc &&
    !!start.trim() &&
    !!end.trim() &&
    Number.isFinite(Number(start)) &&
    Number.isFinite(Number(end)) &&
    Number(start) >= selectedProc.startMs &&
    Number(end) <= selectedProc.endMs &&
    Number(end) > Number(start);
  const detailKey = JSON.stringify([
    sessionId,
    trace,
    processIndex,
    start,
    end,
  ]);
  const heapKey = JSON.stringify([detailKey, pdb.trim()]);
  const aiKey = JSON.stringify([heapKey, view]);
  const aiSelection = {
    traceId: trace,
    processIndex: selectedProc?.index,
    startMs: Number(start),
    endMs: Number(end),
    focus: view,
    pdbDir: pdb.trim(),
  };
  const selectionKey = JSON.stringify(aiSelection);
  const symbolsValid = !shared || validSharedPdb(pdb.trim());
  const [route, setRoute] = useState<ModelRoute>();
  const [routeError, setRouteError] = useState("");
  const [routeReload, setRouteReload] = useState(0);
  const [aiReload, setAiReload] = useState(0);
  const [aiRuns, setAiRuns] = useState<
    Partial<
      Record<
        string,
        {
          job?: ProfilerAiJob;
          checking?: boolean;
          notice?: string;
          unknown?: boolean;
          canUnlock?: boolean;
        }
      >
    >
  >({});
  const run = aiRuns[selectionKey];
  const pendingJobId = activeAiJob(run?.job) ? run?.job?.id : undefined;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyReload, setHistoryReload] = useState(0);
  const [history, setHistory] = useState<{
    traceId: string;
    jobs: ProfilerAiJob[];
    error?: string;
  }>();
  const [historyResult, setHistoryResult] = useState<{
    traceId: string;
    id: string;
  }>();
  const historicalJob =
    historyResult?.traceId === trace && history?.traceId === trace
      ? history.jobs.find((job) => job.id === historyResult.id)
      : undefined;
  const completedJobId =
    run?.job?.status === "completed" ? run.job.id : undefined;
  useEffect(() => {
    if (!shared || !trace || !historyOpen) return;
    const c = new AbortController();
    void rpc<{ jobs: ProfilerAiJob[] }>("listAi", { traceId: trace }, c.signal)
      .then(({ jobs }) => {
        if (!c.signal.aborted)
          setHistory({
            traceId: trace,
            jobs: jobs
              .filter(
                (job) =>
                  job.status === "completed" && typeof job.result === "string",
              )
              .slice(0, 10),
          });
      })
      .catch((e) => {
        if (!c.signal.aborted)
          setHistory({
            traceId: trace,
            jobs: [],
            error: "无法读取历史分析：" + errorText(e),
          });
      });
    return () => c.abort();
  }, [connection, shared, trace, historyOpen, historyReload, completedJobId]);
  const updateAiRun = (
    key: string,
    next: (previous: typeof run | undefined) => typeof run,
  ) => setAiRuns((runs) => ({ ...runs, [key]: next(runs[key]) }));
  const aiSubmitting = useRef(false);
  const [submittingSelection, setSubmittingSelection] = useState<string>();
  useEffect(() => {
    if (!shared) return;
    const c = new AbortController();
    setRoute(undefined);
    setRouteError("");
    void rpc<ModelRoute>("modelInfo", {}, c.signal)
      .then((r) => {
        if (c.signal.aborted) return;
        if (!r?.provider || !r?.model) throw new Error("未配置默认模型。");
        setRoute(r);
      })
      .catch((e) => {
        if (!c.signal.aborted)
          setRouteError("无法读取默认模型：" + errorText(e));
      });
    return () => c.abort();
  }, [connection, shared, workspaceSessionId, routeReload]);
  useEffect(() => {
    if (
      !shared ||
      !rangeValid ||
      !symbolsValid ||
      submittingSelection === selectionKey
    )
      return;
    const c = new AbortController();
    // Restore the latest run for this exact selection. Do not replay startAi.
    updateAiRun(selectionKey, (old) => ({ ...old, checking: true }));
    void rpc<{ jobs: ProfilerAiJob[] }>("listAi", aiSelection, c.signal)
      .then(({ jobs }) => {
        if (c.signal.aborted) return;
        const job = jobs[0];
        updateAiRun(selectionKey, (old) =>
          job
            ? { job }
            : {
                ...old,
                checking: false,
                ...(old?.unknown
                  ? {
                      canUnlock: true,
                      notice:
                        "未找到可恢复的分析。若确认要重新提交，请先解除限制。",
                    }
                  : {}),
              },
        );
      })
      .catch((e) => {
        if (!c.signal.aborted)
          updateAiRun(selectionKey, (old) => ({
            ...old,
            checking: false,
            notice: "无法查询已有分析：" + errorText(e),
          }));
      });
    return () => c.abort();
  }, [connection, shared, rangeValid, symbolsValid, selectionKey, aiReload]);
  useEffect(() => {
    if (
      !shared ||
      !pendingJobId ||
      run?.checking ||
      !rangeValid ||
      !symbolsValid
    )
      return;
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const job = await rpc<ProfilerAiJob | null>(
          "getAi",
          { id: pendingJobId },
          c.signal,
        );
        if (c.signal.aborted) return;
        updateAiRun(selectionKey, (old) => {
          if (old?.job?.id !== pendingJobId) return old;
          return job
            ? { job }
            : { unknown: true, notice: "暂时找不到本次分析，请查询已有分析。" };
        });
        if (job && activeAiJob(job)) timer = globalThis.setTimeout(poll, 1000);
      } catch (e) {
        if (!c.signal.aborted)
          updateAiRun(selectionKey, (old) =>
            old?.job?.id === pendingJobId
              ? { ...old, notice: "无法查询分析进度：" + errorText(e) }
              : old,
          );
      }
    }
    timer = globalThis.setTimeout(poll, 1000);
    return () => {
      c.abort();
      globalThis.clearTimeout(timer);
    };
  }, [
    connection,
    shared,
    rangeValid,
    symbolsValid,
    selectionKey,
    pendingJobId,
    run?.checking,
  ]);
  async function startSharedAi() {
    if (
      !route ||
      !rangeValid ||
      !symbolsValid ||
      run?.checking ||
      run?.unknown ||
      pendingJobId ||
      aiSubmitting.current
    )
      return;
    aiSubmitting.current = true;
    setSubmittingSelection(selectionKey);
    const c = new AbortController();
    aiSubmission.current = c;
    updateAiRun(selectionKey, () => ({
      checking: true,
      notice: "正在提交分析…",
    }));
    try {
      const job = await rpc<ProfilerAiJob>(
        "startAi",
        { ...aiSelection, ...route },
        c.signal,
      );
      if (!job?.id || !job.status) throw new Error("未收到分析作业标识。");
      if (!c.signal.aborted) updateAiRun(selectionKey, () => ({ job }));
    } catch (e) {
      if (c.signal.aborted) return;
      if (
        e instanceof RpcError &&
        e.code !== "INVALID_ENVELOPE" &&
        e.code !== "PROFILER_ERROR"
      ) {
        updateAiRun(selectionKey, () => ({ notice: errorText(e) }));
        setRouteReload((n) => n + 1);
      } else {
        updateAiRun(selectionKey, () => ({
          unknown: true,
          notice: "未确认分析是否受理。请先查询已有分析。",
        }));
      }
    } finally {
      aiSubmitting.current = false;
      if (!c.signal.aborted) setSubmittingSelection(undefined);
    }
  }
  const [aiPrompt, setAiPrompt] = useState<{
    key: string;
    text: string;
    expiresAt: number;
  }>();
  const [aiNotice, setAiNotice] = useState("");
  const [aiExpired, setAiExpired] = useState(false);
  useEffect(() => {
    setAiExpired(false);
    if (!aiPrompt) return;
    const timer = globalThis.setTimeout(
      () => setAiExpired(true),
      Math.max(0, aiPrompt.expiresAt - Date.now()),
    );
    return () => globalThis.clearTimeout(timer);
  }, [aiPrompt]);
  async function prepareAi(signal: AbortSignal, send = false) {
    if (!trace || !rangeValid || !selectedProc || aiNotice.startsWith("未确认"))
      return;
    const id = trace;
    const proc = selectedProc;
    const startMs = Number(start);
    const endMs = Number(end);
    const focusView = view;
    const promptKey = aiKey;
    setAiPrompt(undefined);
    setAiNotice("");
    const { evidenceId, expiresAt } = await rpc<{
      evidenceId: string;
      expiresAt: number;
    }>(
      "prepareEvidence",
      {
        traceId: id,
        processIndex: proc.index,
        startMs,
        endMs,
        pdbDir: pdb.trim(),
      },
      signal,
    );
    signal.throwIfAborted();
    if (!alive.current) return;
    const focus = {
      cpu: "CPU 热点与可能的卡顿解释",
      memory: "内存增长及后续验证",
      heap: "区间内保留的分配和可确认的源码位置",
      network: "网络吞吐是否有异常",
    }[focusView];
    const text = `请直接诊断本会话性能记录（evidenceId: ${evidenceId}），重点分析${focus}。优先使用 auto_debug_profiler_evidence 的 cpu-events / heap-events 按需分页，自己选择证据和验证路径，不要复述固定报表。列出结论所引用事件的完整已记录调用栈（全部帧，标明方向、事件时间和线程），如未翻完所有事件或原始采样缺栈/截断，要明确说明。可辅以内存和网络证据，区分实测、假设和下一步。不要重新录制或猜测缺失行号。`;
    setAiPrompt({ key: promptKey, expiresAt, text });
    if (send && sendPrompt) {
      try {
        const receipt = await sendPrompt(text, evidenceId);
        if (!receipt?.accepted) throw new Error("未收到受理回执");
        if (alive.current)
          setAiNotice("已提交到当前对话。AI 取证期间请勿关闭或替换这份录制。");
      } catch {
        if (alive.current)
          setAiNotice("未确认对话是否收到请求。请先检查对话，不要重复发送。");
      }
    }
  }
  const [thread, setThread] = useState("0");
  const [functionSort, setFunctionSort] = useState<"inclusive" | "self">(
    "inclusive",
  );
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [timelineNote, setTimelineNote] = useState("");
  const [rangeLabel, setRangeLabel] = useState("");
  const lock = useRef(false);
  const alive = useRef(true);
  const abort = useRef<AbortController | undefined>(undefined);
  const aiSubmission = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
      aiSubmission.current?.abort();
    };
  }, []);
  async function rpc<T>(
    action: string,
    args: Data,
    signal?: AbortSignal,
  ): Promise<T> {
    const r = (await connection.rpc.call(
      shared ? "/auto-debug-profile-profiler" : "/auto-debug-profiler-rpc",
      action,
      shared
        ? {
            ...args,
            ...((action === "import" ||
              action === "importLegacy" ||
              action === "modelInfo" ||
              action === "startAi") &&
            workspaceSessionId
              ? { sessionId: workspaceSessionId }
              : {}),
          }
        : { sessionId, ...args },
      signal,
    )) as Data;
    if (!r || typeof r.ok !== "boolean")
      throw new RpcError("INVALID_ENVELOPE", "后台响应不可识别，结果未知。");
    if (!r.ok)
      throw new RpcError(
        r?.error?.code ?? "PROFILER_ERROR",
        r?.error?.message ?? "后台没有返回结果",
      );
    return r.value;
  }
  async function refreshRecordings(signal: AbortSignal) {
    try {
      const result = await rpc<{ recordings: SharedRecording[] }>(
        "listRecordings",
        {},
        signal,
      );
      if (!signal.aborted) {
        setRecordings(result.recordings);
        setRecordingsNotice("");
      }
    } catch (e) {
      if (!signal.aborted)
        setRecordingsNotice("无法读取共享录制：" + errorText(e));
    }
  }
  const targetRequest = useRef<AbortController | undefined>(undefined);
  async function refreshTargets() {
    if (!enabled) return;
    targetRequest.current?.abort();
    const controller = new AbortController();
    targetRequest.current = controller;
    setLoadingTargets(true);
    setTargetError("");
    try {
      const result = await rpc<{ processes: RunningProcess[] }>(
        "processes",
        {},
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setRunning(result.processes);
      setTargetKey((key) =>
        result.processes.some((p) => processKey(p) === key) ? key : "",
      );
    } catch (e) {
      if (!controller.signal.aborted) {
        const message = errorText(e);
        setTargetError(
          /\bHTTP 405\b/i.test(message)
            ? "无法加载进程列表：当前 DSH 后端未提供性能分析接口（HTTP 405）。请从托盘完全退出 DSH，再重新打开。"
            : "无法加载进程列表：" + message,
        );
      }
    } finally {
      if (!controller.signal.aborted) setLoadingTargets(false);
    }
  }
  useEffect(() => {
    const c = new AbortController();
    if (shared) void refreshRecordings(c.signal);
    if (enabled)
      void (async () => {
        let restoredPdb = "";
        try {
          const state = await rpc<{
            processFilter: string;
            duration: number;
            pdb: string;
          }>("getDefaults", {}, c.signal);
          if (!c.signal.aborted && !defaultsEdited.current) {
            restoredPdb = state.pdb;
            setProcessFilter(state.processFilter);
            setDuration(String(state.duration));
            setPdb(state.pdb);
          }
        } catch (e) {
          if (!c.signal.aborted)
            setDefaultsNotice("无法读取全局参数：" + errorText(e));
        }
        try {
          c.signal.throwIfAborted();
          const previous = await rpc<{ traceId?: string; pid?: number }>(
            "current",
            {},
            c.signal,
          );
          c.signal.throwIfAborted();
          if (previous.traceId) {
            setTrace(previous.traceId);
            await inspect(
              previous.traceId,
              previous.pid,
              c.signal,
              restoredPdb,
            );
          }
        } catch (e) {
          if (!c.signal.aborted) setError("恢复上次记录失败：" + errorText(e));
        } finally {
          if (!c.signal.aborted) {
            setInitializing(false);
            setBusy("");
            void refreshTargets();
          }
        }
      })();
    return () => {
      c.abort();
      targetRequest.current?.abort();
    };
  }, [connection, shared, sessionId]);
  async function work(
    label: string,
    fn: (signal: AbortSignal) => Promise<unknown>,
  ) {
    if (!enabled || lock.current) return;
    const c = new AbortController();
    abort.current = c;
    lock.current = true;
    setBusy(label);
    setError("");
    try {
      await fn(c.signal);
    } catch (e) {
      if (alive.current) setError(errorText(e));
    } finally {
      lock.current = false;
      if (alive.current) setBusy("");
    }
  }
  const clear = () => {
    setView("cpu");
    setAiPrompt(undefined);
    setMemory(undefined);
    setHeap(undefined);
    setNetwork(undefined);
    setDetailNotice(undefined);
    setProcesses([]);
    setProcessIndex("");
    setStreams([]);
    setStart("");
    setEnd("");
    setReport(undefined);
    setTimelineNote("");
    setRangeLabel("");
  };
  async function selectProcess(
    traceId: string,
    proc: Proc,
    signal: AbortSignal,
    symbolDirectory = pdb,
  ) {
    setProcessIndex(String(proc.index));
    setReport(undefined);
    setStreams([]);
    setStreamIndex("0");
    setStart(String(proc.startMs));
    setEnd(String(proc.endMs));
    setTimelineNote("");
    setBusy("正在读取 Present 事件…");
    let primary: Stream | undefined;
    try {
      const result = await rpc<{ streams: Stream[]; warnings?: string[] }>(
        "frames",
        { traceId, processIndex: proc.index },
        signal,
      );
      signal.throwIfAborted();
      if (!alive.current) return;
      setStreams(result.streams);
      primary = result.streams[0]; // Analyzer orders by Present count.
      setTimelineNote(result.warnings?.join("；") ?? "");
    } catch (e) {
      signal.throwIfAborted();
      if (!alive.current) return;
      setTimelineNote(
        "未能读取 Present 时间线，改用整个进程区间。" + errorText(e),
      );
    }
    const range = slowest(primary);
    if (sendPrompt || shared) {
      setStart(String((range ?? proc).startMs));
      setEnd(String((range ?? proc).endMs));
      setRangeLabel(range ? "主要交换链最慢 Present 间隔" : "整个进程录制区间");
    } else
      await analyze(
        traceId,
        proc.index,
        range ?? proc,
        range ? "主要交换链最慢 Present 间隔" : "整个进程录制区间",
        signal,
        symbolDirectory,
      );
  }
  async function analyze(
    traceId: string,
    index: number,
    range: { startMs: number; endMs: number },
    label: string,
    signal: AbortSignal,
    symbolDirectory = pdb,
  ) {
    signal.throwIfAborted();
    if (!alive.current) return;
    const { startMs, endMs } = range;
    setStart(String(startMs));
    setEnd(String(endMs));
    setReport(undefined);
    setRangeLabel(label);
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      endMs <= startMs
    )
      throw new Error("没有可分析的时间范围。");
    setBusy("正在分析 CPU 样本…");
    const r = await rpc<Report>(
      "analyze",
      {
        traceId,
        processIndex: index,
        pdbDir: symbolDirectory.trim(),
        startMs,
        endMs,
      },
      signal,
    );
    if (alive.current && !signal.aborted) {
      setThread(
        String(
          Math.max(
            0,
            r.threads.findIndex((t) => t.tid === r.mainThreadId),
          ),
        ),
      );
      setReport(r);
    }
  }
  function analyzeInterval(range: { startMs: number; endMs: number }) {
    if (sendPrompt || shared) {
      setStart(String(range.startMs));
      setEnd(String(range.endMs));
      setRangeLabel("所选 Present 间隔");
      setReport(undefined);
      return;
    }
    void work("正在分析 CPU 样本…", (s) =>
      analyze(trace, Number(processIndex), range, "所选 Present 间隔", s),
    );
  }
  async function inspect(
    traceId: string,
    selectedPid: number | undefined,
    signal: AbortSignal,
    symbolDirectory = pdb,
    heapCapture = false,
  ) {
    const r = await rpc<{ processes: Proc[]; memory?: MemoryRecording }>(
      "inspect",
      { traceId },
      signal,
    );
    if (!alive.current || signal.aborted) return;
    setMemory({
      traceId,
      recording: r.memory,
      target: r.memory && r.processes.length === 1 ? r.processes[0] : undefined,
    });
    setProcesses(r.processes);
    const matches =
      selectedPid === undefined
        ? r.processes
        : r.processes.filter((x) => x.pid === selectedPid);
    if (matches.length !== 1) {
      if (heapCapture)
        throw new Error("录制已保留，但未能唯一识别可分析的目标进程。");
      return;
    }
    const proc = matches[0];
    if (!heapCapture) {
      await selectProcess(traceId, proc, signal, symbolDirectory);
      return;
    }
    setProcessIndex(String(proc.index));
    setStart(String(proc.startMs));
    setEnd(String(proc.endMs));
    setRangeLabel("整个堆录制区间");
    setView("heap");
    if (!sendPrompt)
      await queryDetail(
        "heap",
        traceId,
        proc,
        proc.startMs,
        proc.endMs,
        symbolDirectory.trim(),
        signal,
        true,
      );
    return proc;
  }
  async function open(
    kind: "record" | "import" | "importLegacy",
    signal: AbortSignal,
    heapCapture = false,
  ) {
    if (kind === "record" ? !target : !shared && !!trace) return;
    if (shared && kind !== "record" && !workspaceSessionId)
      throw new Error("请先打开 ETL 或旧记录所在的工作区。");
    if (heapCapture && !target) return;
    const r = await rpc<{ traceId: string; pid?: number }>(
      kind,
      kind === "record"
        ? {
            pid: target?.pid,
            startTicks: target?.startTicks,
            durationSeconds: Number(duration),
            includeNetwork: true,
            ...(heapCapture ? { includeHeap: true } : {}),
            ...(!shared && trace ? { replaceTraceId: trace } : {}),
          }
        : kind === "import"
          ? { etlPath: etl.trim() }
          : {},
      signal,
    );
    if (!alive.current) return;
    clear();
    setTrace(r.traceId);
    setShowRecording(false);
    setShowCapture(false);
    setBusy("正在读取记录…");
    if (shared) await refreshRecordings(signal);
    if (kind === "record") {
      try {
        await rpc(
          "saveDefaults",
          { processFilter, duration: Number(duration), pdb: pdb.trim() },
          signal,
        );
      } catch (e) {
        if (alive.current && !signal.aborted)
          setDefaultsNotice("录制已完成，但无法保存上次参数：" + errorText(e));
      }
    }
    signal.throwIfAborted();
    await inspect(
      r.traceId,
      kind === "record" ? (r.pid ?? target?.pid) : r.pid,
      signal,
      pdb,
      heapCapture && !shared,
    );
  }
  async function queryDetail(
    kind: "heap" | "network",
    traceId: string,
    proc: Proc,
    startMs: number,
    endMs: number,
    symbols: string,
    signal: AbortSignal,
    auto = false,
  ) {
    const rangeKey = JSON.stringify([
      sessionId,
      traceId,
      String(proc.index),
      String(startMs),
      String(endMs),
    ]);
    const key =
      kind === "heap" ? JSON.stringify([rangeKey, symbols]) : rangeKey;
    const working = kind === "heap" ? "正在分析堆分配…" : "正在分析网络流量…";
    setBusy(working);
    setDetailNotice({ key, text: working });
    const args = { traceId, processIndex: proc.index, startMs, endMs };
    let summary = "";
    try {
      if (kind === "heap") {
        const result = await rpc<HeapResult>(
          kind,
          { ...args, pdbDir: symbols },
          signal,
        );
        if (alive.current && !signal.aborted) setHeap({ key, result });
        if (auto)
          summary = !result.available
            ? "堆录制已保存，但没有可用于归因的堆事件。"
            : result.partial
              ? "堆录制完成，已显示整个区间的部分观测结果。"
              : "堆录制完成，已分析整个进程区间。";
      } else {
        const result = await rpc<NetworkResult>(kind, args, signal);
        if (alive.current && !signal.aborted) setNetwork({ key, result });
      }
      if (alive.current && !signal.aborted)
        setDetailNotice({
          key,
          text: summary,
        });
    } catch (e) {
      if (alive.current && !signal.aborted)
        setDetailNotice({ key, text: `分析失败：${errorText(e)}` });
    }
  }
  function analyzeDetail(kind: "heap" | "network") {
    if (
      !trace ||
      !rangeValid ||
      !selectedProc ||
      (kind === "heap" && !symbolsValid)
    )
      return;
    void work("正在读取分析结果…", (signal) =>
      queryDetail(
        kind,
        trace,
        selectedProc,
        Number(start),
        Number(end),
        pdb.trim(),
        signal,
      ),
    );
  }
  const current = streams[Number(streamIndex)];
  const frames = intervals(current);
  const peak = Math.max(1, ...frames.map((f) => f.endMs - f.startMs));
  // Max in each bin keeps the slowest interval visible even on a long trace.
  const bucket = Math.max(1, Math.ceil(frames.length / 120));
  const displayed = frames.reduce<typeof frames>((out, frame, i) => {
    const index = Math.floor(i / bucket),
      old = out[index];
    if (!old || frame.endMs - frame.startMs > old.endMs - old.startMs)
      out[index] = frame;
    return out;
  }, []);
  const focus = report?.threads[Number(thread)];
  const [showAllFunctions, setShowAllFunctions] = useState(false);
  const topOwn =
    focus?.functions
      .filter((f) => f.self > 0)
      .sort(
        (a, b) =>
          b.self - a.self ||
          b.inclusive - a.inclusive ||
          a.name.localeCompare(b.name),
      )
      .slice(0, 3) ?? [];
  const percent = (n: number) =>
    focus?.samples ? ((100 * n) / focus.samples).toFixed(1) + "%" : "—";
  const weightShort = (n: number) =>
    report?.intervalMs ? round(n * report.intervalMs) + " ms" : n + " 样本";
  const otherSort = functionSort === "inclusive" ? "self" : "inclusive";
  const sortedFunctions =
    focus?.functions
      .slice()
      .sort(
        (a, b) =>
          b[functionSort] - a[functionSort] ||
          b[otherSort] - a[otherSort] ||
          a.name.localeCompare(b.name),
      )
      .slice(0, 40) ?? [];
  const weight = (n: number) =>
    report?.intervalMs
      ? round(n * report.intervalMs) + " ms（" + n + " 样本）"
      : String(n);
  return (
    <section
      ref={pageRef}
      className="ad-root ad-profiler-page"
      data-recording-settings={showRecording || undefined}
    >
      <style>{styles}</style>
      <header className="ad-profiler-header" hidden={showRecording}>
        <div>
          <h2>性能分析</h2>
          <p>
            {shared ? "录制、导入或打开已有记录，再分析。" : "先录制，再分析。"}
          </p>
        </div>
        <div className="ad-profiler-header-actions">
          {trace && selectedProc && (
            <span className="ad-profiler-target">
              {selectedProc.name} · PID {selectedProc.pid}
            </span>
          )}
          {enabled && (
            <button
              type="button"
              ref={settingsButton}
              onClick={() => {
                savedScroll.current =
                  pageRef.current?.closest(".ad-profiler-scroll")?.scrollTop ??
                  0;
                setSettingsDraft({
                  filter: processFilter,
                  seconds: duration,
                  pdb,
                });
                setShowRecording(true);
              }}
            >
              录制设置
            </button>
          )}
        </div>
      </header>
      {showRecording && (
        <header className="ad-profiler-header">
          <h2 ref={settingsHeading} tabIndex={-1}>
            录制设置
          </h2>
          <button type="button" onClick={() => setShowRecording(false)}>
            返回性能分析
          </button>
        </header>
      )}
      {!enabled && <p>请先打开一个 DSH 会话。</p>}
      {(busy || initializing || error) && (
        <p
          className="ad-profiler-status"
          role={error && !busy ? "alert" : "status"}
        >
          {busy || (initializing ? "正在读取上次记录和参数…" : error)}
        </p>
      )}
      {enabled && !initializing && (
        <ol
          hidden={showRecording}
          className="ad-profiler-steps"
          aria-label="性能分析步骤"
        >
          <li aria-current={!trace ? "step" : undefined}>
            {shared
              ? trace
                ? "1. 记录已打开"
                : "1. 选择或录制"
              : trace
                ? "1. 录制 · 已完成"
                : "1. 录制"}
          </li>
          <li aria-current={trace ? "step" : undefined}>2. 分析</li>
        </ol>
      )}
      {shared && (
        <section
          hidden={showRecording}
          className="ad-profiler-record-bar"
          aria-label="共享录制"
        >
          <div className="ad-profiler-record-controls">
            <label title="同一 DSH 配置档内跨工作区共享">
              选择记录{" "}
              <select
                value={trace}
                disabled={initializing || !!busy}
                onChange={(e) => {
                  const recording = recordings.find(
                    (row) => row.traceId === e.target.value,
                  );
                  if (recording)
                    void work("正在打开共享录制…", async (signal) => {
                      clear();
                      setTrace(recording.traceId);
                      await inspect(recording.traceId, recording.pid, signal);
                    });
                }}
              >
                <option value="" disabled>
                  {recordings.length ? "选择要打开的记录" : "暂无共享录制"}
                </option>
                {trace && !recordings.some((row) => row.traceId === trace) && (
                  <option value={trace}>当前录制</option>
                )}
                {recordings.map((row) => {
                  const date = new Date(row.createdAt);
                  const stamp = Number.isFinite(date.getTime())
                    ? date.toLocaleString()
                    : row.traceId;
                  return (
                    <option value={row.traceId} key={row.traceId}>
                      {row.kind === "capture"
                        ? "录制"
                        : row.kind === "import"
                          ? "导入"
                          : "记录"}
                      {row.pid ? ` · PID ${row.pid}` : ""} · {stamp}
                    </option>
                  );
                })}
              </select>
            </label>{" "}
            <button
              type="button"
              disabled={initializing || !!busy}
              onClick={() => void work("正在读取共享录制…", refreshRecordings)}
            >
              刷新记录
            </button>{" "}
            {trace && (
              <button
                type="button"
                disabled={initializing || !!busy}
                onClick={() => {
                  setTrace("");
                  clear();
                }}
              >
                关闭当前视图
              </button>
            )}
            {trace && (
              <button
                type="button"
                className="ad-profiler-new-capture"
                disabled={initializing || !!busy}
                aria-expanded={showCapture}
                onClick={() => setShowCapture(!showCapture)}
              >
                {showCapture ? "收起新录制" : "新录制"}
              </button>
            )}
          </div>
          {recordingsNotice && <p role="status">{recordingsNotice}</p>}
          <details
            className="ad-profiler-options ad-profiler-import"
            aria-label="导入录制"
          >
            <summary>导入录制</summary>
            <div className="ad-profiler-form-row">
              <label>
                工作区内 ETL 路径{" "}
                <input value={etl} onChange={(e) => setEtl(e.target.value)} />
              </label>{" "}
              <button
                type="button"
                disabled={
                  initializing || !!busy || !workspaceSessionId || !etl.trim()
                }
                onClick={() =>
                  void work("正在导入 ETL…", (s) => open("import", s))
                }
              >
                导入
              </button>
            </div>
            <div className="ad-profiler-form-actions">
              <button
                type="button"
                disabled={initializing || !!busy || !workspaceSessionId}
                onClick={() =>
                  void work("正在复制旧会话记录…", (s) =>
                    open("importLegacy", s),
                  )
                }
              >
                复制旧会话记录
              </button>
            </div>
            {!workspaceSessionId && (
              <p className="ad-hint">
                导入工作区内的 ETL
                或复制旧会话记录，需要先打开对应工作区。录制和分析无需对话。
              </p>
            )}
          </details>
        </section>
      )}
      {!shared && !showRecording && trace && (
        <div className="ad-profiler-recording-actions">
          <button
            type="button"
            aria-expanded={showCapture}
            onClick={() => setShowCapture(!showCapture)}
          >
            {showCapture ? "收起新录制" : "新录制"}
          </button>
        </div>
      )}
      <fieldset
        hidden={showRecording || (!!trace && !showCapture)}
        className="ad-profiler-capture"
        disabled={!enabled || initializing || !!busy}
      >
        <legend>录制</legend>
        <p className="ad-hint">
          内置录制需管理员权限，默认采集 TCP/UDP 网络元数据，不采集包载荷。原始
          ETL 可能包含其他进程的网络元数据。
          {(shared || sendPrompt) &&
            "本次会采集堆分配和调用栈，可能影响目标时序。"}
        </p>
        <div className="ad-profiler-form-row ad-profiler-target-tools">
          <label>
            搜索进程{" "}
            <input
              value={processFilter}
              onChange={(e) => {
                defaultsEdited.current = true;
                setProcessFilter(e.target.value);
              }}
              placeholder="例如 soul.exe"
            />
          </label>{" "}
          <button
            type="button"
            onClick={() => void refreshTargets()}
            disabled={loadingTargets}
          >
            刷新进程
          </button>
        </div>
        <div className="ad-profiler-process-list">
          {targetError ? (
            <p role="alert">{targetError}</p>
          ) : (
            <p role="status">
              {loadingTargets
                ? "正在读取进程…"
                : filteredTargets.length
                  ? filteredTargets.length + " 个进程"
                  : query
                    ? "没有匹配的进程"
                    : "没有可录制的进程"}
            </p>
          )}
          <label>
            目标进程{" "}
            <select
              size={8}
              value={target?.pid ? targetKey : ""}
              onChange={(e) => {
                setTargetKey(e.target.value);
              }}
              disabled={loadingTargets || !!targetError}
            >
              <option value="" disabled>
                请点击下面的进程以选择录制目标
              </option>
              {filteredTargets.map((p) => (
                <option key={processKey(p)} value={processKey(p)}>
                  {p.name} · PID {p.pid}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="ad-profiler-duration">
          录制秒数{" "}
          <input
            type="number"
            min="5"
            max="15"
            value={duration}
            onChange={(e) => {
              defaultsEdited.current = true;
              setDuration(e.target.value);
            }}
          />
        </label>

        {!shared && (
          <div className="ad-profiler-recording-actions">
            <button
              disabled={!!trace}
              onClick={() =>
                void work("正在恢复…", async (s) => {
                  const r = await rpc<{ traceId?: string; pid?: number }>(
                    "current",
                    {},
                    s,
                  );
                  if (!alive.current) return;
                  if (!r.traceId) throw new Error("本会话没有待恢复的记录。");
                  clear();
                  setTrace(r.traceId);
                  await inspect(r.traceId, r.pid, s);
                })
              }
            >
              恢复本会话记录
            </button>{" "}
          </div>
        )}
        {!target &&
          !loadingTargets &&
          !targetError &&
          filteredTargets.length > 0 && (
            <p className="ad-hint">请先选择进程，才能开始录制。</p>
          )}
        {trace && (
          <p className="ad-hint">
            {shared
              ? "新录制作为一份新记录保存，已有记录不会被替换。"
              : "新录制成功后会替换当前记录；录制失败保留当前记录。导入的原始文件不会删除。"}
          </p>
        )}
        {trace && (
          <div className="ad-profiler-form-actions">
            {trace && (
              <button
                type="button"
                className="ad-primary"
                disabled={
                  !target ||
                  loadingTargets ||
                  !!targetError ||
                  aiNotice.startsWith("未确认")
                }
                onClick={() =>
                  void work("正在重新录制…", (s) =>
                    open("record", s, shared || !!sendPrompt),
                  )
                }
              >
                重新录制
              </button>
            )}
          </div>
        )}
        <details className="ad-profiler-options">
          <summary>记录管理</summary>
          <div className="ad-profiler-form-actions">
            {!shared && (
              <>
                <label>
                  工作区内 ETL 路径{" "}
                  <input value={etl} onChange={(e) => setEtl(e.target.value)} />
                </label>{" "}
                <button
                  disabled={!!trace || !etl.trim()}
                  onClick={() =>
                    void work("正在导入 ETL…", (s) => open("import", s))
                  }
                >
                  导入
                </button>{" "}
              </>
            )}
            {trace && (
              <>
                {!shared && (
                  <button
                    onClick={() =>
                      void work("正在关闭…", async (s) => {
                        await rpc("close", { traceId: trace }, s);
                        if (alive.current) {
                          setTrace("");
                          clear();
                        }
                      })
                    }
                  >
                    关闭记录
                  </button>
                )}{" "}
                <button
                  onClick={() =>
                    void work("正在读取 ETL…", (s) => {
                      clear();
                      return inspect(trace, undefined, s);
                    })
                  }
                >
                  重新读取进程
                </button>
              </>
            )}
          </div>
        </details>
      </fieldset>

      {showRecording && (
        <fieldset
          className="ad-profiler-options"
          disabled={initializing || !!busy}
        >
          <legend>默认配置</legend>
          <p className="ad-hint">保存后用于后续录制；此页不会开始录制。</p>
          <label>
            默认进程筛选
            <input
              value={settingsDraft.filter}
              onChange={(event) =>
                setSettingsDraft({
                  ...settingsDraft,
                  filter: event.target.value,
                })
              }
            />
          </label>
          <label className="ad-profiler-duration">
            默认录制秒数
            <input
              type="number"
              min="5"
              max="15"
              value={settingsDraft.seconds}
              onChange={(event) =>
                setSettingsDraft({
                  ...settingsDraft,
                  seconds: event.target.value,
                })
              }
            />
          </label>
          <label>
            本地 PDB 目录（可留空）
            <input
              value={settingsDraft.pdb}
              onChange={(event) =>
                setSettingsDraft({ ...settingsDraft, pdb: event.target.value })
              }
            />
          </label>
          <div className="ad-profiler-form-actions">
            <button
              className="ad-primary"
              type="button"
              onClick={() =>
                void work("正在保存默认配置…", async (signal) => {
                  setDefaultsNotice("");
                  const next = {
                    processFilter: settingsDraft.filter,
                    duration: Number(settingsDraft.seconds),
                    pdb: settingsDraft.pdb.trim(),
                  };
                  await rpc("saveDefaults", next, signal);
                  if (!alive.current || signal.aborted) return;
                  defaultsEdited.current = true;
                  setProcessFilter(next.processFilter);
                  setDuration(String(next.duration));
                  if (pdb !== next.pdb) setReport(undefined);
                  setPdb(next.pdb);
                  setDefaultsNotice("默认配置已保存。");
                })
              }
            >
              保存默认配置
            </button>
            <span role="status">{defaultsNotice}</span>
          </div>
        </fieldset>
      )}

      {enabled && !trace && !showRecording && (
        <div className="ad-profiler-recording-actions">
          <button
            type="button"
            className="ad-primary"
            disabled={
              initializing ||
              !!busy ||
              !target ||
              loadingTargets ||
              !!targetError
            }
            onClick={() =>
              void work("正在录制性能数据…", (s) =>
                open("record", s, shared || !!sendPrompt),
              )
            }
          >
            录制
          </button>
        </div>
      )}

      {trace && (
        <section
          hidden={showRecording}
          className="ad-profiler-workspace"
          aria-label="分析结果"
        >
          <header className="ad-profiler-header">
            <div>
              <h3>选区与分析</h3>
              <p>
                {shared
                  ? "选好类别和时间，再点「让 AI 分析」。"
                  : "选择分析类别和区间，结果在当前对话查看。"}
              </p>
            </div>
          </header>
          {defaultsNotice && !showRecording && (
            <p role="status">{defaultsNotice}</p>
          )}
          {sendPrompt &&
            aiNotice &&
            (aiPrompt?.key === aiKey ||
              aiNotice.startsWith("未确认") ||
              aiNotice.startsWith("已提交")) && (
              <div>
                <p role="status">{aiNotice}</p>
                {aiNotice.startsWith("未确认") && (
                  <button type="button" onClick={() => setAiNotice("")}>
                    已检查对话，解除发送限制
                  </button>
                )}
              </div>
            )}
          {!shared && (
            <details className="ad-profiler-options">
              <summary>手动复制分析请求</summary>
              <p>
                准备所选进程和 ETL 区间的只读证据。复制请求并发到当前 DSH
                对话后，AI
                才会取证；不会重新录制。进程内存证据使用整段内存采样，不和 ETL
                时间混算。
              </p>
              <button
                type="button"
                disabled={
                  !rangeValid ||
                  !!busy ||
                  initializing ||
                  aiNotice.startsWith("未确认")
                }
                onClick={() => void work("正在准备 AI 分析…", prepareAi)}
              >
                生成 AI 分析请求
              </button>
              {aiPrompt?.key === aiKey && !aiNotice.startsWith("未确认") && (
                <>
                  <label>
                    {aiExpired
                      ? "证据已过期，请重新生成"
                      : "复制下方请求到当前对话（证据有效期 15 分钟）"}
                    <textarea
                      readOnly
                      rows={4}
                      value={aiExpired ? "" : aiPrompt.text}
                      onFocus={(event) => event.currentTarget.select()}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={aiExpired}
                    onClick={async () => {
                      if (Date.now() >= aiPrompt.expiresAt) {
                        setAiExpired(true);
                        return;
                      }
                      try {
                        await navigator.clipboard.writeText(aiPrompt.text);
                        setAiNotice("已复制，回到当前对话发送即可。");
                      } catch {
                        setAiNotice("剪贴板不可用，请手动复制文本框。");
                      }
                    }}
                  >
                    复制分析请求
                  </button>
                  {aiNotice && <p role="status">{aiNotice}</p>}
                </>
              )}
              <p className="ad-hint">
                发送后，当前会话模型可读取逐事件调用栈、内存地址标识、符号名和源码文件名；不会接收原始
                ETL。
              </p>
            </details>
          )}
          <div
            className="ad-profiler-tabs"
            role="tablist"
            aria-label="分析类别"
          >
            {views.map(({ id, label }, i) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`${viewId}-tab-${id}`}
                aria-controls={`${viewId}-${id}`}
                aria-selected={view === id}
                tabIndex={view === id ? 0 : -1}
                onClick={() => setView(id)}
                onKeyDown={(e) => {
                  const index =
                    e.key === "ArrowRight"
                      ? (i + 1) % views.length
                      : e.key === "ArrowLeft"
                        ? (i + views.length - 1) % views.length
                        : e.key === "Home"
                          ? 0
                          : e.key === "End"
                            ? views.length - 1
                            : -1;
                  if (index < 0) return;
                  e.preventDefault();
                  setView(views[index].id);
                  e.currentTarget.parentElement
                    ?.querySelectorAll<HTMLButtonElement>("[role=tab]")
                    [index]?.focus();
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div hidden={!shared && view === "memory"}>
            <fieldset
              className="ad-profiler-options"
              disabled={initializing || !!busy}
            >
              <legend>所选时间范围</legend>
              {view !== "cpu" && rangeLabel && (
                <p>当前区间来源：{rangeLabel}。可在下方修改开始和结束时间。</p>
              )}
              <label>
                进程{" "}
                <select
                  value={processIndex}
                  onChange={(e) => {
                    const p = processes.find(
                      (p) => String(p.index) === e.target.value,
                    );
                    if (p)
                      void work("正在读取 Present 事件…", (s) =>
                        selectProcess(trace, p, s),
                      );
                  }}
                >
                  <option value="" disabled>
                    选择进程
                  </option>
                  {processes.map((p) => (
                    <option key={p.index} value={p.index}>
                      {p.name} · PID {p.pid} · {round(p.startMs)}–
                      {round(p.endMs)} ms
                    </option>
                  ))}
                </select>
              </label>
              {view === "cpu" && timelineNote && <p>{timelineNote}</p>}
              {processIndex && (
                <>
                  <div hidden={view !== "cpu"}>
                    <p>
                      {streams.length
                        ? "DXGI Present 间隔，不等同于游戏逻辑帧。每组保留最慢间隔。"
                        : rangeLabel === "整个堆录制区间"
                          ? "专项结果默认分析整个区间，未读取 Present；可手选时间范围。"
                          : "没有可用的 DXGI Present 流；仍可手选时间范围。"}
                    </p>
                    {!!streams.length && (
                      <>
                        <label>
                          交换链{" "}
                          <select
                            value={streamIndex}
                            onChange={(e) => setStreamIndex(e.target.value)}
                          >
                            {streams.map((v, i) => (
                              <option key={i} value={i}>
                                {v.swapChain} · {v.presents.length} 次
                              </option>
                            ))}
                          </select>
                        </label>
                        <div
                          aria-label="Present 间隔时间线"
                          style={{
                            display: "flex",
                            alignItems: "end",
                            overflowX: "auto",
                            gap: 2,
                            minHeight: 70,
                            marginBlock: 10,
                          }}
                        >
                          {displayed.map((f) => (
                            <button
                              key={f.i}
                              type="button"
                              title={round(f.endMs - f.startMs) + " ms"}
                              aria-label={
                                "间隔 " +
                                (f.i + 1) +
                                "：" +
                                round(f.endMs - f.startMs) +
                                " ms"
                              }
                              style={{
                                height: Math.max(
                                  8,
                                  ((f.endMs - f.startMs) * 70) / peak,
                                ),
                                minWidth: 5,
                                padding: 0,
                                flex: "1 0 5px",
                              }}
                              aria-pressed={
                                Number(start) === f.startMs &&
                                Number(end) === f.endMs
                              }
                              onClick={() => analyzeInterval(f)}
                            />
                          ))}
                        </div>
                        <label>
                          选择任意间隔{" "}
                          <select
                            value=""
                            onChange={(e) => {
                              const f = frames[Number(e.target.value)];
                              if (f) analyzeInterval(f);
                            }}
                          >
                            <option value="" disabled>
                              选择…
                            </option>
                            {frames.map((f) => (
                              <option key={f.i} value={f.i}>
                                {f.i + 1} · {round(f.startMs)} ms ·{" "}
                                {round(f.endMs - f.startMs)} ms
                              </option>
                            ))}
                          </select>
                        </label>
                      </>
                    )}
                  </div>
                  <div className="ad-row ad-profiler-range">
                    <label>
                      开始 ms{" "}
                      <input
                        type="number"
                        step="any"
                        value={start}
                        onChange={(e) => {
                          setStart(e.target.value);
                          setRangeLabel("手选时间范围");
                          setReport(undefined);
                        }}
                      />
                    </label>{" "}
                    <label>
                      结束 ms{" "}
                      <input
                        type="number"
                        step="any"
                        value={end}
                        onChange={(e) => {
                          setEnd(e.target.value);
                          setRangeLabel("手选时间范围");
                          setReport(undefined);
                        }}
                      />
                    </label>
                  </div>
                  {selectedProc && (
                    <p>
                      堆与网络可选范围：{round(selectedProc.startMs)}–
                      {round(selectedProc.endMs)} ms（ETL 时间）。
                    </p>
                  )}
                  <button
                    hidden={view !== "cpu" || !!sendPrompt}
                    disabled={!rangeValid || !symbolsValid}
                    onClick={() =>
                      void work("正在分析 CPU 样本…", (s) =>
                        analyze(
                          trace,
                          Number(processIndex),
                          { startMs: Number(start), endMs: Number(end) },
                          rangeLabel || "手选时间范围",
                          s,
                        ),
                      )
                    }
                  >
                    分析此区间 CPU
                  </button>
                </>
              )}
            </fieldset>
          </div>
          {shared ? (
            <section className="ad-profiler-ai" aria-label="AI 分析">
              <div className="ad-profiler-ai-controls">
                <p className="ad-hint">
                  {route ? (
                    <>
                      使用{" "}
                      <strong>
                        {route.provider} / {route.model}
                      </strong>{" "}
                      分析选区；不上传原始 ETL。
                    </>
                  ) : (
                    routeError || "正在读取模型配置…"
                  )}
                </p>
                {routeError && (
                  <button
                    type="button"
                    onClick={() => setRouteReload((n) => n + 1)}
                  >
                    刷新模型配置
                  </button>
                )}
                <button
                  type="button"
                  className="ad-primary"
                  disabled={
                    initializing ||
                    !!busy ||
                    !rangeValid ||
                    !symbolsValid ||
                    !route ||
                    !!submittingSelection ||
                    run?.checking ||
                    run?.unknown ||
                    !!pendingJobId
                  }
                  onClick={() => void startSharedAi()}
                >
                  让 AI 分析
                </button>{" "}
                {(run?.unknown || run?.notice) && (
                  <button
                    type="button"
                    disabled={run.checking}
                    onClick={() => setAiReload((n) => n + 1)}
                  >
                    查询已有分析
                  </button>
                )}
                {run?.unknown && run.canUnlock && !run.checking && (
                  <button
                    type="button"
                    onClick={() => updateAiRun(selectionKey, () => ({}))}
                  >
                    解除重试限制
                  </button>
                )}
              </div>
              {!rangeValid && !busy && (
                <p className="ad-hint">请选择进程和有效时间区间。</p>
              )}
              {!symbolsValid && (
                <p className="ad-hint">
                  请清空 PDB 目录或改用本地盘符绝对路径。
                </p>
              )}
              {submittingSelection && submittingSelection !== selectionKey && (
                <p role="status">正在提交另一选区的分析…</p>
              )}
              {run?.notice && <p role="status">{run.notice}</p>}
              {run?.checking && !run.notice && (
                <p role="status">正在查找所选区间的分析…</p>
              )}
              {run?.job && (
                <p role="status">
                  {run.job.status === "queued"
                    ? "分析已排队…"
                    : run.job.status === "collecting"
                      ? "正在读取所选区间的性能证据…"
                      : run.job.status === "generating"
                        ? "模型正在分析所选区间…"
                        : run.job.status === "succeeded" ||
                            run.job.status === "completed"
                          ? "分析已完成。"
                          : `分析未完成${run.job.error ? `：${run.job.error}` : "。"} 可直接重试，不用重录。`}
                </p>
              )}
              {run?.job?.selection?.provider &&
                run.job.selection.model &&
                (run.job.selection.provider !== route?.provider ||
                  run.job.selection.model !== route?.model) && (
                  <p className="ad-hint">
                    本次分析模型：{run.job.selection.provider} /{" "}
                    {run.job.selection.model}
                  </p>
                )}
              {typeof run?.job?.result === "string" && (
                <ProfilerReport key={run.job.id} text={run.job.result} />
              )}
            </section>
          ) : (
            <div className="ad-profiler-recording-actions">
              <button
                type="button"
                className="ad-primary"
                disabled={
                  initializing ||
                  !!busy ||
                  !rangeValid ||
                  aiNotice.startsWith("未确认")
                }
                onClick={() =>
                  void work("正在提交 AI 分析…", (s) =>
                    prepareAi(s, !!sendPrompt),
                  )
                }
              >
                分析
              </button>
              {!rangeValid && !busy && (
                <p className="ad-hint">请选择进程和有效时间区间。</p>
              )}
            </div>
          )}
          {shared && (
            <details
              className="ad-profiler-options ad-profiler-history"
              onToggle={(e) => setHistoryOpen(e.currentTarget.open)}
            >
              <summary>这份录制的历史 AI 分析</summary>
              <div className="ad-profiler-history-toolbar">
                <p className="ad-hint">最近 10 份报告 · 查看时不改变当前选区</p>
                <button
                  type="button"
                  onClick={() => setHistoryReload((n) => n + 1)}
                >
                  刷新
                </button>
              </div>
              {history?.traceId !== trace ? (
                <p role="status">正在读取历史分析…</p>
              ) : history.error ? (
                <p role="status">{history.error}</p>
              ) : history.jobs.length ? (
                <ul className="ad-profiler-history-list">
                  {history.jobs.map((job) => (
                    <li key={job.id}>
                      <button
                        type="button"
                        className="ad-profiler-history-entry"
                        aria-pressed={historicalJob?.id === job.id}
                        onClick={() =>
                          setHistoryResult({ traceId: trace, id: job.id })
                        }
                      >
                        <strong>
                          {views.find(
                            (item) => item.id === job.selection?.focus,
                          )?.label ?? "性能分析"}
                        </strong>
                        {job.selection && (
                          <span className="ad-profiler-history-range">
                            {round(job.selection.startMs)}–
                            {round(job.selection.endMs)} ms
                          </span>
                        )}
                        <span className="ad-profiler-history-view">
                          {historicalJob?.id === job.id ? "已打开" : "查看报告"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>这份录制尚无已完成的分析。</p>
              )}
              {historicalJob && (
                <section
                  className="ad-profiler-history-report"
                  aria-label="历史 AI 分析结论"
                >
                  <h4>历史分析结论</h4>
                  {historicalJob.selection && (
                    <p className="ad-hint">
                      本次分析模型：{historicalJob.selection.provider} /{" "}
                      {historicalJob.selection.model}
                    </p>
                  )}
                  <ProfilerReport
                    key={historicalJob.id}
                    text={historicalJob.result ?? ""}
                  />
                </section>
              )}
            </details>
          )}
          <section {...pane("cpu")}>
            {!report && (
              <p className="ad-profiler-empty">
                {busy
                  ? "正在读取记录或分析区间…"
                  : sendPrompt
                    ? "选好区间后点「让 AI 分析」。"
                    : "请选择进程和时间范围，再运行 CPU 分析。"}
              </p>
            )}
            {report && (
              <>
                <h3>CPU 采样热点</h3>
                <p>
                  {rangeLabel}（{round(Number(start))}–{round(Number(end))}{" "}
                  ms）：
                  {report.samples} 个 CPU 样本，其中 {report.stackSamples}{" "}
                  个有调用栈。
                  {report.intervalMs
                    ? "CPU 权重为估算，不是函数单次调用时间。"
                    : "采样间隔未知，只显示样本计数。"}
                </p>
                {report.matchedPdbs !== undefined && (
                  <details>
                    <summary>本地 PDB 匹配：{report.matchedPdbs} 个</summary>
                    {!!report.matchedSymbolModules?.length && (
                      <p>已匹配：{report.matchedSymbolModules.join("、")}</p>
                    )}
                    {!!report.unmatchedSymbolModules?.length && (
                      <p>未匹配：{report.unmatchedSymbolModules.join("、")}</p>
                    )}
                  </details>
                )}
                <details>
                  <summary>
                    CPU 采样源码行（本地 PDB） ·{" "}
                    {report.sourceLines?.length ?? 0} 条
                  </summary>
                  <p>
                    汇总当前进程在所选 CPU 区间的各线程采样，最多展示样本最多的
                    100 条源码位置。 这些位置不是内存分配来源，也不会随内存 A/B
                    自动切换。
                  </p>
                  {report.sourceLines?.length ? (
                    <div
                      className="ad-profiler-table-wrap"
                      role="region"
                      aria-label="源码表滚动区"
                      tabIndex={0}
                    >
                      <table
                        className="ad-profiler-table"
                        aria-label="CPU 采样源码行"
                      >
                        <thead>
                          <tr>
                            <th scope="col">源码位置</th>
                            <th scope="col">函数</th>
                            <th scope="col">样本</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report.sourceLines.map((s) => (
                            <tr
                              key={JSON.stringify([s.file, s.line, s.function])}
                            >
                              <th scope="row">
                                <code>
                                  {s.file}:{s.line}
                                </code>
                              </th>
                              <td>{s.function}</td>
                              <td>{s.samples}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p>
                      此区间没有可用的源码行。可填写与目标构建匹配的本地原生
                      PDB，再分析 CPU 区间。
                    </p>
                  )}
                </details>
                {report.warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
                <p>
                  {report.mainThreadId == null
                    ? "主线程：无法从本次录制确认"
                    : "推定主线程：TID " +
                      report.mainThreadId +
                      (report.threads.some((t) => t.tid === report.mainThreadId)
                        ? ""
                        : "（不在当前热点列表中）")}
                </p>
                {focus && (
                  <>
                    <label>
                      线程{" "}
                      <select
                        value={thread}
                        onChange={(e) => {
                          setThread(e.target.value);
                          setShowAllFunctions(false);
                        }}
                      >
                        {report.threads.map((t, i) => (
                          <option key={i} value={i}>
                            {t.tid === report.mainThreadId
                              ? "推定主线程 · "
                              : ""}
                            TID {t.tid} · {t.samples} 样本
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="ad-profiler-summary">
                      <h4>先看：CPU 实际采到了哪些函数？</h4>
                      <p>
                        当前线程：TID {focus.tid} · {weight(focus.samples)}
                        。以下按自身采样降序。
                      </p>
                      {topOwn.length ? (
                        <ul>
                          {topOwn.map((f, i) => (
                            <li key={i}>
                              <code>{f.name}</code>
                              <strong>
                                {weightShort(f.self)} · {percent(f.self)}
                              </strong>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p>没有可展示的自身采样热点。</p>
                      )}
                    </div>
                    <h4>函数明细</h4>
                    <p className="ad-hint">
                      自身：采样指令落在该函数。含子调用：只要该函数出现在栈里就计入；同一份样本会出现在多行，不能相加。「—」表示没有自身样本，不是函数不耗时。
                    </p>
                    <label>
                      函数耗时排序{" "}
                      <select
                        value={functionSort}
                        onChange={(e) =>
                          setFunctionSort(
                            e.target.value === "self" ? "self" : "inclusive",
                          )
                        }
                      >
                        <option value="inclusive">
                          含子调用 CPU 时间：从高到低
                        </option>
                        <option value="self">自身 CPU 时间：从高到低</option>
                      </select>
                    </label>
                    <div className="ad-profiler-table-wrap">
                      <table className="ad-profiler-table">
                        <thead>
                          <tr>
                            <th>函数 / 模块偏移</th>
                            <th>自身 CPU</th>
                            <th>含子调用 CPU</th>
                            <th>占该线程样本</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sortedFunctions
                            .slice(0, showAllFunctions ? 40 : 8)
                            .map((f, i) => (
                              <tr key={i}>
                                <td>
                                  <code>{f.name}</code>
                                </td>
                                <td>{f.self ? weightShort(f.self) : "—"}</td>
                                <td>{weightShort(f.inclusive)}</td>
                                <td>{percent(f[functionSort])}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                    {sortedFunctions.length > 8 && (
                      <button
                        type="button"
                        aria-expanded={showAllFunctions}
                        onClick={() => setShowAllFunctions((v) => !v)}
                      >
                        {showAllFunctions
                          ? "收起函数明细"
                          : "展开全部 " + sortedFunctions.length + " 个函数"}
                      </button>
                    )}
                    {!!focus.stacks?.length && (
                      <details className="ad-profiler-stacks">
                        <summary>
                          代表调用链（{focus.stacks.length} 条）
                        </summary>
                        <p className="ad-hint">
                          每条从调用方到被调用方。权重是整条链的采样估算，不是每个函数的耗时。
                        </p>
                        {focus.stacks.map((s, i) => (
                          <details key={i}>
                            <summary>
                              路径 {i + 1} · {weight(s.samples)} · 采样点：
                              <code>{s.frames.at(-1) ?? "未知"}</code>
                            </summary>
                            <ol>
                              {s.frames.map((f, j) => (
                                <li key={j}>{f}</li>
                              ))}
                            </ol>
                          </details>
                        ))}
                      </details>
                    )}
                  </>
                )}
              </>
            )}
          </section>
          <section {...pane("memory")}>
            {memory?.traceId === trace ? (
              <MemorySection
                key={trace}
                memory={memory.recording}
                target={memory.target}
              />
            ) : (
              <p className="ad-profiler-empty">
                尚未读取此记录的进程内存样本。
              </p>
            )}
          </section>
          <section {...pane("heap")}>
            <h3>堆分配 A/B</h3>
            <p>使用所选 ETL 区间；需要专项录制或含堆事件的 ETL。</p>
            <button
              type="button"
              hidden={!!sendPrompt}
              disabled={!rangeValid || !symbolsValid || !!busy || initializing}
              onClick={() => analyzeDetail("heap")}
            >
              分析堆分配 A/B
            </button>
            {detailNotice?.key === heapKey && detailNotice.text && (
              <p role="status">{detailNotice.text}</p>
            )}
            {heap?.key === heapKey && <HeapDetails result={heap.result} />}
          </section>
          <section {...pane("network")}>
            <h3>网络流量</h3>
            <p>使用所选 ETL 区间；需要录制网络元数据或导入含网络事件的 ETL。</p>
            <button
              type="button"
              hidden={!!sendPrompt}
              disabled={!rangeValid || !!busy || initializing}
              onClick={() => analyzeDetail("network")}
            >
              分析网络流量
            </button>
            {detailNotice?.key === detailKey && detailNotice.text && (
              <p role="status">{detailNotice.text}</p>
            )}
            {network?.key === detailKey && (
              <NetworkDetails result={network.result} />
            )}
          </section>
        </section>
      )}
      {trace && !busy && !initializing && memory?.traceId !== trace && (
        <button
          type="button"
          onClick={() =>
            void work("正在读取记录…", (s) => inspect(trace, undefined, s))
          }
        >
          重新读取记录
        </button>
      )}
    </section>
  );
}
