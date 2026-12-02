import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["src/core/profiler-recording-library.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  write: false,
});
const { ProfilerRecordingLibrary } = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);

async function fixture(t) {
  const root = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "dsh-recording-library-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, "profile", "recording-library");
  const cwd = path.join(root, "work");
  const owner = { sessionId: "source-session", cwd };
  const file = path.join(directory, "recordings.json");
  const library = new ProfilerRecordingLibrary(directory);
  const entry = { traceId: randomUUID(), kind: "capture", pid: 123, owner };
  return { root, cwd, directory, file, owner, library, entry };
}

const badInput = { code: "PROFILER_LIBRARY_INPUT" };
const badIndex = { code: "PROFILER_LIBRARY_INDEX" };
const badStore = { code: "PROFILER_LIBRARY_STORE" };
const conflict = { code: "PROFILER_LIBRARY_CONFLICT" };

test("creates a separate profile index; reload and removal do not touch source ETL", async (t) => {
  const { directory, file, cwd, library, entry } = await fixture(t);
  const etl = path.join(cwd, "source.etl");
  await mkdir(cwd);
  await writeFile(etl, "original ETL bytes");
  assert.deepEqual(await library.list(), []);
  assert.equal(await library.get(entry.traceId), undefined);
  assert.equal(await library.remove(entry.traceId), false);
  await assert.rejects(stat(directory), { code: "ENOENT" });
  const cutoff = Date.now();
  const registered = await library.put(entry);
  assert.ok(
    Number.isSafeInteger(registered.createdAt) &&
      registered.createdAt >= cutoff,
  );
  const imported = await library.put({
    traceId: randomUUID(),
    owner: entry.owner,
    kind: "import",
  });
  assert.equal(Object.hasOwn(imported, "pid"), false);
  const reloaded = new ProfilerRecordingLibrary(directory);
  assert.deepEqual(await reloaded.list(), [imported, registered]);
  assert.deepEqual(await reloaded.get(entry.traceId), registered);
  const raw = await readFile(file, "utf8");
  assert.equal(raw.includes("source.etl"), false);
  assert.deepEqual(JSON.parse(raw), {
    version: 1,
    entries: [imported, registered],
  });
  assert.deepEqual(await readdir(directory), ["recordings.json"]);
  assert.equal(await reloaded.remove(entry.traceId), true);
  assert.equal(await reloaded.remove(entry.traceId), false);
  assert.deepEqual(await library.list(), [imported]);
  assert.equal(await readFile(etl, "utf8"), "original ETL bytes");
});

test("rejects invalid API fields or UUIDs before creating the index", async (t) => {
  const { library, directory, entry, owner } = await fixture(t);
  for (const invalid of [
    null,
    {},
    { ...entry, owner: { ...owner, sessionId: "../session" } },
    {
      ...entry,
      owner: {
        ...owner,
        sessionId: "folder" + String.fromCharCode(92) + "session",
      },
    },
    { ...entry, owner: { ...owner, cwd: "relative/path" } },
    { ...entry, owner: { ...owner, relative: "source.etl" } },
    { ...entry, etlPath: "source.etl" },
    { ...entry, kind: "unknown" },
    ...[0, 1.5, 0x80000000, null, NaN, "123"].map((pid) => ({ ...entry, pid })),
  ])
    await assert.rejects(library.put(invalid), badInput);
  for (const traceId of [
    "../recordings.json",
    entry.traceId + String.fromCharCode(10),
    "00000000-0000-0000-0000-000000000000",
  ]) {
    await assert.rejects(library.put({ ...entry, traceId }), badInput);
    await assert.rejects(library.get(traceId), badInput);
    await assert.rejects(library.remove(traceId), badInput);
  }
  await assert.rejects(stat(directory), { code: "ENOENT" });
});

test("rejects invalid persisted semantics without overwriting the index", async (t) => {
  const { library, file, entry } = await fixture(t);
  const record = await library.put(entry);
  for (const bad of [
    { version: 2, entries: [] },
    { version: 1, entries: [record, record] },
    { version: 1, entries: [{ ...record, createdAt: -1 }] },
    {
      version: 1,
      entries: [{ ...record, owner: { ...record.owner, cwd: "." } }],
    },
    { version: 1, entries: [{ ...record, etlPath: "source.etl" }] },
    {
      version: 1,
      entries: Array.from({ length: 65 }, () => ({
        ...record,
        traceId: randomUUID(),
      })),
    },
  ]) {
    const raw = JSON.stringify(bad);
    await writeFile(file, raw);
    await assert.rejects(library.list(), badIndex);
    await assert.rejects(
      library.put({ ...entry, traceId: randomUUID() }),
      badIndex,
    );
    await assert.rejects(library.remove(entry.traceId), badIndex);
    assert.equal(await readFile(file, "utf8"), raw);
  }
  await writeFile(file, Buffer.alloc(2 * 1024 * 1024 + 1, 0x20));
  await assert.rejects(library.list(), badIndex);
  await writeFile(file, Buffer.from([0xff, 0xfe]));
  await assert.rejects(library.list(), badIndex);
});

test("source tuple cannot be reassigned, and profiles remain isolated", async (t) => {
  const { root, library, entry, owner } = await fixture(t);
  const registered = await library.put(entry);
  await assert.rejects(
    library.put({ ...entry, owner: { ...owner, sessionId: "another" } }),
    conflict,
  );
  await assert.rejects(
    library.put({ ...entry, owner: { ...owner, cwd: root } }),
    conflict,
  );
  await assert.rejects(library.put({ ...entry, kind: "import" }), conflict);
  await assert.rejects(library.put({ ...entry, pid: 456 }), conflict);
  registered.owner.cwd = root;
  assert.deepEqual((await library.get(entry.traceId)).owner, owner);
  const other = new ProfilerRecordingLibrary(path.join(root, "profile-2"));
  assert.equal(await other.get(entry.traceId), undefined);
  const different = await other.put({
    ...entry,
    owner: { ...owner, cwd: root },
  });
  assert.deepEqual(await other.get(entry.traceId), different);
  assert.equal(await library.remove(entry.traceId), true);
  assert.deepEqual(await other.get(entry.traceId), different);
});

test("serializes concurrent writes per profile, preserving 64 entries without eviction", async (t) => {
  const { library, directory, entry } = await fixture(t);
  const another = new ProfilerRecordingLibrary(directory);
  const same = await Promise.all(
    Array.from({ length: 8 }, (_, i) => (i % 2 ? library : another).put(entry)),
  );
  assert.ok(
    same.every((item) => JSON.stringify(item) === JSON.stringify(same[0])),
  );
  const remaining = Array.from({ length: 63 }, () => ({
    ...entry,
    traceId: randomUUID(),
  }));
  await Promise.all(
    remaining.map((item, i) => (i % 2 ? library : another).put(item)),
  );
  const overflow = { ...entry, traceId: randomUUID() };
  await assert.rejects(another.put(overflow), { code: "PROFILER_LIMIT" });
  assert.deepEqual(await library.put(entry), same[0]);
  assert.equal(await library.get(overflow.traceId), undefined);
  const entries = await another.list();
  assert.equal(entries.length, 64);
  assert.deepEqual(
    new Set(entries.map((item) => item.traceId)),
    new Set([entry.traceId, ...remaining.map((item) => item.traceId)]),
  );
  assert.deepEqual(
    await Promise.all([
      library.remove(entry.traceId),
      another.remove(entry.traceId),
    ]),
    [true, false],
  );
  assert.equal((await another.put(overflow)).traceId, overflow.traceId);
  assert.equal((await library.list()).length, 64);
});

test("rejects link/junction paths for the library directory and ancestors", async (t) => {
  const { root, entry } = await fixture(t);
  const target = path.join(root, "target");
  const redirect = path.join(root, "redirect");
  await mkdir(target);
  await symlink(
    target,
    redirect,
    process.platform === "win32" ? "junction" : "dir",
  );
  for (const directory of [redirect, path.join(redirect, "nested")]) {
    const library = new ProfilerRecordingLibrary(directory);
    await assert.rejects(library.list(), badStore);
    await assert.rejects(library.put(entry), badStore);
    await assert.rejects(library.remove(entry.traceId), badStore);
  }
  assert.deepEqual(await readdir(target), []);
});

test("rejects a linked index instead of reading or replacing its data", async (t) => {
  const { root, directory, library, file, entry } = await fixture(t);
  const external = path.join(root, "external.json");
  const raw = JSON.stringify({ version: 1, entries: [] });
  await mkdir(directory, { recursive: true });
  await writeFile(external, raw);
  await link(external, file);
  await assert.rejects(library.list(), badStore);
  await assert.rejects(library.put(entry), badStore);
  await assert.rejects(library.remove(entry.traceId), badStore);
  assert.equal(await readFile(external, "utf8"), raw);
});
