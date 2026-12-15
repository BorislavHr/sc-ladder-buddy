// SCREP's report on a replay: the header alone (when, how long, which map and players), not the commands the players gave.
// The replay goes in and the report comes out through pipes, so nothing is written to disk.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TIMEOUT_MS = 20_000, MAX_REPORT_BYTES = 1024 * 1024;

/** In the app's resources when installed, in vendor/ when run from the project. */
function bundled(): string | undefined {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return [
    ...(resources ? [path.join(resources, "screp", "screp.exe")] : []),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../vendor/screp/windows-amd64/screp.exe"),
  ].find((candidate) => existsSync(candidate));
}

/** Null when SCREP is not there. Runs at low priority, since a game is being played. */
export async function readScrepJson(bytes: Uint8Array): Promise<unknown> {
  const executable = bundled();
  if (!executable) return null;
  const report = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable, ["-stdin", "-indent=false", "-computed=false"], {
      windowsHide: true, timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_REPORT_BYTES, encoding: "utf8", env: { ...process.env, GOMEMLIMIT: "128MiB" },
    }, (error, stdout) => { if (error) reject(new Error("SCREP could not read the replay.", { cause: error })); else resolve(stdout); });
    if (child.pid) try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it already ended */ }
    child.stdin!.on("error", () => { /* it ended before reading everything: its exit code tells */ });
    child.stdin!.end(bytes);
  });
  return JSON.parse(report) as unknown;
}
