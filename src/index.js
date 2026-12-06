"use strict";

/**
 * Public entry point for atomic-write-tools.
 *
 * All names re-exported here are the documented API. Importing from this
 * module is the supported way to use the library.
 */

export {
  atomicWriteFile,
  atomicReplaceFile,
  atomicWriteJson,
  atomicWriteFileExclusive,
  readFileIfExists,
} from "./core.js";
