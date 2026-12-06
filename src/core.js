"use strict";

import { open, rename, unlink, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, basename } from "node:path";
import { randomBytes } from "node:crypto";

/**
 * Atomically write data to a file.
 *
 * The write is performed by writing to a uniquely named temporary file in the
 * same directory as the destination, fsyncing it, and then renaming it over
 * the destination. On POSIX systems rename is atomic, so a reader either sees
 * the old contents or the new contents, never a partial write.
 *
 * Why a random suffix? Two concurrent writers using the same temporary name
 * would clobber each other. The suffix is generated from crypto.randomBytes so
 * it is not predictable and collisions are astronomically unlikely.
 *
 * @param {string} filePath - Destination path.
 * @param {string|Buffer|Uint8Array} data - Contents to write.
 * @param {{ mode?: number, encoding?: BufferEncoding }} [options]
 * @returns {Promise<void>}
 */
export async function atomicWriteFile(filePath, data, options = {}) {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("filePath must be a non-empty string");
  }
  if (
    typeof data !== "string" &&
    !Buffer.isBuffer(data) &&
    !(data instanceof Uint8Array)
  ) {
    throw new TypeError("data must be a string, Buffer, or Uint8Array");
  }

  const dir = dirname(filePath);
  const base = basename(filePath);
  const tmpName = `.${base}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const tmpPath = join(dir, tmpName);

  const mode = options.mode;
  const encoding = options.encoding;

  // Ensure the directory exists. Doing this before the write means a missing
  // directory surfaces as an error here rather than as a confusing ENOENT
  // from the rename later.
  await mkdir(dir, { recursive: true });

  let handle;
  try {
    handle = await open(tmpPath, "wx", mode);
    await handle.writeFile(data, encoding ? { encoding } : undefined);
    // fsync before rename: without it the rename can be durable while the data
    // is not, leaving a zero-length file after a crash.
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tmpPath, filePath);
  } catch (err) {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        // Closing twice is harmless; ignore.
      }
    }
    // Best-effort cleanup so a failed write does not litter the directory.
    try {
      await unlink(tmpPath);
    } catch {
      // The temp file may not exist, or may already have been renamed.
    }
    throw err;
  }
}

/**
 * Atomically replace a file's contents using a caller-supplied writer.
 *
 * This variant exists for cases where the data is not available as a single
 * string or buffer, for example when streaming from another file. The writer
 * receives an open FileHandle and must write the entire content itself. The
 * handle is synced and closed by this function after the writer resolves.
 *
 * The temporary file is created with the same random-suffix strategy as
 * atomicWriteFile, so concurrent replacements do not interfere.
 *
 * @param {string} filePath - Destination path.
 * @param {(handle: import("node:fs/promises").FileHandle) => Promise<void>} writer
 * @param {{ mode?: number }} [options]
 * @returns {Promise<void>}
 */
export async function atomicReplaceFile(filePath, writer, options = {}) {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("filePath must be a non-empty string");
  }
  if (typeof writer !== "function") {
    throw new TypeError("writer must be a function");
  }

  const dir = dirname(filePath);
  const base = basename(filePath);
  const tmpName = `.${base}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const tmpPath = join(dir, tmpName);

  const mode = options.mode;

  await mkdir(dir, { recursive: true });

  let handle;
  try {
    handle = await open(tmpPath, "wx", mode);
    await writer(handle);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tmpPath, filePath);
  } catch (err) {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        // ignore
      }
    }
    try {
      await unlink(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Atomically write a JSON-serialisable value to a file.
 *
 * Serialisation happens before the temporary file is created, so a
 * non-serialisable value fails without touching the filesystem.
 *
 * @param {string} filePath - Destination path.
 * @param {unknown} value - Value to serialise.
 * @param {{ mode?: number, space?: number|string }} [options]
 * @returns {Promise<void>}
 */
export async function atomicWriteJson(filePath, value, options = {}) {
  const text = JSON.stringify(value, null, options.space);
  if (text === undefined) {
    throw new TypeError("value is not JSON-serialisable");
  }
  await atomicWriteFile(filePath, text, {
    mode: options.mode,
    encoding: "utf8",
  });
}

/**
 * Write data to a file atomically, but only if the destination does not
 * already exist.
 *
 * This is implemented by opening the destination with the "wx" flag. The
 * check and the creation are a single syscall, so two concurrent callers
 * cannot both succeed. If the file exists an Error with code EEXIST is
 * thrown and no temporary file is created.
 *
 * @param {string} filePath - Destination path.
 * @param {string|Buffer|Uint8Array} data - Contents to write.
 * @param {{ mode?: number, encoding?: BufferEncoding }} [options]
 * @returns {Promise<void>}
 */
export async function atomicWriteFileExclusive(filePath, data, options = {}) {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new TypeError("filePath must be a non-empty string");
  }

  const mode = options.mode;
  const encoding = options.encoding;

  let handle;
  try {
    handle = await open(filePath, "wx", mode);
  } catch (err) {
    throw err;
  }

  try {
    await handle.writeFile(data, encoding ? { encoding } : undefined);
    await handle.sync();
    await handle.close();
  } catch (err) {
    try {
      await handle.close();
    } catch {
      // ignore
    }
    try {
      await unlink(filePath);
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Read a file, returning null if it does not exist.
 *
 * This is a convenience for the common pattern of reading a file that may
 * have been written by atomicWriteFile. It does not do anything special for
 * atomicity; the point is that a reader that calls this never observes a
 * partially written file, because the writer never publishes one.
 *
 * @param {string} filePath
 * @param {{ encoding?: BufferEncoding }} [options]
 * @returns {Promise<string|Buffer|null>}
 */
export async function readFileIfExists(filePath, options = {}) {
  try {
    const { readFile } = await import("node:fs/promises");
    return await readFile(filePath, options.encoding ? { encoding: options.encoding } : undefined);
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}
