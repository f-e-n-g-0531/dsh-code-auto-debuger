import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
const { outputFiles } = await build({
  stdin: {
    contents:
      "export * from './src/core/profiler-profile.ts'; export * from './src/core/profiler-service.ts';",
    resolveDir: process.cwd(),
  },
  platform: "node",
  format: "esm",
  bundle: true,
  write: false,
});
const { generateProfilerReport, installProfileProfiler, ProfilerService } =
  await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
  );

const route = { provider: "mock", model: "gpt-test", reasoningEffort: "high" };
const stop = { type: "finish", reason: { kind: "stop" } };
const textEnd = (index, text) => ({
  type: "block-end",
  index,
  block: { type: "text", text },
});
const textDelta = (index, text) => ({ type: "text-delta", index, text });
const requestSignal = new AbortController().signal;
const sample = {
  eventIndex: 123,
  timeMs: 11,
  threadId: 5,
  frames: Array.from({ length: 64 }, (_, i) => `synthetic frame ${i}`),
  stackMissing: false,
  stackTruncated: true,
};
const evidence = { complete: false, events: [sample] };
const wireReport = JSON.stringify({ report: "发现事件 #123", eventIds: [123] });
function modelStream(chunks, calls = [], defaultMaxTokens) {
  return {
    async prepareCall(config, signal) {
      assert.equal(signal, requestSignal);
      assert.deepEqual(config, route);
      const prepared = {
        ...config,
        ...(defaultMaxTokens === undefined
          ? {}
          : { maxTokens: defaultMaxTokens }),
      };
      return {
        config: prepared,
        async *stream(opts) {
          calls.push(opts);
          assert.equal(opts.maxTokens, prepared.maxTokens);
          for (const chunk of chunks) {
            if (chunk instanceof Error) throw chunk;
            yield chunk;
          }
        },
      };
    },
  };
}

function runModel(chunks, input = evidence, calls, maxTokens) {
  return generateProfilerReport(
    modelStream(chunks, calls, maxTokens),
    route,
    input,
    requestSignal,
  );
}

const rejectReason = async (promise, reason) =>
  assert.rejects(promise, (error) => {
    assert.equal(error.code, `PROFILER_MODEL_${reason}`);
    assert.match(error.message, /手动重试/);
    assert.doesNotMatch(error.message, /mock-secret/u);
    return true;
  });

test("assembles installed PiAi text-end and delta semantics with no retry", async () => {
  const calls = [];
  const begin = { type: "block-start", index: 1, blockType: "text" };
  const report = await runModel(
    [
      { type: "reasoning-delta", index: 0, text: "internal draft" },
      begin,
      textDelta(1, "old provisional text"),
      textEnd(2, wireReport.slice(16)),
      textEnd(1, wireReport.slice(0, 16)),
      textEnd(1, "stale duplicate"),
      textDelta(1, "stale trailing delta"),
      { type: "usage", usage: { outputTokens: 68 } },
      stop,
    ],
    evidence,
    calls,
    14_000,
  );
  assert.equal(calls.length, 1);
  assert.equal(Object.hasOwn(calls[0], "retryPolicy"), false);
  assert.equal(calls[0].maxTokens, 14_000);
  assert.equal(calls[0].tools, undefined);
  assert.equal(calls[0].sessionId, undefined);
  assert.match(report, /^发现事件 #123/);
  assert.match(report, /仅覆盖区间中的部分事件/);
  assert.ok(report.endsWith("原始栈截断\n" + sample.frames.join("\n")));
});

test("accepts authoritative block-only text and narrowly verifiable variants", async () => {
  const text =
    "以下是性能诊断报告：\n```JSON\n" +
    JSON.stringify({
      report: "引用事件 #123",
      eventIds: ["123", 123],
    }) +
    "\n```";
  const report = await runModel([textEnd(1, text), stop]);
  assert.equal(report.match(/事件 123 · ETL/g)?.length, 1);
  assert.ok(report.endsWith(sample.frames.join("\n")));
  const networkReport = JSON.stringify({
    report: "未检测到网络异常。",
    eventIds: [],
  });
  assert.equal(
    await runModel([textDelta(0, networkReport), stop], { network: [] }),
    "未检测到网络异常。",
  );
  assert.match(
    await runModel([textEnd(0, wireReport), stop], {
      complete: true,
      events: [
        { ...sample, frames: [], stackMissing: true, stackTruncated: false },
      ],
    }),
    /已到达区间末尾[\s\S]*缺栈/u,
  );
});

test("rejects unverifiable response text and references without fabricating stacks", async () => {
  for (const [text, error] of [
    ["", "EMPTY"],
    ["I speculate about this recording", "FORMAT"],
    ["prose " + wireReport, "FORMAT"],
    [wireReport + wireReport, "FORMAT"],
    ["```json\n" + wireReport, "FORMAT"],
    [JSON.stringify({ report: "invented", eventIds: [456] }), "REFERENCE"],
    [
      JSON.stringify({ report: "unlisted event#456", eventIds: [] }),
      "REFERENCE",
    ],
    [
      JSON.stringify({ report: "unlisted 事件 #123", eventIds: [] }),
      "REFERENCE",
    ],
    [JSON.stringify({ report: "ambiguous", eventIds: ["00123"] }), "REFERENCE"],
    [
      JSON.stringify({ report: "extra", eventIds: [], stack: ["fake"] }),
      "FORMAT",
    ],
  ])
    await rejectReason(runModel([textEnd(0, text), stop]), error);
  await rejectReason(runModel([textEnd(0, wireReport), stop], {}), "REFERENCE");
});

test("does not treat partial, non-stop, or tool-bearing streams as successful", async () => {
  const text = textEnd(0, wireReport);
  const terminal = (kind, code) => ({
    type: "finish",
    reason: { kind, failure: { code, message: "mock-secret" } },
  });
  for (const [chunks, reason] of [
    [[text], "INCOMPLETE"],
    [[text, stop, stop], "INCOMPLETE"],
    [[text, terminal("max-tokens")], "MAX_TOKENS"],
    [[text, terminal("tool-calls")], "TOOLS"],
    [
      [text, { type: "block-start", index: 1, blockType: "tool-call" }, stop],
      "TOOLS",
    ],
    [[text, terminal("aborted")], "ABORTED"],
    [[text, terminal("error", "EMPTY_RESPONSE")], "EMPTY"],
    [[text, terminal("error", "AUTH")], "AUTH"],
    [[text, terminal("error", "RATE_LIMIT")], "RATE_LIMIT"],
    [[text, terminal("error", "QUOTA")], "QUOTA"],
    [[text, terminal("error", "CONTEXT_WINDOW_EXCEEDED")], "CONTEXT"],
    [[text, terminal("error", "CONTENT_REFUSED")], "REFUSED"],
    [
      [text, Object.assign(Error("mock-secret"), { code: "STREAM_CLOSED" })],
      "INCOMPLETE",
    ],
    [[text, Error("mock-secret")], "PROVIDER"],
  ]) {
    const calls = [];
    await rejectReason(runModel(chunks, evidence, calls), reason);
    assert.equal(calls.length, 1);
  }
  await rejectReason(
    generateProfilerReport(
      {
        prepareCall() {
          throw Error("mock-secret");
        },
      },
      route,
      evidence,
      requestSignal,
    ),
    "ROUTE",
  );
});

test("rejects a byte-oversized stream or result rather than truncating referenced frames", async () => {
  await rejectReason(
    runModel([
      textEnd(0, JSON.stringify({ report: "长".repeat(25_000), eventIds: [] })),
      stop,
    ]),
    "RESULT_LIMIT",
  );
  const largeStack = {
    ...sample,
    frames: ["long synthetic frame ".repeat(3400)],
  };
  await rejectReason(
    runModel([textEnd(0, wireReport), stop], {
      complete: true,
      events: [largeStack],
    }),
    "RESULT_LIMIT",
  );
});

test(
  "profile owner can open a shared import and inspect a standalone model result without chat",
  { skip: process.platform !== "win32" },
  async (t) => {
    const tmp = await mkdtemp(
      path.join(await realpath(os.tmpdir()), "profile-profiler-"),
    );
    const profile = path.join(tmp, "profile");
    const a = path.join(tmp, "a"),
      b = path.join(tmp, "b");
    await Promise.all([profile, a, b].map((p) => mkdir(p)));
    await writeFile(path.join(a, "demo.etl"), "fixture bytes");
    const prev = process.env.DSH_PROFILE_DIR;
    process.env.DSH_PROFILE_DIR = profile;
    t.after(async () => {
      if (prev === undefined) delete process.env.DSH_PROFILE_DIR;
      else process.env.DSH_PROFILE_DIR = prev;
      await rm(tmp, { recursive: true, force: true });
    });
    const ev = {
      eventIndex: 123,
      timeMs: 11,
      threadId: 5,
      frames: ["leaf", "caller"],
      stackMissing: false,
    };
    const old = ProfilerService.prototype.collectDiagnostic;
    ProfilerService.prototype.collectDiagnostic = async function (sel, owner) {
      assert.equal(sel.focus, "cpu");
      assert.equal(owner.cwd, a);
      assert.equal(
        (await this.invoke("current", {}, owner)).traceId,
        sel.traceId,
      );
      return { complete: true, events: [ev] };
    };
    t.after(() => {
      ProfilerService.prototype.collectDiagnostic = old;
    });
    let handler;
    const requests = [];
    const ctx = {
      webServer: { host: "127.0.0.1" },
      connection: {
        allowsRemoteAuthorities: false,
        rpc: {
          handle(_route, fn) {
            handler = fn;
          },
        },
      },
      agents: {
        get: (id) =>
          id === "b"
            ? {
                model: {
                  current: () => ({
                    provider: "mock",
                    model: "session-model",
                    reasoningEffort: "high",
                  }),
                },
              }
            : undefined,
      },
      agentDefaultModel: {
        currentSelection: () => ({ provider: "mock", model: "m" }),
      },
      llm: {
        listProviders: () => [{ id: "mock" }],
        listModels: async () => [{ id: "m" }, { id: "session-model" }],
        async prepareCall(config) {
          return {
            config,
            async *stream(opts) {
              requests.push(opts);
              yield {
                type: "text-delta",
                text: JSON.stringify({
                  report: "发现样本 123",
                  eventIds: [123],
                }),
              };
              yield { type: "finish", reason: { kind: "stop" } };
            },
          };
        },
      },
    };
    const dispose = installProfileProfiler(
      ctx,
      new ProfilerService(),
      async (id) => {
        assert.equal(id, "a");
        return { sessionId: id, cwd: a };
      },
    );
    t.after(dispose);
    const signal = new AbortController().signal;
    const owner = { principal: { kind: "owner" }, signal };
    const call = (endpoint, args = {}, peer = owner) =>
      handler(endpoint, args, signal, peer);
    assert.equal(
      (
        await call(
          "listRecordings",
          {},
          { principal: { kind: "remote" }, signal },
        )
      ).error.code,
      "PROFILE_DENIED",
    );
    ctx.connection.allowsRemoteAuthorities = true;
    assert.equal((await call("listRecordings")).error.code, "PROFILE_DENIED");
    ctx.connection.allowsRemoteAuthorities = false;
    const imported = await call("import", {
      sessionId: "a",
      etlPath: "demo.etl",
    });
    assert.equal(imported.ok, true, JSON.stringify(imported));
    const { traceId } = imported.value;
    await rm(path.join(a, "demo.etl"));
    assert.equal(
      await readFile(
        path.join(
          profile,
          "auto-debug-profiler",
          "profiler-recordings",
          traceId,
          "recording.etl",
        ),
        "utf8",
      ),
      "fixture bytes",
    );
    const list = await call("listRecordings", { sessionId: "b" });
    assert.equal(list.value.recordings[0].traceId, traceId);
    assert.equal(Object.hasOwn(list.value.recordings[0], "owner"), false);
    assert.equal((await call("prepareEvidence", { traceId })).ok, false);
    const scope = {
      traceId,
      processIndex: 1,
      startMs: 10,
      endMs: 15,
      focus: "cpu",
      pdbDir: "",
    };
    assert.equal(
      (
        await call("startAi", {
          ...scope,
          pdbDir: "relative",
          provider: "mock",
          model: "m",
        })
      ).ok,
      false,
    );
    assert.equal(
      (await call("startAi", { ...scope, provider: "other", model: "m" })).ok,
      false,
    );
    assert.deepEqual((await call("modelInfo")).value, {
      provider: "mock",
      model: "m",
    });
    assert.deepEqual((await call("modelInfo", { sessionId: "b" })).value, {
      provider: "mock",
      model: "session-model",
      reasoningEffort: "high",
    });
    assert.equal(
      (
        await call("startAi", {
          ...scope,
          provider: "mock",
          model: "m",
          sessionId: "b",
        })
      ).ok,
      false,
    );
    const started = await call("startAi", {
      ...scope,
      provider: "mock",
      model: "session-model",
      reasoningEffort: "high",
      sessionId: "b",
    });
    assert.equal(started.ok, true, JSON.stringify(started));
    let result;
    for (let i = 0; i < 100; i++) {
      result = (await call("getAi", { id: started.value.id })).value;
      if (["completed", "failed"].includes(result?.status)) break;
      await delay(20);
    }
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.match(result.result, /事件 123.*线程 5/);
    assert(
      result.result.includes(["leaf", "caller"].join(String.fromCharCode(10))),
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].model, "session-model");
    assert.equal(requests[0].reasoningEffort, "high");
    assert.equal(Object.hasOwn(requests[0], "sessionId"), false);
    assert.equal(Object.hasOwn(requests[0], "tools"), false);
    assert.equal(requests[0].messages.length, 1);
    assert.deepEqual(
      JSON.parse(requests[0].messages[0].content[0].text).events,
      [ev],
    );
    const prior = (await call("listAi", { traceId })).value.jobs;
    assert.equal(prior[0].id, started.value.id);
  },
);
