/*
 * Node built-ins are loaded at call time with process.getBuiltinModule (Node 22+), not imported, so that bundlers never try to
 * include them in a client or edge chunk when this module is reached through the logger.
 */
type Fs = typeof import("node:fs");
type Path = typeof import("node:path");
const nodeFs = () => process.getBuiltinModule("node:fs") as Fs;
const nodePath = () => process.getBuiltinModule("node:path") as Path;
const join = (...parts: string[]) => nodePath().join(...parts);

/**
 * Local file logging (the independent fallback when the database is unavailable).
 *  - JSON lines, one file per day and stream: app-YYYY-MM-DD.log (everything) and error-YYYY-MM-DD.log (ERROR, CRITICAL);
 *  - size cap: when a day's file exceeds LOG_MAX_FILE_BYTES it is renamed to <name>.N and a new file starts;
 *  - retention: files older than LOG_RETENTION_DAYS are deleted (checked at most once per process per day);
 *  - safe concurrent writes: each line is one appendFileSync call (atomic for lines under the OS pipe/page size);
 *  - never throws; it is OFF when LOG_TO_FILE=false and in serverless-style production unless LOG_TO_FILE=true.
 * The directory is git-ignored (see .gitignore: /logs/).
 */
export type FileLogOptions = {
  dir: string;
  retentionDays: number;
  maxFileBytes: number;
  enabled: boolean;
};

export function resolveFileLogOptions(env: Record<string, string | undefined> = process.env): FileLogOptions {
  const explicit = env.LOG_TO_FILE;
  const enabled = explicit === "true" ? true : explicit === "false" ? false : env.NODE_ENV !== "production" && env.NODE_ENV !== "test";
  const retention = Number.parseInt(env.LOG_RETENTION_DAYS ?? "", 10);
  const maxBytes = Number.parseInt(env.LOG_MAX_FILE_BYTES ?? "", 10);
  return {
    dir: env.LOG_DIR && env.LOG_DIR.trim() ? env.LOG_DIR.trim() : `${process.cwd()}/logs`,
    retentionDays: Number.isFinite(retention) && retention >= 1 ? retention : 14,
    maxFileBytes: Number.isFinite(maxBytes) && maxBytes >= 1024 ? maxBytes : 10 * 1024 * 1024,
    enabled,
  };
}

const lastPruneDay = new Map<string, string>();

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

function rotateIfLarge(path: string, maxBytes: number): void {
  const { existsSync, renameSync, statSync } = nodeFs();
  try {
    if (!existsSync(path) || statSync(path).size < maxBytes) return;
    for (let index = 1; index < 1000; index += 1) {
      const target = `${path}.${index}`;
      if (!existsSync(target)) {
        renameSync(path, target);
        return;
      }
    }
  } catch {
    // another process may have rotated it already
  }
}

export function pruneOldLogs(dir: string, retentionDays: number, now: Date): number {
  let removed = 0;
  const { readdirSync, unlinkSync } = nodeFs();
  try {
    const cutoff = dayOf(new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000));
    for (const name of readdirSync(dir)) {
      const match = /^(?:app|error)-(\d{4}-\d{2}-\d{2})\.log(?:\.\d+)?$/.exec(name);
      if (match && match[1] < cutoff) {
        unlinkSync(join(dir, name));
        removed += 1;
      }
    }
  } catch {
    // retention is best effort
  }
  return removed;
}

/** Writes one structured line. Returns true when a line was written. Never throws. */
export function writeLogLine(level: string, line: string, options: FileLogOptions = resolveFileLogOptions(), now: Date = new Date()): boolean {
  if (!options.enabled) return false;
  try {
    const { appendFileSync, existsSync, mkdirSync } = nodeFs();
    if (!existsSync(options.dir)) mkdirSync(options.dir, { recursive: true });
    const day = dayOf(now);
    const streams = level === "ERROR" || level === "CRITICAL" ? ["app", "error"] : ["app"];
    for (const stream of streams) {
      const path = join(options.dir, `${stream}-${day}.log`);
      rotateIfLarge(path, options.maxFileBytes);
      appendFileSync(path, `${line}\n`, { encoding: "utf8" });
    }
    if (lastPruneDay.get(options.dir) !== day) {
      lastPruneDay.set(options.dir, day);
      pruneOldLogs(options.dir, options.retentionDays, now);
    }
    return true;
  } catch {
    return false;
  }
}

export function resetFileLoggerStateForTests(): void {
  lastPruneDay.clear();
}
