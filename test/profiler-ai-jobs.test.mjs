import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/core/profiler-ai-jobs.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  write: false,
});
const { ProfilerAiJobs } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);

const scope = Object.freeze({
  traceId: randomUUID(),
  processIndex: 3,
  startMs: 1.5,
  endMs: 20,
  focus: "cpu",
  pdbDir: "symbols",
});
const selection = Object.freeze({ ...scope, provider: "fake", model: "test" });

async function profile(t) {
  const root = await mkdtemp(
    path.join(await realpath(tmpdir()), "profiler-ai-profile-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return path.join(root, "profiler-ai-jobs");
}

async function until(read, predicate) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(10);
  }
  assert.fail("expected state was not reached");
}

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const terminal = (job) =>
  job && ["completed", "failed", "interrupted"].includes(job.status);

function gate() {
  let resolve;
  const promise = new Promise((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test("model sees the atomically saved snapshot; result restores independently of model", async (t) => {
  const directory = await profile(t);
  const startCollection = gate();
  const evidence = { window: [1.5, 20], entries: ["engine::run"] };
  let calls = 0;
  let jobId;
  let observed;
  const jobs = new ProfilerAiJobs(
    directory,
    async () => {
      await startCollection.promise;
      return evidence;
    },
    async (picked, input, signal) => {
      calls++;
      const staged = await readJson(
        path.join(directory, `${jobId}.input.json`),
      );
      const job = await readJson(path.join(directory, `${jobId}.job.json`));
      observed = {
        picked,
        staged,
        input,
        status: job.status,
        aborted: signal.aborted,
      };
      input.entries.push("mutated by model");
      return "CPU 报告";
    },
  );
  t.after(() => jobs.dispose());
  const callerSelection = { ...selection };
  const started = await jobs.start(callerSelection);
  jobId = started.id;
  callerSelection.provider = "different";
  assert.equal(started.status, "queued");
  assert.notEqual(jobId, scope.traceId);
  assert.match(jobId, /^[0-9a-f-]{36}$/);
  assert.equal(await jobs.get("../outside"), undefined);
  assert.equal(
    (
      await until(
        () => jobs.get(jobId),
        (job) => job?.status === "collecting",
      )
    ).id,
    jobId,
  );
  await assert.rejects(jobs.start(selection), /正在处理/);
  startCollection.resolve();
  const saved = await until(() => jobs.get(jobId), terminal);
  assert.equal(saved.status, "completed");
  assert.equal(saved.result, "CPU 报告");
  assert.equal(calls, 1);
  assert.deepEqual(observed.picked, selection);
  assert.deepEqual(observed.staged, { version: 1, selection, evidence });
  assert.deepEqual(observed.input.entries, ["engine::run", "mutated by model"]);
  assert.equal(observed.status, "generating");
  assert.equal(observed.aborted, false);
  assert.deepEqual(await readdir(directory), [
    `${jobId}.input.json`,
    `${jobId}.job.json`,
  ]);
  assert.equal("evidence" in saved, false);

  await jobs.dispose();
  const reopened = new ProfilerAiJobs(
    directory,
    async () => {
      calls++;
    },
    async () => {
      calls++;
    },
  );
  assert.deepEqual(await reopened.get(jobId), saved);
  assert.deepEqual(await reopened.list(scope), [saved]);
  assert.deepEqual(await reopened.list({ ...scope, focus: "memory" }), []);
  assert.deepEqual(
    await reopened.list({ ...scope, traceId: randomUUID() }),
    [],
  );
  assert.deepEqual(await reopened.list({ ...scope, startMs: 2 }), []);
  assert.deepEqual(await reopened.list({ ...scope, processIndex: 4 }), []);
  assert.deepEqual(await reopened.list({ ...scope, pdbDir: "other" }), []);
  assert.equal(calls, 1);
});

test("known model failures show safe guidance without persisting provider text", async (t) => {
  const directory = await profile(t);
  let attempts = 0;
  const jobs = new ProfilerAiJobs(
    directory,
    async () => ({}),
    async () => {
      attempts++;
      throw Object.assign(new Error("private provider detail"), {
        code: "PROFILER_MODEL_RATE_LIMIT",
      });
    },
  );
  t.after(() => jobs.dispose());
  const { id } = await jobs.start(selection);
  const job = await until(
    () => jobs.get(id),
    (j) => j?.status === "failed",
  );
  assert.match(job.error, /请求过于频繁/);
  assert.doesNotMatch(job.error, /private/);
  assert.equal(attempts, 1);
});

test("persisted unfinished jobs are recoverable as interrupted without replay", async (t) => {
  const directory = await profile(t);
  await mkdir(directory);
  const id = randomUUID();
  await writeFile(
    path.join(directory, `${id}.job.json`),
    JSON.stringify({
      version: 1,
      id,
      selection,
      status: "generating",
      createdAt: 1,
      updatedAt: 2,
    }),
  );
  await writeFile(
    path.join(directory, `${id}.input.json`),
    JSON.stringify({ selection, evidence: 42 }),
  );
  await writeFile(path.join(directory, `${randomUUID()}.job.json`), "corrupt");
  let calls = 0;
  const reopened = new ProfilerAiJobs(
    directory,
    async () => {
      calls++;
    },
    async () => {
      calls++;
    },
  );
  const job = await reopened.get(id);
  assert.equal(job.status, "interrupted");
  assert.match(job.error, /不会自动重新发送/);
  assert.deepEqual(await reopened.list(scope), [job]);
  assert.equal(
    (await readJson(path.join(directory, `${id}.job.json`))).status,
    "generating",
  );
  assert.equal(calls, 0);
});

test("restored recording history includes custom scopes, newest first", async (t) => {
  const directory = await profile(t);
  await mkdir(directory);
  const existing = [
    { picked: selection, createdAt: 1 },
    {
      picked: {
        ...selection,
        processIndex: 4,
        startMs: 10,
        endMs: 11,
        focus: "heap",
        model: "other",
      },
      createdAt: 3,
    },
    { picked: { ...selection, traceId: randomUUID() }, createdAt: 2 },
  ];
  const ids = [];
  for (const { picked, createdAt } of existing) {
    const id = randomUUID();
    ids.push(id);
    await writeFile(
      path.join(directory, `${id}.job.json`),
      JSON.stringify({
        version: 1,
        id,
        selection: picked,
        status: "completed",
        result: "saved",
        createdAt,
        updatedAt: createdAt,
      }),
    );
  }
  const jobs = new ProfilerAiJobs(
    directory,
    async () => assert.fail("must not collect"),
    async () => assert.fail("must not generate"),
  );
  assert.deepEqual(
    (await jobs.listRecording(scope.traceId)).map((job) => job.id),
    [ids[1], ids[0]],
  );
  assert.deepEqual(
    (await jobs.list(scope)).map((job) => job.id),
    [ids[0]],
  );
  await assert.rejects(jobs.listRecording("../outside"), /录制标识无效/);
});

test("invalid and oversized inputs and model errors are bounded and do not leak callback errors", async (t) => {
  const directory = await profile(t);
  let collected = 0;
  let generated = 0;
  const jobs = new ProfilerAiJobs(
    directory,
    async () => {
      collected++;
      if (collected === 1) throw Error("private-file-or-token");
      if (collected === 2) return { data: "测".repeat(200_000) };
      return { data: 123 };
    },
    async () => {
      generated++;
      if (generated === 1) throw Error("private-file-or-token");
      return "测".repeat(30_000);
    },
  );
  t.after(() => jobs.dispose());
  for (const bad of [
    { startMs: 10, endMs: 10 },
    { startMs: -1 },
    { endMs: Infinity },
    { processIndex: 1.5 },
    { traceId: "../outside" },
    { focus: "gpu" },
    { provider: "" },
  ])
    await assert.rejects(jobs.start({ ...selection, ...bad }), /无效/);
  assert.equal(collected, 0);
  const failures = [];
  for (let i = 0; i < 4; i++) {
    const { id } = await jobs.start(selection);
    const failed = await until(() => jobs.get(id), terminal);
    assert.equal(failed.status, "failed");
    assert.doesNotMatch(failed.error, /private-file-or-token/);
    failures.push(failed);
  }
  assert.match(failures[0].error, /采集/);
  assert.match(failures[1].error, /数据.*大小/);
  assert.match(failures[2].error, /模型/);
  assert.match(failures[3].error, /结果.*大小/);
  assert.equal(generated, 2);
  assert.equal(
    (await readdir(directory)).filter((name) => name.endsWith(".input.json"))
      .length,
    2,
  );
  assert.equal((await jobs.list(scope)).length, 4);
});

test(
  "dispose interrupts an in-flight model even if the fake ignores cancellation",
  { timeout: 5_000 },
  async (t) => {
    const directory = await profile(t);
    const entered = gate();
    const release = gate();
    const jobs = new ProfilerAiJobs(
      directory,
      async () => ({}),
      async (_picked, _evidence, signal) => {
        entered.resolve(signal);
        await release.promise;
        return "must not overwrite interruption";
      },
    );
    t.after(() => jobs.dispose());
    const { id } = await jobs.start(selection);
    const signal = await entered.promise;
    await jobs.dispose();
    assert.equal(signal.aborted, true);
    release.resolve();
    assert.equal((await jobs.get(id)).status, "interrupted");
    await assert.rejects(jobs.start(selection), /已关闭/);
  },
);

test("rejects a linked profile parent before creating analysis files", async (t) => {
  const directory = await profile(t);
  const target = path.join(path.dirname(directory), "redirected");
  const alias = path.join(path.dirname(directory), "linked");
  await mkdir(target);
  await symlink(
    target,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  let calls = 0;
  const jobs = new ProfilerAiJobs(
    path.join(alias, "analysis"),
    async () => {
      calls++;
    },
    async () => {
      calls++;
    },
  );
  await assert.rejects(jobs.start(selection), /目录链接/);
  assert.deepEqual(await readdir(target), []);
  assert.equal(calls, 0);
});

test("bounded history refuses more jobs without removing existing records", async (t) => {
  const directory = await profile(t);
  await mkdir(directory);
  const ids = Array.from({ length: 256 }, () => randomUUID());
  for (const id of ids) {
    await writeFile(
      path.join(directory, `${id}.job.json`),
      JSON.stringify({
        version: 1,
        id,
        selection,
        status: "failed",
        error: "fake",
        createdAt: 1,
        updatedAt: 2,
      }),
    );
  }
  let calls = 0;
  const jobs = new ProfilerAiJobs(
    directory,
    async () => {
      calls++;
    },
    async () => {
      calls++;
    },
  );
  await assert.rejects(jobs.start(selection), /容量上限/);
  assert.equal((await jobs.list(scope)).length, ids.length);
  assert.equal((await jobs.get(ids[0])).error, "fake");
  assert.equal(calls, 0);
});
