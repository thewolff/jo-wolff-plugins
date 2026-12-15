#!/usr/bin/env node
// tool-log-writer.mjs — one recorder process for harness.test.mjs's concurrency cases: it calls
// lib/harness.mjs recordToolCall once, as the recorder hook does, in its own process. Exits at
// once under `node --test` discovery (NODE_TEST_CONTEXT set); the test spawns it with that unset.
//
//   node tool-log-writer.mjs <plugin> <payload JSON> <maxBytes> [<barrier dir> <name> [rotate|append]]
//
// With a barrier, the writer stops at one point: `rotate` (the default) after it has seen the
// full file and chosen its segment name, just before the rename; `append` just before its append,
// after its size decision. It creates <barrier>/<name>.seen and waits (up to 20 s) for
// <barrier>/<name>.go. That is how a test forces an interleaving of separate writers.

if (process.env.NODE_TEST_CONTEXT) process.exit(0);

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordToolCall } from "../../lib/harness.mjs";

const [plugin, payload, maxBytes, barrier, name, at = "rotate"] = process.argv.slice(2);
const sleep = new Int32Array(new SharedArrayBuffer(4));
const pause = barrier
  ? () => {
      writeFileSync(join(barrier, `${name}.seen`), "");
      const until = Date.now() + 20_000;
      while (!existsSync(join(barrier, `${name}.go`))) {
        if (Date.now() > until) throw new Error(`${name}: no go signal within 20 s`);
        Atomics.wait(sleep, 0, 0, 10);
      }
    }
  : undefined;
recordToolCall(plugin, JSON.parse(payload), { env: process.env, maxBytes: Number(maxBytes), [at === "append" ? "beforeAppend" : "beforeRotate"]: pause });
