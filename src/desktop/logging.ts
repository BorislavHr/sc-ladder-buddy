import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";

/** desktop.log is moved to desktop.old.log when it reaches this size, so the logs never take more than twice this. */
export const MAX_LOG_BYTES = 1024 * 1024;

let logFile: string | undefined;
let logBytes = 0;

function logLine(level: string, values: unknown[]): string {
  const message = values
    .map((value) => (value instanceof Error ? value.message : String(value)))
    .join(" ")
    .replace(/[\r\n]+/g, " ")
    .slice(0, 2_000);
  return `${new Date().toISOString()} ${level} ${message}\n`;
}

/** The size of a log file, or 0 when it does not exist yet. */
function sizeOf(file: string): number {
  try { return statSync(file).size; } catch { return 0; }
}

/**
 * Moves `file` to "<name>.old<ext>" (replacing an older one) once it has reached `limit` bytes. Returns the size the
 * file has afterwards: 0 when it was moved, else its current size.
 */
export function rotateLog(file: string, limit = MAX_LOG_BYTES): number {
  const size = sizeOf(file);
  if (size < limit) return size;
  const { dir, name, ext } = path.parse(file);
  try { renameSync(file, path.join(dir, `${name}.old${ext}`)); return 0; } catch { return size; }
}

/** Writes compact operational messages without recording profile or replay data. */
export function configureLogging(directory: string): string {
  mkdirSync(directory, { recursive: true });
  logFile = path.join(directory, "desktop.log");
  logBytes = rotateLog(logFile);
  const originalInfo = console.info.bind(console);
  const originalWarn = console.warn.bind(console);
  const originalError = console.error.bind(console);
  const write = (level: string, original: (...values: unknown[]) => void, values: unknown[]) => {
    original(...values);
    try {
      if (logBytes >= MAX_LOG_BYTES) logBytes = rotateLog(logFile!);
      const line = logLine(level, values);
      appendFileSync(logFile!, line, "utf8");
      logBytes += Buffer.byteLength(line);
    } catch {
      // Diagnostics must never prevent the desktop app from starting.
    }
  };
  console.info = (...values: unknown[]) => write("INFO", originalInfo, values);
  console.warn = (...values: unknown[]) => write("WARN", originalWarn, values);
  console.error = (...values: unknown[]) => write("ERROR", originalError, values);
  console.info("Desktop logging started");
  return logFile;
}

export function logDesktopError(message: string, error: unknown): void {
  console.error(message, error instanceof Error ? error.message : String(error));
}
