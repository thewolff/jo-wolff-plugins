// test/helpers.mjs — shared by the hook tests: a temp HOME / XDG box, a spawned-hook runner, and
// readers for the turn-record directory.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURES = join(ROOT, "test", "fixtures");
export const HOOK = (name) => join(ROOT, "hooks", `${name}.mjs`);

/** A temp root with HOME, XDG_STATE_HOME and XDG_CONFIG_HOME; `config` (object or raw string) is written when given. */
export function box({ config, extraEnv = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "skill-check-test-"));
  const env = { PATH: process.env.PATH, HOME: join(root, "home"), XDG_STATE_HOME: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"), TMPDIR: join(root, "tmp"), ...extraEnv };
  for (const d of [env.HOME, env.XDG_STATE_HOME, env.XDG_CONFIG_HOME, env.TMPDIR]) mkdirSync(d, { recursive: true });
  if (config !== undefined) setConfig(env, config);
  return { root, env };
}

export function setConfig(env, config) {
  const path = join(env.XDG_CONFIG_HOME, "skill-check", "config.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof config === "string" ? config : JSON.stringify(config));
}

/** Spawn hooks/<name>.mjs with `payload` (object or raw string) on stdin. */
export function runHook(name, payload, env) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  const r = spawnSync(process.execPath, [HOOK(name)], { input, env, encoding: "utf8", timeout: 10_000 });
  let json = null;
  if (r.stdout.trim()) json = JSON.parse(r.stdout);
  return { ...r, json };
}

export const stateRoot = (env) => join(env.XDG_STATE_HOME, "skill-check");
export const turnsDir = (env, session) => join(stateRoot(env), "turns", session);

/** The record files of one session: { name: parsed-or-raw }. */
export function records(env, session) {
  const dir = turnsDir(env, session);
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir).map((f) => {
    const raw = readFileSync(join(dir, f), "utf8");
    try {
      return [f, JSON.parse(raw)];
    } catch {
      return [f, raw];
    }
  }));
}

export const ofKind = (recs, kind) => Object.entries(recs).filter(([f]) => f.endsWith(`.${kind}.json`)).map(([, v]) => v);

export function errorsLog(env) {
  const p = join(stateRoot(env), "errors.log");
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}

/** Every file under a directory, recursively (relative paths). */
export function walkFiles(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walkFiles(join(dir, d.name), base) : [join(dir, d.name).slice(base.length + 1)]));
}
