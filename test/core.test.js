"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, stat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  atomicWriteFile,
  atomicReplaceFile,
  atomicWriteJson,
  atomicWriteFileExclusive,
  readFileIfExists,
} from "../src/index.js";

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), "atomic-write-tools-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("atomicWriteFile writes contents and leaves no temp files", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "out.txt");
    await atomicWriteFile(file, "hello");
    assert.equal(await readFile(file, "utf8"), "hello");
    const entries = await readdir(dir);
    assert.deepEqual(entries, ["out.txt"]);
  });
});

test("atomicWriteFile overwrites an existing file", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "out.txt");
    await writeFile(file, "old");
    await atomicWriteFile(file, "new");
    assert.equal(await readFile(file, "utf8"), "new");
  });
});

test("atomicWriteFile accepts a Buffer", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "bin.dat");
    const buf = Buffer.from([0, 1, 2, 255]);
    await atomicWriteFile(file, buf);
    assert.deepEqual(await readFile(file), buf);
  });
});

test("atomicWriteFile creates missing parent directories", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "a", "b", "out.txt");
    await atomicWriteFile(file, "nested");
    assert.equal(await readFile(file, "utf8"), "nested");
  });
});

test("atomicWriteFile rejects an empty path", async () => {
  await assert.rejects(() => atomicWriteFile("", "x"), TypeError);
});

test("atomicWriteFile rejects non-buffer data", async () => {
  await assert.rejects(() => atomicWriteFile("x.txt", 42), TypeError);
});

test("atomicWriteFile leaves the destination untouched on write failure", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "out.txt");
    await writeFile(file, "original");
    // A string with an encoding that cannot be honoured makes writeFile
    // reject after the temporary file has been created but before the
    // rename, so the destination must be left as it was.
    await assert.rejects(() =>
      atomicWriteFile(file, "new", { encoding: "not-a-real-encoding" }),
    );
    assert.equal(await readFile(file, "utf8"), "original");
    const entries = await readdir(dir);
    assert.deepEqual(entries, ["out.txt"]);
  });
});

test("atomicReplaceFile streams through the writer", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "out.txt");
    await atomicReplaceFile(file, async (handle) => {
      await handle.write("one");
      await handle.write("two");
    });
    assert.equal(await readFile(file, "utf8"), "onetwo");
  });
});

test("atomicReplaceFile cleans up when the writer throws", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "out.txt");
    await writeFile(file, "keep");
    await assert.rejects(
      () =>
        atomicReplaceFile(file, async () => {
          throw new Error("boom");
        }),
      /boom/,
    );
    assert.equal(await readFile(file, "utf8"), "keep");
    const entries = await readdir(dir);
    assert.deepEqual(entries, ["out.txt"]);
  });
});

test("atomicWriteJson serialises with indentation", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "data.json");
    await atomicWriteJson(file, { a: 1, b: [2, 3] }, { space: 2 });
    const text = await readFile(file, "utf8");
    assert.equal(text, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');
  });
});

test("atomicWriteJson rejects non-serialisable values", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "data.json");
    await assert.rejects(() => atomicWriteJson(file, undefined), TypeError);
    assert.equal(await readFileIfExists(file), null);
  });
});

test("atomicWriteFileExclusive creates a new file", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "new.txt");
    await atomicWriteFileExclusive(file, "fresh");
    assert.equal(await readFile(file, "utf8"), "fresh");
  });
});

test("atomicWriteFileExclusive refuses to overwrite", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "exists.txt");
    await writeFile(file, "old");
    await assert.rejects(() => atomicWriteFileExclusive(file, "new"), (err) => {
      assert.equal(err.code, "EEXIST");
      return true;
    });
    assert.equal(await readFile(file, "utf8"), "old");
  });
});

test("readFileIfExists returns null for a missing file", async () => {
  await withTempDir(async (dir) => {
    assert.equal(await readFileIfExists(join(dir, "nope.txt")), null);
  });
});

test("readFileIfExists returns contents for an existing file", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "yes.txt");
    await writeFile(file, "present");
    assert.equal(await readFileIfExists(file, { encoding: "utf8" }), "present");
  });
});

test("concurrent writers do not corrupt the destination", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "race.txt");
    const payloads = ["alpha", "bravo", "charlie", "delta"];
    await Promise.all(payloads.map((p) => atomicWriteFile(file, p)));
    const final = await readFile(file, "utf8");
    assert.ok(payloads.includes(final), `unexpected final contents: ${final}`);
    const entries = await readdir(dir);
    assert.deepEqual(entries, ["race.txt"]);
  });
});

test("atomicWriteFile preserves mode when requested", async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, "mode.txt");
    await atomicWriteFile(file, "x", { mode: 0o600 });
    const info = await stat(file);
    // The low 9 permission bits should match; the platform may add more.
    assert.equal(info.mode & 0o777, 0o600);
  });
});
