// The Repalyzer as a program on this PC: whether it is installed, and opening it, with a replay or without one.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

export const REPALYZER_PAGE = "https://starkraftika.com/repalyzer";
/** Its uninstall entry: the id that electron-builder makes from com.Grast.Repalyzer, the same in every version. */
const UNINSTALL = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\2ceb2b4c-c086-5532-9342-87e4d298de02";
const execFileAsync = promisify(execFile);

async function installedPaths(): Promise<string[]> {
  const found: string[] = [];
  for (const root of ["HKCU", "HKLM"]) {
    try {
      const { stdout } = await execFileAsync("reg", ["query", `${root}\\${UNINSTALL}`, "/v", "DisplayIcon"], { windowsHide: true, timeout: 5_000 });
      const exe = /REG_SZ\s+"?(.+?\.exe)/i.exec(stdout)?.[1];
      if (exe) found.push(exe);
    } catch { /* not installed for this user, or for everyone */ }
  }
  for (const folder of [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")]) if (folder) found.push(path.join(folder, "Repalyzer", "Repalyzer.exe"));
  return found;
}

export class RepalyzerApp {
  private exe: string | null = null;

  constructor(private readonly paths: () => Promise<string[]> = installedPaths, private readonly start: typeof spawn = spawn) {}

  get installed(): boolean { return this.exe !== null && existsSync(this.exe); }

  async look(): Promise<void> {
    if (!this.installed) this.exe = (await this.paths()).find((file) => existsSync(file)) ?? null;
  }

  open(replay?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.installed) { reject(new Error("The Repalyzer was not found on this PC.")); return; }
      // One that runs already gets the replay and comes to the front.
      const child = this.start(this.exe!, replay ? [replay] : [], { detached: true, stdio: "ignore" });
      child.once("error", (error) => reject(new Error(`The Repalyzer could not be started: ${error.message}`)));
      child.once("spawn", () => { child.unref(); resolve(); });
    });
  }
}
