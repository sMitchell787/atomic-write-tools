# atomic-write-tools

Write files so that concurrent readers never observe a partially written file.

```js
import {
  atomicWriteFile,
  atomicWriteJson,
  atomicWriteFileExclusive,
  atomicReplaceFile,
  readFileIfExists,
} from "atomic-write-tools";

await atomicWriteFile("config.txt", "enabled=true");
await atomicWriteJson("state.json", { version: 3 }, { space: 2 });
await atomicWriteFileExclusive("lock.txt", "held");
await atomicReplaceFile("log.txt", async (handle) => {
  await handle.write("line one\n");
  await handle.write("line two\n");
});
const contents = await readFileIfExists("config.txt", { encoding: "utf8" });
```

## Why this exists

A plain `writeFile` truncates the destination and then writes the new bytes. A
reader that opens the file between those two steps sees an empty or truncated
file. On a busy system that window is small but real, and it shows up as
intermittent parse errors in JSON files and config loaders.

The standard fix is to write to a temporary file in the same directory, flush
it, and then `rename` it over the destination. On POSIX filesystems `rename`
is atomic: a reader sees either the old file or the new one, never a mix. This
library wraps that pattern and adds the details that are easy to get wrong:
unique temporary names so concurrent writers do not collide, `fsync` before
the rename so a crash does not leave a zero-length file, and cleanup of the
temporary file when the write fails.

The trade-off is that every write creates and deletes an extra file and pays
for an `fsync`. For a hot loop of small writes that cost is measurable. If you
do not need the guarantee, a plain `writeFile` is faster.

## API

- `atomicWriteFile(filePath, data, options?)` — write a string, Buffer, or
  Uint8Array. Creates missing parent directories. `options.mode` sets the
  permission bits, `options.encoding` is passed through for strings.
- `atomicReplaceFile(filePath, writer, options?)` — hand the temporary file's
  `FileHandle` to `writer`, which writes the contents itself. Useful for
  streaming. The handle is synced and closed by the library.
- `atomicWriteJson(filePath, value, options?)` — serialise `value` with
  `JSON.stringify` and write it. `options.space` is forwarded to
  `JSON.stringify`.
- `atomicWriteFileExclusive(filePath, data, options?)` — create a file that
  must not already exist. Throws an error with code `EEXIST` if it does. This
  is the atomic counterpart to the `wx` open flag.
- `readFileIfExists(filePath, options?)` — return the file contents, or `null`
  if the file is missing. `options.encoding` selects string vs Buffer.

## The awkward edge

`atomicWriteFileExclusive` is atomic with respect to the existence check, but
it is not a replacement for `atomicWriteFile` when you want to overwrite. It
opens the destination directly, so a reader that races with it can see the
file while it is being written. Use it only for the create-once pattern, such
as a lock file or a first-run marker, where the absence of the file is the
signal and a partial read is not meaningful.

On Windows, `rename` over an existing file fails if the destination is open.
This library does not retry; the error propagates to the caller.
