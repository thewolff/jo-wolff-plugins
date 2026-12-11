#!/usr/bin/env node
// codex-answer-hook.mjs — a hook for harness.test.mjs: runs under lib/hook-runner.mjs with
// lib/harness.mjs codexRunOptions, and answers with the JSON in the payload's `answer`. Exits at
// once under `node --test` discovery (NODE_TEST_CONTEXT set); the test spawns it with that unset.
if (process.env.NODE_TEST_CONTEXT) process.exit(0);
const { invokedDirectly, runHook } = await import("../../lib/hook-runner.mjs");
const { codexRunOptions } = await import("../../lib/harness.mjs");
export function handle(input) {
  return input.answer ?? null;
}
if (invokedDirectly(import.meta.url)) runHook(process.argv[2], import.meta.url, { plugin: "probe-plugin", ...codexRunOptions(process.argv[2]) });
