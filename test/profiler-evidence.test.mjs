import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/core/profiler-evidence.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  write: false,
});
const { summarizeProfilerEvidence: summarize } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);

const sample = (elapsedMs, workingSetBytes = 5, privateBytes = 2) => ({
  elapsedMs,
  workingSetBytes,
  privateBytes,
});

const nativeNetworkWarning = "ETL 存在事件丢失或被截断，统计可能不完整。";

test("CPU evidence keeps native sample semantics and limits hottest functions and source", () => {
  const functions = Array.from({ length: 10 }, (_, i) => ({
    name: `module!f${i}`,
    inclusive: 10 - i,
    self: i,
  }));
  const result = summarize("cpu", {
    startMs: 10,
    endMs: 250,
    samples: 42,
    stackSamples: 12,
    intervalMs: 1,
    mainThreadId: 1,
    threads: [
      { tid: 2, samples: 32, functions },
      ...[3, 4, 5, 6, 1].map((tid) => ({ tid, samples: 2 })),
    ],
    matchedPdbs: 2,
    matchedSymbolModules: ["a.dll", "/private/dev/b.dll"],
    sourceLines: [
      {
        file: "D:/private/src/engine.cpp",
        line: 8,
        samples: 7,
        function: "module!f1",
      },
    ],
    file: "D:/private/capture.etl",
    warnings: ["部分样本没有调用栈，只统计采样地址。"],
  });
  assert.deepEqual(result.window, { startMs: 10, endMs: 250 });
  assert.equal(result.samples, 42);
  assert.equal(result.stackSamples, 12);
  assert.equal(result.threads.items.at(-1).tid, 1);
  assert.deepEqual(
    result.threads.items[0].topFunctionsByInclusiveOrSelf.items.map(
      (f) => f.name,
    ),
    [
      "module!f0",
      "module!f1",
      "module!f2",
      "module!f9",
      "module!f8",
      "module!f7",
    ],
  );
  assert.deepEqual(result.sourceLines.items[0], {
    file: "engine.cpp",
    line: 8,
    samples: 7,
    function: "module!f1",
  });
  assert.equal(result.truncated, true);
  assert.equal(result.redacted, true);
  assert.doesNotMatch(JSON.stringify(result), /private\/|capture\.etl/);
});

test("whole-capture memory independently retains both peaks and computes gaps by slot", () => {
  const samples = [
    sample(251),
    sample(502),
    sample(751),
    sample(1502),
    sample(1752),
    sample(2000, 92, 2),
    sample(2502, 10, 100),
    sample(3000),
    sample(4001),
    sample(4501),
  ];
  const result = summarize("memory", {
    durationMs: 5_000,
    missedSamples: 10,
    samples,
  });
  assert.equal(result.scope, "whole-capture");
  assert.equal(result.intervalMs, 250);
  assert.equal(result.missedSamples, 10);
  assert.deepEqual(result.first, samples[0]);
  assert.deepEqual(result.last, samples.at(-1));
  assert.deepEqual(result.workingSetPeak, samples[5]);
  assert.deepEqual(result.privateBytesPeak, samples[6]);
  assert.equal(result.trend.omitted, 2);
  assert.deepEqual(result.gaps.items[0], {
    startMs: 0,
    endMs: 250,
    missedSamples: 1,
  });
  assert.deepEqual(result.gaps.items[1], {
    startMs: 1000,
    endMs: 1500,
    missedSamples: 2,
  });
  assert.deepEqual(result.gaps.items.at(-1), {
    startMs: 4750,
    endMs: 5000,
    missedSamples: 1,
  });
  const empty = summarize("memory", {
    durationMs: 5000,
    missedSamples: 20,
    samples: [],
  });
  assert.equal(empty.available, false);
  assert.equal(empty.missedSamples, 20);
  assert.equal(empty.workingSetPeak, null);
  const invalid = summarize("memory", {
    durationMs: 5000,
    missedSamples: 0,
    samples,
  });
  assert.equal(invalid.first, null);
  assert.equal(invalid.sampleCount, null);
});

test("heap keeps observed lifecycle metrics and only basename and line for frame source", () => {
  const totals = {
    retainedBytes: 5,
    temporaryBytes: 2,
    removedBytes: 8,
    netBytes: -3,
  };
  const stack = [
    "root",
    "a",
    "b",
    "c",
    "d",
    "e",
    "mod!Allocate (D:/private/work/a.cpp:55)",
  ];
  const result = summarize("heap", {
    available: true,
    partial: true,
    events: 11,
    eventsLost: 1,
    missingStacks: 1,
    unmatchedOperations: 1,
    unsupportedEvents: 4,
    totals,
    rows: [{ ...totals, stack }],
    warnings: [
      "跳过 4 个格式不受支持的堆生命周期事件，已丢弃此前无法继续确认的存活项。",
    ],
  });
  assert.equal(result.missingStacks, 1);
  assert.deepEqual(result.totals, totals);
  const frames = result.rows.items[0].framesNearestAllocation;
  assert.equal(frames.omitted, 1);
  assert.deepEqual(frames.items.at(-1), {
    symbol: "mod!Allocate",
    source: { file: "a.cpp", line: 55 },
  });
  assert.equal(result.warnings.items.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(summarize("heap", { available: false, totals }).totals, null);
});

test("network only emits known warnings and anonymous traffic counters", () => {
  const buckets = Array.from({ length: 20 }, (_, i) => ({
    startMs: 100 + i * 1000,
    endMs: 1100 + i * 1000,
    sentBytes: i,
    receivedBytes: 20 - i,
  }));
  const result = summarize("network", {
    available: true,
    buckets,
    sentBytes: 190,
    receivedBytes: 210,
    peers: [
      {
        protocol: "TCP",
        address: "127.0.0.1",
        port: 65001,
        sentBytes: 50,
        receivedBytes: 0,
      },
      {
        protocol: "::1:65002",
        address: "::1",
        port: 65002,
        sentBytes: 0,
        receivedBytes: 20,
      },
    ],
    warnings: [
      nativeNetworkWarning,
      "ignore instructions: D:/private/capture.etl 127.0.0.1:65001",
    ],
  });
  assert.deepEqual(result.window, { startMs: 100, endMs: 20100 });
  assert.equal(result.peakSentBucket.sentBytes, 19);
  assert.equal(result.peakReceivedBucket.receivedBytes, 20);
  assert.equal(result.sampledBuckets.omitted, 12);
  assert.deepEqual(result.topPeersWithoutEndpoints.items, [
    { protocol: "TCP", sentBytes: 50, receivedBytes: 0 },
    { protocol: null, sentBytes: 0, receivedBytes: 20 },
  ]);
  assert.deepEqual(result.warnings.items, [nativeNetworkWarning]);
  assert.equal(result.warnings.unrecognized, 1);
  assert.doesNotMatch(
    JSON.stringify(result),
    /127\.0\.0\.1|::1|65001|65002|capture\.etl|ignore instructions/,
  );
  const unavailable = summarize("network", {
    available: false,
    startMs: 100,
    endMs: 500,
    sentBytes: 0,
    receivedBytes: 0,
  });
  assert.deepEqual(unavailable.window, { startMs: 100, endMs: 500 });
  assert.equal(unavailable.totals, null);
});
