import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/core/profiler-service.ts"],
  platform: "node",
  format: "cjs",
  bundle: true,
  write: false,
  define: { "import.meta.url": JSON.stringify(import.meta.url) },
});
const require = createRequire(import.meta.url);
const pid = 1234;
const startTicks = "639307493692579749";
const processRow = { index: 7, pid, name: "fixture", startMs: 0, endMs: 5000 };
const memory = {
  durationMs: 5000,
  missedSamples: 18,
  samples: [
    { elapsedMs: 0, workingSetBytes: 4_100_000_000, privateBytes: 1 },
    {
      elapsedMs: 251,
      workingSetBytes: 5_000_000_000,
      privateBytes: 6_000_000_000,
    },
  ],
};

async function setup(t) {
  const cwd = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "dsh-memory-service-"),
  );
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const owner = { sessionId: "fixture-owner", cwd };
  const defaultsFile = path.join(cwd, "defaults.json");
  const store = path.join(cwd, "profiler-recordings");
  const key = createHash("sha256")
    .update(JSON.stringify([owner.sessionId, cwd]))
    .digest("hex");
  const manifest = path.join(store, `${key}.json`);
  const state = {
    capture: { pid, startTicks, memory },
    processes: [processRow],
    calls: [],
  };
  const outputs = {
    async record(args) {
      assert.deepEqual(Array.from(args), [
        "record",
        String(pid),
        "5",
        args[3],
        startTicks,
        ...(state.expectedMode ? [state.expectedMode] : []),
      ]);
      await writeFile(args[3], "fake ETL");
      return state.capture;
    },
    inspect() {
      return {
        durationMs: 4900,
        processes: state.processes,
        memory: { unexpected: true },
      };
    },
    analyze() {
      return { report: "CPU" };
    },
    "stack-events"(args) {
      assert.deepEqual(Array.from(args).slice(2), [
        "7",
        "",
        "0",
        "10",
        "heap",
        "4",
        "2",
      ]);
      return {
        events: [
          {
            frames: Array.from({ length: 40 }, (_, i) => `frame${i}`),
            stackTruncated: false,
          },
        ],
        nextOffset: 5,
        eventsLost: 0,
      };
    },
    heap(args) {
      assert.deepEqual(Array.from(args).slice(2), ["7", "", "0", "10"]);
      return { available: false, warnings: [] };
    },
    network(args) {
      assert.deepEqual(Array.from(args).slice(2), ["7", "0", "10"]);
      return { available: false, warnings: [] };
    },
  };
  const fakeChildProcess = {
    execFile(exe, args, _options, callback) {
      assert.equal(exe, "fake-profiler.exe");
      state.calls.push(args[0]);
      Promise.resolve()
        .then(() => outputs[args[0]](args))
        .then(
          (value) => callback(null, JSON.stringify(value), ""),
          (error) => callback(error, "", error.message),
        );
    },
  };
  const module = { exports: {} };
  // The real service, real manifest I/O and a fake native boundary are usable
  // without a privileged ETW run, on Windows and on non-Windows build hosts.
  vm.runInNewContext(outputFiles[0].text, {
    module,
    exports: module.exports,
    require: (name) =>
      name === "node:child_process" ? fakeChildProcess : require(name),
    process: { platform: "win32" },
  });
  const { ProfilerService } = module.exports;
  let service = new ProfilerService("fake-profiler.exe", defaultsFile);
  t.after(() => service.dispose());
  const restart = async () => {
    await service.dispose();
    service = new ProfilerService("fake-profiler.exe", defaultsFile);
  };
  const invoke = async (method, args, caller = owner) =>
    JSON.parse(JSON.stringify(await service.invoke(method, args, caller)));
  const record = () =>
    invoke("record", { pid, startTicks, durationSeconds: 5 });
  async function seedCapture(fields = {}) {
    const id = randomUUID();
    const directory = path.join(store, id);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "recording.etl"), "fake ETL");
    await writeFile(
      manifest,
      JSON.stringify({
        version: 1,
        kind: "capture",
        owner,
        id,
        pid,
        ...fields,
      }),
    );
    return id;
  }
  return {
    cwd,
    owner,
    state,
    store,
    manifest,
    record,
    invoke,
    readEvidence: async (args, caller = owner) =>
      JSON.parse(JSON.stringify(await service.readEvidence(args, caller))),
    restart,
    seedCapture,
  };
}

test("AI evidence is prepared by the user and bound to the owner, selection and file", async (t) => {
  const x = await setup(t);
  const { traceId } = await x.record();
  await x.invoke("inspect", { traceId });
  const selection = {
    traceId,
    processIndex: 7,
    startMs: 0,
    endMs: 10,
    pdbDir: "",
  };
  await assert.rejects(
    x.invoke("prepareEvidence", { ...selection, endMs: 6000 }),
    { code: "PROFILER_INPUT" },
  );
  const first = await x.invoke("prepareEvidence", selection);
  const second = await x.invoke("prepareEvidence", selection);
  assert.equal(
    (await x.readEvidence({ evidenceId: first.evidenceId, kind: "memory" }))
      .scope,
    "whole_memory_recording",
  );
  await assert.rejects(
    x.readEvidence(
      { evidenceId: second.evidenceId, kind: "memory" },
      { ...x.owner, sessionId: "foreign" },
    ),
    { code: "PROFILER_EVIDENCE" },
  );
  await assert.rejects(
    x.readEvidence({
      evidenceId: second.evidenceId,
      kind: "memory",
      startMs: 1,
    }),
    { code: "INVALID_INPUT" },
  );
  const result = await x.readEvidence({
    evidenceId: second.evidenceId,
    kind: "memory",
  });
  assert.equal(result.scope, "whole_memory_recording");
  assert.equal(result.processIndex, 7);
  assert(!JSON.stringify(result).includes("recording.etl"));
  const cpu = await x.readEvidence({
    evidenceId: second.evidenceId,
    kind: "cpu",
  });
  assert.equal(cpu.startMs, 0);
  assert.equal(cpu.endMs, 10);
  const page = await x.readEvidence({
    evidenceId: second.evidenceId,
    kind: "heap-events",
    offset: 4,
    limit: 2,
  });
  assert.equal(page.evidence.events[0].frames.length, 40);
  assert.equal(page.evidence.nextOffset, 5);
  await assert.rejects(
    x.readEvidence({
      evidenceId: second.evidenceId,
      kind: "heap-events",
      limit: 25,
    }),
    { code: "PROFILER_INPUT" },
  );
  await writeFile(
    path.join(x.store, traceId, "recording.etl"),
    "changed trace",
  );
  await assert.rejects(
    x.readEvidence({ evidenceId: second.evidenceId, kind: "cpu" }),
    { code: "PROFILER_EVIDENCE" },
  );
});

test("profile detail queries reuse owner, process authorization and validated ranges", async (t) => {
  const x = await setup(t);
  await assert.rejects(
    x.invoke("record", {
      pid,
      startTicks,
      durationSeconds: 5,
      includeNetwork: "yes",
    }),
    { code: "PROFILER_INPUT" },
  );
  x.state.expectedMode = "network";
  const { traceId } = await x.invoke("record", {
    pid,
    startTicks,
    durationSeconds: 5,
    includeNetwork: true,
  });
  const range = { traceId, processIndex: 7, startMs: 0, endMs: 10 };
  await assert.rejects(x.invoke("network", range), { code: "PROFILER_TRACE" });
  await x.invoke("inspect", { traceId });
  for (const kind of ["heap", "network"]) {
    const args = { ...range, ...(kind === "heap" ? { pdbDir: "" } : {}) };
    await assert.rejects(
      x.invoke(kind, args, { ...x.owner, sessionId: "foreign" }),
      { code: "PROFILER_TRACE" },
    );
    await assert.rejects(x.invoke(kind, { ...args, processIndex: 3 }), {
      code: "PROFILER_TRACE",
    });
    await assert.rejects(x.invoke(kind, { ...args, endMs: 0 }), {
      code: "PROFILER_INPUT",
    });
    assert.deepEqual(await x.invoke(kind, args), {
      available: false,
      warnings: [],
    });
  }
});

test("heap capture uses only the explicit native modes", async (t) => {
  const x = await setup(t);
  const params = { pid, startTicks, durationSeconds: 5 };
  await assert.rejects(x.invoke("record", { ...params, includeHeap: "true" }), {
    code: "PROFILER_INPUT",
  });
  x.state.expectedMode = "heap";
  const { traceId } = await x.invoke("record", {
    ...params,
    includeHeap: true,
  });
  x.state.expectedMode = "heap-network";
  await x.invoke("record", {
    ...params,
    includeHeap: true,
    includeNetwork: true,
    replaceTraceId: traceId,
  });
});

const analyze = (traceId) => ({
  traceId,
  processIndex: 7,
  pdbDir: "",
  startMs: 0,
  endMs: 10,
});

test("capture memory is persisted in the owner manifest and restored through inspect only", async (t) => {
  const x = await setup(t);
  const { traceId } = await x.record();
  assert.deepEqual(
    JSON.parse(await readFile(x.manifest, "utf8")).memory,
    memory,
  );
  assert.deepEqual(
    (await readdir(x.store)).sort(),
    [traceId, path.basename(x.manifest)].sort(),
  );
  assert.deepEqual(await x.invoke("inspect", { traceId }), {
    durationMs: 4900,
    processes: [processRow],
    memory,
  });
  assert.deepEqual(await x.invoke("analyze", analyze(traceId)), {
    report: "CPU",
  });
  await x.restart();
  assert.deepEqual(await x.invoke("current", {}), { traceId, pid });
  for (const caller of [
    { ...x.owner, sessionId: "other" },
    { ...x.owner, cwd: path.dirname(x.cwd) },
  ]) {
    await assert.rejects(x.invoke("inspect", { traceId }, caller), {
      code: "PROFILER_TRACE",
    });
  }
  assert.deepEqual((await x.invoke("inspect", { traceId })).memory, memory);
  assert.deepEqual(x.state.calls, ["record", "inspect", "analyze", "inspect"]);
});

test("capture memory requires inspect to identify one valid process instance", async (t) => {
  const x = await setup(t);
  const { traceId } = await x.record();
  assert.deepEqual((await x.invoke("inspect", { traceId })).memory, memory);
  for (const rows of [
    [{ ...processRow, pid: 9 }],
    [processRow, { ...processRow, index: 9 }],
    [{ ...processRow, index: "7" }],
  ]) {
    x.state.processes = rows;
    await assert.rejects(x.invoke("inspect", { traceId }), {
      code: "PROFILER_TRACE",
    });
    await assert.rejects(x.invoke("analyze", analyze(traceId)), {
      code: "PROFILER_TRACE",
    });
  }
});

test("old or malformed optional manifest data leaves CPU analysis usable", async (t) => {
  const x = await setup(t);
  const malformed = [
    undefined,
    null,
    { ...memory, durationMs: 15001 },
    { ...memory, durationMs: 5001 },
    { ...memory, missedSamples: -1 },
    { ...memory, missedSamples: 17 },
    { ...memory, missedSamples: 19 },
    { ...memory, samples: Array(61).fill(memory.samples[0]) },
    {
      ...memory,
      samples: [memory.samples[0], { ...memory.samples[1], elapsedMs: 5000 }],
    },
    {
      ...memory,
      samples: [memory.samples[0], { ...memory.samples[1], elapsedMs: 249 }],
    },
    { ...memory, samples: [...memory.samples].reverse() },
    { ...memory, samples: [memory.samples[0], memory.samples[0]] },
    {
      ...memory,
      samples: [
        { ...memory.samples[0], privateBytes: Number.MAX_SAFE_INTEGER + 1 },
        memory.samples[1],
      ],
    },
    {
      ...memory,
      samples: [
        { ...memory.samples[0], workingSetBytes: 0.5 },
        memory.samples[1],
      ],
    },
  ];
  for (const badMemory of malformed) {
    const traceId = await x.seedCapture({ memory: badMemory });
    await x.restart();
    assert.equal(
      Object.hasOwn(await x.invoke("inspect", { traceId }), "memory"),
      false,
    );
    assert.deepEqual(await x.invoke("analyze", analyze(traceId)), {
      report: "CPU",
    });
    await x.invoke("close", { traceId });
  }
  const emptyMemory = { durationMs: 5000, missedSamples: 20, samples: [] };
  const traceId = await x.seedCapture({ memory: emptyMemory });
  await x.restart();
  assert.deepEqual(
    (await x.invoke("inspect", { traceId })).memory,
    emptyMemory,
  );
});

test("helper memory must match the captured PID, start ticks and duration", async (t) => {
  const x = await setup(t);
  for (const capture of [
    { pid: pid + 1, startTicks, memory },
    { pid, startTicks: "1", memory },
    {
      pid,
      startTicks,
      memory: { ...memory, durationMs: 6000, missedSamples: 22 },
    },
    { pid, memory },
    { pid, startTicks },
  ]) {
    x.state.capture = capture;
    const { traceId } = await x.record();
    assert.equal(
      Object.hasOwn(JSON.parse(await readFile(x.manifest, "utf8")), "memory"),
      false,
    );
    assert.equal(
      Object.hasOwn(await x.invoke("inspect", { traceId }), "memory"),
      false,
    );
    await x.invoke("close", { traceId });
  }
});

test("imported traces never expose optional memory, including legacy injected data", async (t) => {
  const x = await setup(t);
  await writeFile(path.join(x.cwd, "other.etl"), "imported trace");
  const { traceId } = await x.invoke("import", { etlPath: "other.etl" });
  assert.equal(
    Object.hasOwn(await x.invoke("inspect", { traceId }), "memory"),
    false,
  );
  const record = JSON.parse(await readFile(x.manifest, "utf8"));
  assert.equal(Object.hasOwn(record, "memory"), false);
  await writeFile(x.manifest, JSON.stringify({ ...record, pid, memory }));
  await x.restart();
  assert.equal(
    Object.hasOwn(await x.invoke("inspect", { traceId }), "memory"),
    false,
  );
  assert.deepEqual(x.state.calls, ["inspect", "inspect"]);
});
