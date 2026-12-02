import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { build } from "esbuild";
import React from "react";
import { act, create } from "react-test-renderer";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const bundle = await build({
  entryPoints: ["src/client/trace-details.tsx"],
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
});
const { HeapDetails, NetworkDetails } = module.exports;
const text = (node) =>
  node.children
    .map((child) => (typeof child === "string" ? child : text(child)))
    .join("");
async function mount(t, Component, result) {
  let view;
  await act(async () => {
    view = create(React.createElement(Component, { result }));
  });
  t.after(async () => {
    await act(async () => view.unmount());
  });
  return view.root;
}

test("heap distinguishes unavailable metrics from measured zero", async (t) => {
  const root = await mount(t, HeapDetails, {
    available: false,
    warnings: ["测试提示"],
    totals: {
      retainedBytes: 0,
      temporaryBytes: 0,
      removedBytes: 0,
      netBytes: 0,
    },
    rows: [],
  });
  assert.match(text(root), /不能据此判断堆分配为零/);
  assert.match(text(root), /测试提示/);
  assert.doesNotMatch(text(root), /0 B/);
  assert.equal(root.findAllByType("table").length, 0);
});

test("heap labels partial observations and preserves full allocation stacks", async (t) => {
  const totals = {
    retainedBytes: 0,
    temporaryBytes: 100,
    removedBytes: 2048,
    netBytes: -2048,
  };
  const root = await mount(t, HeapDetails, {
    available: true,
    warnings: [],
    totals,
    events: 8,
    eventsLost: 2,
    startMs: 10,
    endMs: 90,
    partial: true,
    rows: [
      { ...totals, stack: ["root", "module+0x123", "leaf"] },
      { ...totals, stack: [] },
    ],
  });
  assert.ok(text(root).includes("[10, 90) ms"));
  assert.match(text(root), /只反映已观测到的分配和释放/);
  assert.match(text(root), /ETW 事件/);
  assert.deepEqual(root.findAllByType("dd").map(text), [
    "0 B",
    "100 B",
    "2 KiB",
    "−2 KiB",
  ]);
  assert.deepEqual(root.findByType("ol").findAllByType("li").map(text), [
    "root",
    "module+0x123",
    "leaf",
  ]);
  assert.match(text(root), /未捕获分配调用栈/);
});

test("network computes per-width peaks, separates gaps and renders peers only as text", async (t) => {
  const root = await mount(t, NetworkDetails, {
    available: true,
    warnings: [],
    sentBytes: 1152,
    receivedBytes: 0,
    buckets: [
      { startMs: 1000, endMs: 2000, sentBytes: 1024, receivedBytes: 0 },
      { startMs: 2500, endMs: 2562.5, sentBytes: 128, receivedBytes: 0 },
    ],
    peers: [
      {
        protocol: "TCP",
        address: "::1",
        port: 0,
        sentBytes: 1152,
        receivedBytes: 0,
        payload: "must-not-render",
      },
    ],
  });
  assert.deepEqual(root.findAllByType("dd").map(text), [
    "1.125 KiB",
    "2 KiB/s",
    "0 B",
    "0 B/s",
  ]);
  const [, sent, received] = root.findByType("svg").findAllByType("path");
  assert.equal(
    [...sent.props.d.matchAll(/M /g)].length,
    2,
    "gap must remain blank",
  );
  assert.equal(received.props.strokeDasharray, "6 4");
  assert.deepEqual(root.findByType("tbody").findAllByType("td").map(text), [
    "0",
    "TCP",
    "1.125 KiB",
    "0 B",
  ]);
  assert.match(text(root), /::1/);
  assert.doesNotMatch(text(root), /must-not-render/);
  assert.equal(root.findAllByType("a").length, 0);
});

test("network reports unavailable bucket rates and ignores zero-duration buckets", async (t) => {
  const root = await mount(t, NetworkDetails, {
    available: true,
    warnings: [],
    sentBytes: 17,
    receivedBytes: 0,
    buckets: [{ startMs: 100, endMs: 100, sentBytes: 17, receivedBytes: 0 }],
    peers: [],
  });
  assert.deepEqual(root.findAllByType("dd").map(text), [
    "17 B",
    "不可用",
    "0 B",
    "不可用",
  ]);
  assert.match(text(root), /没有可绘制的速率数据/);
  assert.equal(root.findAllByType("svg").length, 0);
});

test("network does not represent unavailable capture as measured zero", async (t) => {
  const root = await mount(t, NetworkDetails, {
    available: false,
    warnings: ["未捕获事件"],
    sentBytes: 0,
    receivedBytes: 0,
    buckets: [],
    peers: [],
  });
  assert.match(text(root), /未捕获事件/);
  assert.match(text(root), /不能据此判断流量为零/);
  assert.doesNotMatch(text(root), /0 B/);
  assert.equal(root.findAllByType("svg").length, 0);
});
