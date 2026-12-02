import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { build } from "esbuild";
import React from "react";
import { act, create } from "react-test-renderer";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const bundle = await build({
  entryPoints: ["src/client/profiler.tsx"],
  bundle: true,
  format: "cjs",
  platform: "node",
  external: ["react"],
  write: false,
});
const module = { exports: {} };
vm.runInNewContext(bundle.outputFiles[0].text, {
  module,
  exports: module.exports,
  require: createRequire(import.meta.url),
  AbortController,
  setTimeout,
  clearTimeout,
});
const { ProfilerPanel } = module.exports;
const proc = { index: 42, pid: 21292, name: "soul", startMs: 0, endMs: 400 };
const soul = { pid: 21292, name: "soul", startTicks: "639307493692579749" };
const body = (node) =>
  node.children.map((c) => (typeof c === "string" ? c : body(c))).join("");
async function mount(
  t,
  {
    streams = [],
    failFrames = false,
    failAnalyze = false,
    sendPrompt,
    refreshed = soul,
    failProcessList = false,
    failReplacement = false,
    reportThreads = [],
    mainThreadId = null,
    sourceLines,
    memory,
    previous = {},
    savedDefaults = { processFilter: "", duration: 7, pdb: "" },
  } = {},
) {
  const calls = [];
  const connection = {
    rpc: {
      async call(channel, endpoint, args) {
        assert.equal(channel, "/auto-debug-profiler-rpc");
        assert.equal(args.sessionId, "owner");
        if (endpoint === "getDefaults")
          return {
            ok: true,
            value: savedDefaults,
          };
        if (endpoint === "current") return { ok: true, value: previous };
        if (endpoint === "saveDefaults") {
          return { ok: true, value: args };
        }
        if (endpoint === "processes") {
          const selected = calls.some((c) => c.endpoint === "processes")
            ? refreshed
            : soul;
          calls.push({ endpoint });
          if (failProcessList)
            throw new Error(
              "transport failure for /auto-debug-profiler-rpc/processes: HTTP 405",
            );
          return {
            ok: true,
            value: {
              processes: [
                selected,
                { pid: 7, name: "other", startTicks: "42" },
              ],
            },
          };
        }
        calls.push({ endpoint, ...args });
        if (
          (endpoint === "record" && args.replaceTraceId && failReplacement) ||
          (endpoint === "frames" && failFrames) ||
          (endpoint === "analyze" && failAnalyze)
        )
          return { ok: false, error: { code: "FAILED", message: "测试错误" } };
        return {
          ok: true,
          value: {
            record: {
              traceId: args.replaceTraceId ? "new-trace" : "trace",
              pid: 21292,
            },
            inspect: { processes: [proc], memory },
            frames: { streams },
            prepareEvidence: {
              evidenceId: "fixture-evidence",
              expiresAt: Date.now() + 15 * 60_000,
            },
            heap: { available: false, warnings: ["缺少堆事件"], rows: [] },
            network: {
              available: false,
              warnings: ["缺少网络事件"],
              buckets: [],
              peers: [],
            },
            analyze: {
              samples: 17,
              stackSamples: 16,
              intervalMs: 1,
              warnings: [],
              threads: reportThreads,
              mainThreadId,
              sourceLines,
            },
          }[endpoint],
        };
      },
    },
  };
  let tree;
  await act(async () => {
    tree = create(
      React.createElement(ProfilerPanel, {
        connection,
        sessionId: "owner",
        sendPrompt,
      }),
    );
  });
  t.after(async () => {
    await act(async () => tree.unmount());
  });
  const button = (label) =>
    tree.root.findAllByType("button").find((n) => body(n) === label);
  const select = () => tree.root.findAllByType("select")[0];
  const choose = async () => {
    const option = select()
      .findAllByType("option")
      .find((n) => body(n).includes("soul"));
    await act(async () =>
      select().props.onChange({ target: { value: option.props.value } }),
    );
  };
  const start = async () => {
    assert.equal(button("录制").props.disabled, true);
    await choose();
    assert.equal(button("录制").props.disabled, false);
    await act(async () => button("录制").props.onClick());
  };
  return {
    tree,
    calls,
    button,
    start,
    choose,
    select,
    tab: (label) =>
      tree.root.findAllByProps({ role: "tab" }).find((n) => body(n) === label),
    text: () =>
      body(tree.root.findByProps({ className: "ad-root ad-profiler-page" })),
  };
}
test("restored process memory shows whole-recording peaks and stays separate from CPU ranges", async (t) => {
  const mib = 1024 ** 2;
  const x = await mount(t, {
    previous: { traceId: "saved", pid: proc.pid },
    memory: {
      durationMs: 5000,
      missedSamples: 17,
      samples: [
        { elapsedMs: 0, workingSetBytes: 32 * mib, privateBytes: 20 * mib },
        { elapsedMs: 250, workingSetBytes: 57 * mib, privateBytes: 28 * mib },
        { elapsedMs: 1000, workingSetBytes: 50 * mib, privateBytes: 29 * mib },
      ],
    },
  });
  const summary = x.tree.root.findByProps({
    "aria-label": "进程内存 A/B 对比",
  });
  assert.match(
    body(summary),
    /工作集32\.00 MiB50\.00 MiB\+18\.00 MiB57\.00 MiB/,
  );
  assert.match(
    body(summary),
    /私有字节20\.00 MiB29\.00 MiB\+9\.00 MiB29\.00 MiB/,
  );
  assert.match(x.text(), /17 次采样未取得数据/);
  assert.match(x.text(), /采样进程：soul · PID 21292/);
  assert(x.tab("进程内存"));
  assert.match(x.text(), /不随 CPU 进程或区间切换/);
  const chart = x.tree.root.findByProps({
    "aria-label": "工作集和私有字节随录制时间的变化",
  });
  assert.equal(chart.findAllByType("polyline").length, 2); // no line across the gap
  const control = (label) =>
    x.tree.root
      .findAllByType("label")
      .find((l) => l.children.includes(label))
      .findByType("select");
  await act(async () =>
    control("基线 A").props.onChange({ target: { value: "1" } }),
  );
  assert.match(body(summary), /工作集57\.00 MiB50\.00 MiB-7\.00 MiB57\.00 MiB/);
  assert.match(x.text(), /750 ms · 2 个有效样本 · 2 个采样点缺失/);
  await act(async () => x.tab("CPU 热点").props.onClick());
  await act(async () => x.tab("进程内存").props.onClick());
  assert.equal(control("基线 A").props.value, 1);
  await act(async () =>
    control("对比 B").props.onChange({ target: { value: "0" } }),
  );
  assert.match(x.text(), /请选择晚于 A 的 B/);
  assert.equal(
    x.tree.root.findAllByProps({ "aria-label": "进程内存 A/B 对比" }).length,
    0,
  );
  await act(async () => x.button("重置为首末样本").props.onClick());
  assert.match(x.text(), /1000 ms · 3 个有效样本 · 2 个采样点缺失/);
  assert.equal(x.calls.filter((r) => r.endpoint === "analyze").length, 1);
});

test("source rows describe CPU instruction samples, not allocations", async (t) => {
  const x = await mount(t, {
    previous: { traceId: "cpu", pid: proc.pid },
    sourceLines: [
      { file: "fixture.cpp", line: 42, function: "Work", samples: 7 },
    ],
  });
  const table = x.tree.root.findByProps({ "aria-label": "CPU 采样源码行" });
  assert.match(body(table), /fixture.cpp:42Work7/);
  assert.match(x.text(), /不是内存分配来源/);
});

test("AI evidence requires explicit preparation and produces a request for the current chat", async (t) => {
  const x = await mount(t, { previous: { traceId: "saved", pid: proc.pid } });
  assert.equal(
    x.calls.some((c) => c.endpoint === "prepareEvidence"),
    false,
  );
  await act(async () => x.tab("堆分配").props.onClick());
  await act(async () => x.button("生成 AI 分析请求").props.onClick());
  assert.deepEqual(
    x.calls.find((c) => c.endpoint === "prepareEvidence"),
    {
      endpoint: "prepareEvidence",
      sessionId: "owner",
      traceId: "saved",
      processIndex: 42,
      startMs: 0,
      endMs: 400,
      pdbDir: "",
    },
  );
  const req = x.tree.root.findByType("textarea").props.value;
  assert.match(req, /auto_debug_profiler_evidence/);
  assert.match(req, /fixture-evidence/);
  assert.match(req, /保留的分配/);
  assert.equal(
    x.calls.some((c) => c.endpoint === "record"),
    false,
  );
});

test("direct AI sends once to current chat without starting a fixed report", async (t) => {
  const messages = [];
  const x = await mount(t, {
    previous: { traceId: "saved", pid: proc.pid },
    sendPrompt: async (...args) => {
      messages.push(args);
      return { accepted: true };
    },
  });
  assert.equal(
    x.calls.some((c) => c.endpoint === "analyze"),
    false,
  );
  await act(async () => x.tab("堆分配").props.onClick());
  await act(async () => x.button("分析").props.onClick());
  assert.equal(messages.length, 1);
  assert.equal(messages[0][1], "fixture-evidence");
  assert.match(messages[0][0], /完整已记录调用栈/);
  assert.match(messages[0][0], /heap-events/);
  assert.match(x.text(), /已提交到当前对话/);
  assert(
    !x.calls.some(
      (c) =>
        c.endpoint === "analyze" ||
        c.endpoint === "heap" ||
        c.endpoint === "record",
    ),
  );
});

test("result tabs expose one panel and do not rerun analysis", async (t) => {
  const x = await mount(t, { previous: { traceId: "saved", pid: proc.pid } });
  const panels = () => x.tree.root.findAllByProps({ role: "tabpanel" });
  assert.equal(panels().length, 4);
  assert.equal(panels().filter((p) => !p.props.hidden).length, 1);
  assert.equal(x.tab("CPU 热点").props["aria-selected"], true);
  const count = x.calls.length;
  await act(async () => x.tab("进程内存").props.onClick());
  const active = panels().find((p) => !p.props.hidden);
  assert.equal(active.props.id, x.tab("进程内存").props["aria-controls"]);
  assert.match(body(active), /此记录没有内存样本/);
  let focusCount = 0;
  const buttons = [0, 1, 2, 3].map(() => ({ focus: () => focusCount++ }));
  await act(async () =>
    x.tab("进程内存").props.onKeyDown({
      key: "End",
      preventDefault() {},
      currentTarget: { parentElement: { querySelectorAll: () => buttons } },
    }),
  );
  assert.equal(x.tab("网络流量").props["aria-selected"], true);
  assert.equal(focusCount, 1);
  assert.equal(x.calls.length, count);
});

test("the primary button records first and only sends after switching to analysis", async (t) => {
  const messages = [];
  const x = await mount(t, {
    sendPrompt: async (text) => {
      messages.push(text);
      return { accepted: true };
    },
  });
  const button = () => x.button("录制");
  const capture = () =>
    x.tree.root.findByProps({ className: "ad-profiler-capture" });
  assert.equal(capture().props.hidden, false);
  assert.equal(x.button("分析"), undefined);
  assert.equal(button().props.disabled, true);
  await x.choose();
  assert.equal(button().props.disabled, false);
  assert.equal(
    x.calls.some((c) => c.endpoint === "record"),
    false,
  );
  await act(async () => button().props.onClick());
  const stages = x.calls.filter((c) =>
    ["record", "inspect", "prepareEvidence", "heap", "analyze"].includes(
      c.endpoint,
    ),
  );
  assert.deepEqual(
    stages.map((c) => c.endpoint),
    ["record", "inspect"],
  );
  assert.equal(stages[0].includeHeap, true);
  assert.equal(messages.length, 0);
  assert.equal(x.button("录制"), undefined);
  assert.equal(capture().props.hidden, true);
  assert.equal(
    x.tree.root.findByProps({ "aria-current": "step" }).children[0],
    "2. 分析",
  );
  const orderedText = x.text();
  const categoryAt = orderedText.indexOf("CPU 热点");
  const rangeAt = orderedText.indexOf("所选时间范围", categoryAt);
  assert(categoryAt >= 0 && rangeAt > categoryAt);
  const analysisAction = x.button("分析");
  const section = x.tree.root.findByProps({ "aria-label": "分析结果" });
  const controls = section.findAll(
    (n) =>
      n.type === "fieldset" || (n.type === "button" && n === analysisAction),
  );
  assert.deepEqual(
    controls.map((n) => n.type),
    ["fieldset", "button"],
  );
  await act(async () => x.button("录制设置").props.onClick());
  assert.equal(capture().props.hidden, true);
  await act(async () => x.button("保存默认配置").props.onClick());
  assert.match(x.text(), /默认配置已保存/);
  assert.equal(x.calls.filter((c) => c.endpoint === "record").length, 1);
  assert.equal(section.props.hidden, true);
  await act(async () => x.button("返回性能分析").props.onClick());
  assert.equal(section.props.hidden, false);
  assert.equal(capture().props.hidden, true);
  assert.equal(x.button("分析").props.disabled, false);
  await act(async () => x.button("分析").props.onClick());
  const evidence = x.calls.find((c) => c.endpoint === "prepareEvidence");
  assert.equal(evidence.traceId, "trace");
  assert.equal(evidence.processIndex, 42);
  assert.equal(evidence.endMs, 400);
  assert.equal(x.calls.filter((c) => c.endpoint === "record").length, 1);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /完整已记录调用栈/);
  assert.match(x.text(), /已提交到当前对话/);
});

test("failed one-click recapture does not submit an AI request", async (t) => {
  const messages = [];
  const x = await mount(t, {
    previous: { traceId: "saved", pid: proc.pid },
    failReplacement: true,
    sendPrompt: async (text) => {
      messages.push(text);
      return { accepted: true };
    },
  });
  await x.choose();
  assert.equal(x.button("录制"), undefined);
  await act(async () => x.button("重新录制").props.onClick());
  assert.equal(
    x.calls.find((c) => c.endpoint === "record").replaceTraceId,
    "saved",
  );
  assert.equal(messages.length, 0);
  assert(!x.calls.some((c) => c.endpoint === "prepareEvidence"));
  assert(x.button("分析"));
});

test("network metadata is recorded by default and detail requests use the selected ETL interval", async (t) => {
  const x = await mount(t);
  assert.equal(x.tree.root.findAllByProps({ type: "checkbox" }).length, 0);
  await x.start();
  assert.equal(
    x.calls.find((c) => c.endpoint === "record").includeNetwork,
    true,
  );
  await act(async () => x.button("分析堆分配 A/B").props.onClick());
  await act(async () => x.button("分析网络流量").props.onClick());
  const [heap, network] = x.calls.filter(
    (c) => c.endpoint === "heap" || c.endpoint === "network",
  );
  assert.deepEqual(heap, {
    endpoint: "heap",
    sessionId: "owner",
    traceId: "trace",
    processIndex: 42,
    startMs: 0,
    endMs: 400,
    pdbDir: "",
  });
  assert.deepEqual(network, {
    endpoint: "network",
    sessionId: "owner",
    traceId: "trace",
    processIndex: 42,
    startMs: 0,
    endMs: 400,
  });
  assert.match(x.text(), /缺少堆事件/);
  assert.match(x.text(), /缺少网络事件/);
  const input = x.tree.root
    .findAllByType("label")
    .find((l) => body(l).startsWith("结束 ms"))
    .findByType("input");
  await act(async () => input.props.onChange({ target: { value: "300" } }));
  assert.doesNotMatch(x.text(), /缺少堆事件|缺少网络事件/);
});

test("legacy captures disclose missing memory, not numeric zeros", async (t) => {
  const x = await mount(t, { previous: { traceId: "legacy", pid: proc.pid } });
  assert.match(x.text(), /此记录没有内存样本/);
  assert.equal(
    x.tree.root.findAllByProps({ "aria-label": "进程内存 A/B 对比" }).length,
    0,
  );
});

test("refresh clears a PID reused by a replacement process; search matches the EXE name", async (t) => {
  const x = await mount(t, {
    refreshed: { ...soul, startTicks: "639307493692579750" },
  });
  assert.equal(x.select().props.size, 8);
  assert.match(body(x.select()), /soul.*other/);
  await x.choose();
  const search = (value) =>
    act(async () =>
      x.tree.root
        .findByProps({ placeholder: "例如 soul.exe" })
        .props.onChange({ target: { value } }),
    );
  await search("SL.EXE");
  assert.match(body(x.select()), /soul/);
  assert(!body(x.select()).includes("other"));
  await search("no-such-process");
  assert.deepEqual(
    x
      .select()
      .findAllByType("option")
      .map((o) => o.props.value),
    [""],
  );
  assert.equal(x.button("录制").props.disabled, true);
  await search("");
  assert.match(body(x.select()), /soul.*other/);
  await act(async () => x.button("刷新进程").props.onClick());
  assert.equal(x.select().props.value, "");
  assert.equal(x.button("录制").props.disabled, true);
  assert.deepEqual(
    x.calls.map((c) => c.endpoint),
    ["processes", "processes"],
  );
});
test("a single match has a real placeholder and is selectable without auto-recording", async (t) => {
  const x = await mount(t);
  await act(async () =>
    x.tree.root
      .findByProps({ placeholder: "例如 soul.exe" })
      .props.onChange({ target: { value: "soul" } }),
  );
  const [placeholder, process] = x.select().findAllByType("option");
  assert.equal(placeholder.props.value, x.select().props.value);
  assert.equal(placeholder.props.disabled, true);
  assert.match(body(process), /soul/);
  assert.equal(x.button("录制").props.disabled, true);
  await x.choose();
  assert.equal(x.select().props.value, process.props.value);
  assert.equal(x.button("录制").props.disabled, false);
  assert.deepEqual(
    x.calls.map((c) => c.endpoint),
    ["processes"],
  );
});
test("an unavailable list endpoint reports HTTP 405 instead of no matches", async (t) => {
  const x = await mount(t, { failProcessList: true });
  assert.match(x.text(), /无法加载进程列表.*HTTP 405/);
  assert.doesNotMatch(x.text(), /没有匹配的进程/);
  assert.equal(x.button("录制").props.disabled, true);
});
for (const failReplacement of [false, true]) {
  test(
    "replacement recording uses current identity and " +
      (failReplacement
        ? "keeps old report on capture failure"
        : "analyzes the new trace"),
    async (t) => {
      const x = await mount(t, { failReplacement });
      await x.start();
      await act(async () => x.button("重新录制").props.onClick());
      const calls = x.calls.slice(5);
      assert.equal(calls[0].replaceTraceId, "trace");
      assert.deepEqual(
        calls.map((c) => c.endpoint),
        failReplacement
          ? ["record"]
          : ["record", "inspect", "frames", "analyze"],
      );
      assert.match(x.text(), /17 个 CPU 样本/);
      if (failReplacement) assert.match(x.text(), /测试错误/);
      else assert.equal(calls.at(-1).traceId, "new-trace");
    },
  );
}
test("main thread is marked and selected; function order switches between inclusive and self CPU time", async (t) => {
  const x = await mount(t, {
    mainThreadId: 20,
    reportThreads: [
      { tid: 10, samples: 15, functions: [] },
      {
        tid: 20,
        samples: 2,
        functions: [
          { name: "OwnHot", self: 2, inclusive: 2 },
          { name: "ParentHot", self: 0, inclusive: 3 },
        ],
        stacks: [{ frames: ["caller", "callee"], samples: 2 }],
      },
    ],
  });
  await x.start();
  assert.match(x.text(), /推定主线程：TID 20/);
  const table = x.tree.root.findByType("table");
  assert.match(body(table), /ParentHot.*OwnHot/);
  const summary = x.tree.root.findByProps({ className: "ad-profiler-summary" });
  assert.match(body(summary), /OwnHot.*100.0%/);
  assert.doesNotMatch(body(summary), /ParentHot/);
  assert.match(body(table), /ParentHot—/);
  const sort = x.tree.root
    .findAllByType("select")
    .find((s) => s.props.value === "inclusive");
  await act(async () => sort.props.onChange({ target: { value: "self" } }));
  assert.match(body(table), /OwnHot.*ParentHot/);
  assert(
    x.tree.root
      .findAllByType("ol")
      .some((node) => /callercallee/.test(body(node))),
  );
});
test("opening restores prior recording and applies saved PDB without recording", async (t) => {
  const x = await mount(t, {
    previous: { traceId: "saved", pid: 21292 },
    savedDefaults: { processFilter: "soul", duration: 15, pdb: "D:/Symbols" },
  });
  assert.deepEqual(
    x.calls.map((c) => c.endpoint),
    ["inspect", "frames", "analyze", "processes"],
  );
  assert.equal(x.calls[2].traceId, "saved");
  assert.equal(x.calls[2].pdbDir, "D:/Symbols");
  assert.equal(
    x.tree.root.findByProps({ placeholder: "例如 soul.exe" }).props.value,
    "soul",
  );
  assert.match(x.text(), /17 个 CPU 样本/);
});
const range = (x) => [x.startMs, x.endMs];
test("one recording click reports the slowest interval of the primary swap chain; selecting another interval reanalyzes without recording", async (t) => {
  const x = await mount(t, {
    streams: [
      { swapChain: "main", presents: [10, 30, 125, 145] },
      { swapChain: "secondary", presents: [0, 300] },
    ],
  });
  await x.start();
  assert.deepEqual(
    x.calls.map((c) => c.endpoint),
    ["processes", "record", "inspect", "frames", "analyze"],
  );
  assert.equal(x.calls[1].pid, soul.pid);
  assert.equal(x.calls[1].startTicks, soul.startTicks);
  assert.deepEqual(range(x.calls[4]), [30, 125]);
  assert.equal(x.calls[4].processIndex, 42);
  assert.match(x.text(), /主要交换链最慢 Present 间隔.*17 个 CPU 样本/);
  const interval = x.tree.root
    .findAllByType("button")
    .find((n) => n.props["aria-label"]?.startsWith("间隔 1："));
  await act(async () => interval.props.onClick());
  assert.deepEqual(x.calls.map((c) => c.endpoint).slice(5), ["analyze"]);
  assert.deepEqual(range(x.calls[5]), [10, 30]);
});
for (const failFrames of [false, true]) {
  test(
    (failFrames ? "failed" : "missing") +
      " Present timeline falls back to the whole recording",
    async (t) => {
      const x = await mount(t, { failFrames });
      await x.start();
      assert.deepEqual(range(x.calls[4]), [0, 400]);
      assert.match(x.text(), /整个进程录制区间.*17 个 CPU 样本/);
    },
  );
}
test("analyze failure keeps the recording available and does not retry recording", async (t) => {
  const x = await mount(t, { failAnalyze: true });
  await x.start();
  assert.match(x.text(), /测试错误/);
  assert.equal(x.button("重新录制").props.disabled, false);
  await act(async () => x.button("分析此区间 CPU").props.onClick());
  assert.deepEqual(
    x.calls.map((c) => c.endpoint),
    ["processes", "record", "inspect", "frames", "analyze", "analyze"],
  );
});

test("shared profiler records without chat, restores inline AI, and keeps recordings when closed", async (t) => {
  const calls = [];
  const timers = new Map();
  const module = { exports: {} };
  vm.runInNewContext(bundle.outputFiles[0].text, {
    module,
    exports: module.exports,
    require: createRequire(import.meta.url),
    AbortController,
    setTimeout(fn) {
      const id = Symbol();
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });
  let counter = 1,
    pollCount = 0;
  let lateStart;
  const recordings = [
    { traceId: "saved", pid: proc.pid, kind: "capture", createdAt: 1000 },
  ];
  const jobs = new Map();
  const connection = {
    rpc: {
      async call(channel, endpoint, args) {
        assert.equal(channel, "/auto-debug-profile-profiler");
        calls.push({ endpoint, ...args });
        let value;
        switch (endpoint) {
          case "modelInfo":
            value = { provider: "test-provider", model: "test-model" };
            break;
          case "current":
            value = {};
            break;
          case "listRecordings":
            value = { recordings: [...recordings] };
            break;
          case "getDefaults":
            value = { processFilter: "", duration: 7, pdb: "" };
            break;
          case "processes":
            value = { processes: [soul] };
            break;
          case "record":
          case "import":
          case "importLegacy":
            value = {
              traceId: `new-${counter++}`,
              pid: proc.pid,
              kind: "capture",
              createdAt: 2000,
            };
            recordings.unshift(value);
            break;
          case "saveDefaults":
            value = args;
            break;
          case "inspect":
            value = { processes: [proc] };
            break;
          case "frames":
            value = { streams: [] };
            break;
          case "listAi":
            if (args.processIndex === undefined) {
              value = {
                jobs: [
                  {
                    id: "historic",
                    status: "completed",
                    result: [
                      "Earlier heap report",
                      "",
                      "完整已记录调用栈",
                      "",
                      "事件 12 · ETL 15 ms · 线程 3 · 叶帧 → 调用者",
                      "engine+0x5",
                      "ntdll+0x1",
                      "",
                      "事件 13 · ETL 16 ms · 线程 3 · 叶帧 → 调用者 · 缺栈",
                    ].join("\n"),
                    selection: {
                      provider: "old",
                      model: "old-model",
                      focus: "heap",
                      processIndex: 99,
                      startMs: 12,
                      endMs: 25,
                    },
                  },
                ],
              };
              break;
            }
            value = {
              jobs: jobs.has(args.startMs) ? [jobs.get(args.startMs)] : [],
            };
            break;
          case "startAi":
            if (args.startMs === 30) throw new Error("response lost");
            value = await new Promise((resolve) => {
              lateStart = resolve;
            });
            jobs.set(args.startMs, value);
            break;
          case "getAi":
            assert.equal(args.id, "job-1");
            ++pollCount;
            value =
              pollCount === 1
                ? { id: "job-1", status: "generating" }
                : {
                    id: "job-1",
                    status: "completed",
                    result: "<script>literal result</script>",
                  };
            jobs.set(0, value);
            break;
          default:
            assert.fail(`Unexpected ${endpoint}`);
        }
        return { ok: true, value };
      },
    },
  };
  let tree;
  const view = (workspaceSessionId) =>
    React.createElement(module.exports.ProfilerPanel, {
      connection,
      shared: true,
      workspaceSessionId,
    });
  await act(async () => {
    tree = create(view());
  });
  t.after(async () => act(async () => tree.unmount()));
  const button = (label) =>
    tree.root.findAllByType("button").find((n) => body(n) === label);
  const field = (label, kind) =>
    tree.root
      .findAllByType("label")
      .find((n) => body(n).startsWith(label))
      .findByType(kind);
  const change = (field, value) =>
    act(async () => field.props.onChange({ target: { value } }));
  const text = () =>
    body(tree.root.findByProps({ className: "ad-root ad-profiler-page" }));
  assert.doesNotMatch(text(), /请先打开一个 DSH 会话/);
  await change(field("工作区内 ETL", "input"), "captures/a.etl");
  assert.equal(button("导入").props.disabled, true);
  assert.match(text(), /需要先打开对应工作区/);
  await change(field("目标进程", "select"), `${soul.pid}:${soul.startTicks}`);
  await act(async () => button("录制").props.onClick());
  assert(text().includes("test-provider / test-model"));
  assert.equal(button("让 AI 分析").props.disabled, false);
  const record = calls.find((c) => c.endpoint === "record");
  assert.equal(record.includeHeap, true);
  assert.equal(record.includeNetwork, true);
  assert.equal("sessionId" in record, false);
  assert.equal("replaceTraceId" in record, false);
  await act(async () => {
    button("让 AI 分析").props.onClick();
    button("让 AI 分析").props.onClick();
    tree.update(view("workspace-b"));
  });
  assert.equal(calls.filter((c) => c.endpoint === "startAi").length, 1);
  assert.deepEqual(
    calls.find((c) => c.endpoint === "startAi"),
    {
      endpoint: "startAi",
      traceId: "new-1",
      processIndex: proc.index,
      startMs: 0,
      endMs: 400,
      focus: "cpu",
      pdbDir: "",
      provider: "test-provider",
      model: "test-model",
    },
  );
  await change(field("开始 ms", "input"), "20");
  await act(async () => lateStart({ id: "job-1", status: "collecting" }));
  assert.doesNotMatch(text(), /正在读取所选区间的性能证据/);
  await change(field("开始 ms", "input"), "0");
  assert.match(text(), /正在读取所选区间的性能证据/);
  await act(async () => button("录制设置").props.onClick());
  assert.equal(
    tree.root.findByProps({ "aria-label": "分析结果" }).props.hidden,
    true,
  );
  assert.equal(
    tree.root.findByProps({ "aria-label": "共享录制" }).props.hidden,
    true,
  );
  await act(async () => button("返回性能分析").props.onClick());
  assert.equal(field("开始 ms", "input").props.value, "0");
  assert.match(text(), /正在读取所选区间的性能证据/);
  await act(async () => tree.update(view("workspace-c")));
  const tick = () =>
    act(async () => {
      assert.equal(timers.size, 1);
      const [[id, cb]] = timers;
      timers.delete(id);
      await cb();
    });
  await tick();
  assert.match(text(), /模型正在分析/);
  await tick();
  assert.match(text(), /分析已完成/);
  assert(text().includes("<script>literal result</script>"));
  assert.equal(tree.root.findAllByType("script").length, 0);
  assert.equal(timers.size, 0, "terminal jobs do not poll");
  const historyDetails = tree.root
    .findAllByType("details")
    .find((node) =>
      node
        .findAllByType("summary")
        .some((summary) => body(summary) === "这份录制的历史 AI 分析"),
    );
  await act(async () =>
    historyDetails.props.onToggle({ currentTarget: { open: true } }),
  );
  assert.deepEqual(
    calls.find((c) => c.endpoint === "listAi" && !c.processIndex),
    { endpoint: "listAi", traceId: "new-1" },
  );
  const entry = historyDetails.findByProps({
    className: "ad-profiler-history-entry",
  });
  assert.match(body(entry), /堆分配.*12.*25.*查看报告/);
  await act(async () => entry.props.onClick());
  assert.equal(entry.props["aria-pressed"], true);
  assert.match(text(), /Earlier heap report/);
  const report = historyDetails.findByProps({
    "aria-label": "历史 AI 分析结论",
  });
  const stacks = report.findByProps({
    className: "ad-profiler-report-evidence",
  });
  assert.equal(stacks.props.open, undefined);
  const events = stacks.findAllByProps({
    className: "ad-profiler-report-event",
  });
  assert.equal(events.length, 2);
  assert.match(body(events[1].findByType("summary")), /缺栈/);
  assert.equal(body(events[0].findByType("pre")), "engine+0x5\nntdll+0x1");
  assert.match(text(), /old-model/);
  assert.equal(field("开始 ms", "input").props.value, "0");
  await change(field("开始 ms", "input"), "30");
  await act(async () => button("让 AI 分析").props.onClick());
  assert.match(text(), /未确认分析是否受理/);
  assert.equal(button("让 AI 分析").props.disabled, true);
  await act(async () => button("查询已有分析").props.onClick());
  assert.match(text(), /未找到可恢复的分析/);
  await act(async () => button("解除重试限制").props.onClick());
  assert.equal(button("让 AI 分析").props.disabled, false);
  assert.equal(
    calls.filter((c) => c.endpoint === "startAi").length,
    2,
    "readback never replays a mutation",
  );
  await act(async () => button("新录制").props.onClick());
  await act(async () => button("重新录制").props.onClick());
  assert.equal(calls.filter((c) => c.endpoint === "record").length, 2);
  assert.equal(
    calls.some((c) => "replaceTraceId" in c),
    false,
  );
  await act(async () => button("关闭当前视图").props.onClick());
  assert.equal(
    calls.some((c) => c.endpoint === "close"),
    false,
  );
  await change(field("选择记录", "select"), "new-1");
  assert.match(text(), /literal result/);
  await act(async () => button("导入").props.onClick());
  assert.deepEqual(
    calls.find((c) => c.endpoint === "import"),
    { endpoint: "import", etlPath: "captures/a.etl", sessionId: "workspace-c" },
  );
  await act(async () => button("复制旧会话记录").props.onClick());
  assert.deepEqual(
    calls.find((c) => c.endpoint === "importLegacy"),
    { endpoint: "importLegacy", sessionId: "workspace-c" },
  );
  assert.equal(
    calls.some((c) => c.endpoint === "prepareEvidence"),
    false,
  );
});
