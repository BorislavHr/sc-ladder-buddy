// The local API that StarCraft: Remastered serves on this PC while you are logged in: finding its port, and the few
// read-only requests this app makes.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { transferReplay } from "./replay-transfer.js";

const execFileAsync = promisify(execFile);
const REQUEST_TIMEOUT_MS = 20_000;
const PORT_PROBE_TIMEOUT_MS = 5_000;
const WINDOWS_COMMAND_TIMEOUT_MS = 10_000;
const WINDOWS_COMMAND_MAX_BUFFER = 4 * 1024 * 1024;

export type GatewayId = 10 | 11 | 20 | 30 | 45;
export type StarCraftConnectionState =
  | "process-not-running"
  | "api-port-not-found"
  | "port-discovery-failed"
  | "api-request-failed";

export class StarCraftApiError extends Error {
  constructor(
    public readonly state: StarCraftConnectionState,
    message: string,
    public readonly port?: number,
    public readonly timedOut = false
  ) {
    super(message);
    this.name = "StarCraftApiError";
  }
}

/** Why StarCraft gave no answer, in words for the card. */
export function plainReason(error: unknown): string {
  if (!(error instanceof StarCraftApiError)) return "something unexpected went wrong";
  switch (error.state) {
    case "process-not-running": return "StarCraft is not running";
    case "api-port-not-found": return "StarCraft is not logged in to Battle.net";
    case "port-discovery-failed": return "Windows blocked the search for StarCraft's local connection";
    default: return error.timedOut ? "StarCraft took too long to answer" : "StarCraft could not look it up";
  }
}

/** Why something failed, for the log: never the answer itself, which can hold players' names. */
export function logReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return /HTTP \d{3}/.exec(text)?.[0] ?? (error instanceof StarCraftApiError ? plainReason(error) : text.split(":")[0].slice(0, 120));
}

export type RankedHistoryPlayer = { name: string; race?: string; result?: string };

export type RankedHistoryMatch = {
  matchId: string;
  mapTitle?: string;
  players: RankedHistoryPlayer[];
  raw: unknown;
};

export class ReplayUnavailableError extends Error {
  constructor(message = "Download unavailable: no replay URL was returned") {
    super(message);
    this.name = "ReplayUnavailableError";
  }
}

type UnknownRecord = Record<string, unknown>;

let cachedPort: number | null = null;

function commandErrorDetails(error: unknown): { code?: number | string; stderr: string } {
  if (typeof error !== "object" || error === null) {
    return { stderr: String(error) };
  }

  const details = error as { code?: unknown; stderr?: unknown; message?: unknown };
  return {
    code:
      typeof details.code === "number" || typeof details.code === "string"
        ? details.code
        : undefined,
    stderr:
      typeof details.stderr === "string"
        ? details.stderr
        : typeof details.message === "string"
          ? details.message
          : String(error),
  };
}

function toPort(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535
    ? value
    : null;
}

function toProcessId(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right);
}

function configuredStarCraftPort(): number | null {
  const rawPort = process.env.SCR_API_PORT?.trim();
  if (!rawPort) return null;

  const port = Number(rawPort);
  if (toPort(port) === null) {
    throw new StarCraftApiError(
      "port-discovery-failed",
      `SCR_API_PORT must be an integer from 1 through 65535; received ${JSON.stringify(rawPort)}.`
    );
  }
  return port;
}

type WindowsCommandResult = { stdout: string; stderr: string };

async function runWindowsCommand(
  file: string,
  args: string[]
): Promise<WindowsCommandResult> {
  const result = await execFileAsync(file, args, {
    windowsHide: true,
    encoding: "utf8",
    timeout: WINDOWS_COMMAND_TIMEOUT_MS,
    maxBuffer: WINDOWS_COMMAND_MAX_BUFFER,
  });
  return { stdout: result.stdout, stderr: result.stderr };
}

function windowsSystemExecutable(filename: string): string {
  const windowsRoot = process.env.SystemRoot ?? process.env.WINDIR;
  return windowsRoot ? `${windowsRoot}\\System32\\${filename}` : filename;
}

/** Parses the stable CSV columns emitted by tasklist.exe /FO CSV. */
export function parseTasklistStarCraftProcessIds(output: string): number[] {
  const processIds: number[] = [];
  for (const line of output.split(/\r?\n/)) {
    // Some Windows locales use a semicolon as the tasklist CSV separator.
    const match = line.trim().match(/^"((?:[^"]|"")*)"\s*[,;]\s*"([\d,]+)"/);
    if (!match || match[1].replaceAll('""', '"').toLowerCase() !== "starcraft.exe") {
      continue;
    }

    const processId = Number(match[2].replaceAll(",", ""));
    if (toProcessId(processId) !== null) processIds.push(processId);
  }
  return uniqueNumbers(processIds);
}

function endpointPort(endpoint: string): number | null {
  const match = endpoint.match(/:(\d+)$/);
  return match ? toPort(Number(match[1])) : null;
}

/**
 * Parses netstat's protocol/local/foreign/.../PID columns without relying on
 * the localized LISTENING state label. TCP listeners have foreign port zero.
 */
export function parseNetstatListeningPorts(output: string, processIds: number[]): number[] {
  const targetIds = new Set(processIds);
  const ports: number[] = [];

  for (const line of output.split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 5 || columns[0].toUpperCase() !== "TCP") continue;

    const processId = Number(columns.at(-1));
    if (!targetIds.has(processId)) continue;
    if (!/:0$/.test(columns[2])) continue;

    const port = endpointPort(columns[1]);
    if (port !== null) ports.push(port);
  }

  return uniqueNumbers(ports);
}

function parseJsonNumbers(output: string, parser: (value: unknown) => number | null): number[] {
  const trimmed = output.trim();
  if (!trimmed) return [];

  const parsed: unknown = JSON.parse(trimmed);
  const values = Array.isArray(parsed) ? parsed : [parsed];
  return uniqueNumbers(values.map(parser).filter((value): value is number => value !== null));
}

async function discoverStarCraftProcessIds(): Promise<number[]> {
  const failures: string[] = [];

  // tasklist is a native Windows utility and does not require the NetTCPIP
  // PowerShell module or an elevated shell.
  try {
    const { stdout } = await runWindowsCommand(windowsSystemExecutable("tasklist.exe"), [
      "/FI",
      "IMAGENAME eq StarCraft.exe",
      "/FO",
      "CSV",
      "/NH",
    ]);
    return parseTasklistStarCraftProcessIds(stdout);
  } catch (error) {
    failures.push(`tasklist: ${commandErrorDetails(error).stderr.trim()}`);
  }

  // Only when tasklist itself fails (endpoint security products sometimes block it): starting PowerShell is slow, and
  // with the game closed this check runs every few seconds.
  const processScript = `
$ErrorActionPreference = "Stop"
$ids = @(Get-Process -Name "StarCraft" -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @($ids)))
`;
  try {
    const { stdout } = await runWindowsCommand(windowsSystemExecutable("WindowsPowerShell\\v1.0\\powershell.exe"), [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      processScript,
    ]);
    return parseJsonNumbers(stdout, toProcessId);
  } catch (error) {
    failures.push(`PowerShell process query: ${commandErrorDetails(error).stderr.trim()}`);
  }

  throw new StarCraftApiError(
    "port-discovery-failed",
    `Windows could not query running processes. ${failures.filter(Boolean).join(" | ")}`
  );
}

async function discoverPortsWithNetstat(processIds: number[]): Promise<{
  completed: boolean;
  ports: number[];
  failures: string[];
}> {
  const failures: string[] = [];
  const executables = [
    windowsSystemExecutable("netstat.exe"),
    "netstat.exe",
  ];

  for (const executable of [...new Set(executables)]) {
    try {
      const { stdout } = await runWindowsCommand(executable, ["-ano", "-p", "tcp"]);
      return {
        completed: true,
        ports: parseNetstatListeningPorts(stdout, processIds),
        failures,
      };
    } catch (error) {
      failures.push(`${executable}: ${commandErrorDetails(error).stderr.trim()}`);
    }
  }
  return { completed: false, ports: [], failures };
}

async function discoverPortsWithPowerShell(processIds: number[]): Promise<{
  completed: boolean;
  ports: number[];
  failure?: string;
}> {
  const ids = processIds.join(",");
  const portScript = `
$ErrorActionPreference = "Stop"
$targetIds = @(${ids})
$ports = @(Get-NetTCPConnection -State Listen -ErrorAction Stop |
  Where-Object { $targetIds -contains [int]$_.OwningProcess } |
  ForEach-Object { [int]$_.LocalPort } |
  Sort-Object -Unique)
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @($ports)))
`;

  try {
    const { stdout } = await runWindowsCommand(windowsSystemExecutable("WindowsPowerShell\\v1.0\\powershell.exe"), [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      portScript,
    ]);
    return { completed: true, ports: parseJsonNumbers(stdout, toPort) };
  } catch (error) {
    return {
      completed: false,
      ports: [],
      failure: `Get-NetTCPConnection: ${commandErrorDetails(error).stderr.trim()}`,
    };
  }
}

/** True while StarCraft.exe runs (Windows only; false elsewhere or when Windows cannot say). */
export async function isStarCraftRunning(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    return (await discoverStarCraftProcessIds()).length > 0;
  } catch {
    return false;
  }
}

/** Returns every listening TCP port currently owned by StarCraft.exe. */
export async function discoverStarCraftPorts(): Promise<number[]> {
  if (process.platform !== "win32") {
    throw new StarCraftApiError(
      "port-discovery-failed",
      "Automatic StarCraft port discovery is currently implemented for Windows only."
    );
  }

  const configuredPort = configuredStarCraftPort();
  if (configuredPort !== null) return [configuredPort];

  const processIds = await discoverStarCraftProcessIds();
  if (processIds.length === 0) {
    throw new StarCraftApiError(
      "process-not-running",
      "StarCraft.exe is not running. Start StarCraft: Remastered and log into Battle.net."
    );
  }

  // netstat is deliberately primary: unlike Get-NetTCPConnection, listing its
  // PID column normally works for a standard, non-administrator Windows user.
  const netstat = await discoverPortsWithNetstat(processIds);
  if (netstat.ports.length > 0) return netstat.ports;

  // Only when netstat itself fails: starting PowerShell is slow, and until you are logged in this runs every few seconds.
  const powershell = netstat.completed ? { completed: false, ports: [] } : await discoverPortsWithPowerShell(processIds);
  if (powershell.ports.length > 0) return powershell.ports;

  if (netstat.completed || powershell.completed) {
    throw new StarCraftApiError(
      "api-port-not-found",
      "StarCraft.exe is running, but no listening TCP port was found. Finish logging into Battle.net, wait a few seconds, and try again."
    );
  }

  const failures = [...netstat.failures, powershell.failure].filter(Boolean).join(" | ");
  throw new StarCraftApiError(
    "port-discovery-failed",
    `Windows could not inspect StarCraft listening ports. ${failures} You can bypass Windows port inspection by setting SCR_API_PORT to the verified local API port before starting the app.`
  );
}

export function clearCachedPort(): void {
  cachedPort = null;
}

export function getLastSuccessfulStarCraftPort(): number | null {
  return cachedPort;
}

type PortFetchResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: string; retryable: boolean; timedOut?: boolean };

async function fetchFromStarCraftPort(
  path: string,
  port: number,
  timeoutMs: number
): Promise<PortFetchResult> {
  const url = `http://127.0.0.1:${port}${path}`;

  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal,
    });
    text = await response.text();
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      retryable: true,
      timedOut: signal.aborted || (error instanceof Error && error.name === "TimeoutError"),
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      reason:
        `HTTP ${response.status} ${response.statusText}` +
        (text ? `: ${text.slice(0, 500)}` : ""),
      retryable: path.startsWith("/web-api/v1/matchmaker-gameinfo-playerinfo/") && [408, 429, 500, 502, 503, 504].includes(response.status),
    };
  }

  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return {
      ok: false,
      reason: `non-JSON response: ${text.slice(0, 250)}`,
      retryable: false,
    };
  }
}

let portDiscovery: Promise<number> | null = null;

async function verifiedStarCraftPort(): Promise<number> {
  if (cachedPort !== null) return cachedPort;
  if (portDiscovery) return portDiscovery;
  portDiscovery = probeStarCraftPorts();
  try {
    return await portDiscovery;
  } finally {
    portDiscovery = null;
  }
}

async function probeStarCraftPorts(): Promise<number> {
  const attempts: string[] = [];
  const ports = await discoverStarCraftPorts();
  for (const port of ports) {
    // Only a lightweight, recognizable gateway response establishes the API
    // port. Profile/history latency must not affect connection discovery.
    const result = await fetchFromStarCraftPort("/web-api/v1/gateway", port, PORT_PROBE_TIMEOUT_MS);
    if (result.ok && isGatewayStatusResponse(result.value)) {
      cachedPort = port;
      return port;
    }
    attempts.push(`${port}: ${result.ok ? "unrecognized gateway response" : result.reason}`);
  }

  throw new StarCraftApiError(
    "api-request-failed",
    `StarCraft.exe has listening port(s), but none answered as the local SC:R API. Tried ${attempts.join(" | ")}.`,
    ports[0]
  );
}

async function scrFetch(path: string): Promise<unknown> {
  let port = await verifiedStarCraftPort();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const replayLookup = path.startsWith("/web-api/v1/matchmaker-gameinfo-playerinfo/");
    const result = await fetchFromStarCraftPort(path, port, replayLookup ? 45_000 : REQUEST_TIMEOUT_MS);
    if (result.ok) return result.value;
    if (!result.retryable) {
      throw new StarCraftApiError("api-request-failed", `SC:R API request failed on verified port ${port}: ${result.reason}`, port);
    }
    // A timeout does not prove that the API moved. Keep the known port and
    // retry once; otherwise concurrent slow searches trigger rediscovery storms.
    const connectionFailure = !result.timedOut && !result.reason.startsWith("HTTP ");
    if (connectionFailure && cachedPort === port) clearCachedPort();
    if (attempt === 0) {
      if (replayLookup) {
        console.warn(`[sc:r] Retrying replay lookup after ${result.timedOut ? "timeout" : "upstream failure"}.`);
        await delay(500);
      }
      if (connectionFailure) port = await verifiedStarCraftPort();
      continue;
    }
    throw new StarCraftApiError("api-request-failed",
      result.timedOut
        ? "StarCraft did not finish this request after an automatic retry. Please try again shortly."
        : `SC:R API request failed after an automatic retry on port ${port}: ${result.reason}`, port, result.timedOut);
  }
  throw new Error("Unreachable SC:R request state");
}

export async function getGatewayStatus(): Promise<unknown> {
  const response = await scrFetch("/web-api/v1/gateway");
  if (!isGatewayStatusResponse(response)) {
    clearCachedPort();
    throw new StarCraftApiError(
      "api-request-failed",
      "The discovered port returned JSON, but it did not match the SC:R gateway response."
    );
  }
  return response;
}

/** Accepts SC:R's gateway-ID map while rejecting arbitrary JSON services. */
export function isGatewayStatusResponse(value: unknown): boolean {
  const gatewayMap = asRecord(value);
  if (!gatewayMap) return false;
  const knownGatewayIds = ["10", "11", "20", "30", "45"];
  const gatewayRows = knownGatewayIds
    .map((id) => asRecord(gatewayMap[id]))
    .filter((row): row is UnknownRecord => Boolean(row));
  return gatewayRows.length > 0 && gatewayRows.every((row) => {
    const name = readField(row, "name");
    const region = readField(row, "region");
    return typeof name === "string" && name.trim().length > 0 && typeof region === "string" && region.trim().length > 0;
  });
}

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function normalizedKey(key: string): string {
  return key.replaceAll("_", "").toLowerCase();
}

function readField(value: unknown, field: string): unknown {
  const record = asRecord(value);
  if (!record) return undefined;

  const target = normalizedKey(field);
  const key = Object.keys(record).find((candidate) => normalizedKey(candidate) === target);
  return key === undefined ? undefined : record[key];
}

function profileSections(profile: unknown): unknown[] {
  const scrProfile = readField(profile, "scr_profile");
  return scrProfile === undefined ? [profile] : [scrProfile, profile];
}

function findReplayRecords(profile: unknown): unknown[] {
  for (const section of profileSections(profile)) {
    const replays = readField(section, "replays");
    if (Array.isArray(replays)) return replays;
  }
  return [];
}

const RECOGNIZABLE_PROFILE_FIELDS = [
  "aurora_id",
  "battle_tag",
  "toons",
  "replays",
  "game_results",
  "matchmaked_stats",
  "matchmaked_current_season",
] as const;

/** Allows legitimate empty/unranked profiles while rejecting unrelated JSON. */
export function isRecognizableProfileResponse(value: unknown): boolean {
  const root = asRecord(value);
  if (!root) return false;
  if (readField(root, "error") !== undefined || readField(root, "errors") !== undefined) return false;
  const scrProfileValue = readField(root, "scr_profile");
  if (scrProfileValue !== undefined && !asRecord(scrProfileValue)) return false;
  return profileSections(root).some((section) => {
    const record = asRecord(section);
    return Boolean(record && RECOGNIZABLE_PROFILE_FIELDS.some((field) => readField(record, field) !== undefined));
  });
}

export async function getFullProfile(toon: string, gateway: GatewayId): Promise<unknown> {
  const profile = await scrFetch(
    `/web-api/v2/aurora-profile-by-toon/${encodeURIComponent(toon)}/${gateway}?request_flags=scr_profile`
  );
  if (!isRecognizableProfileResponse(profile)) {
    throw new StarCraftApiError(
      "api-request-failed",
      "SC:R returned an unrecognized profile response instead of a profile object."
    );
  }
  return profile;
}

function rankedHistoryPlayers(match: unknown): RankedHistoryPlayer[] {
  const wrappedPlayers = readField(match, "players");
  if (!Array.isArray(wrappedPlayers)) return [];

  return wrappedPlayers.flatMap((wrappedPlayer) => {
    const wrapper = asRecord(wrappedPlayer);
    if (!wrapper) return [];
    const player = Object.values(wrapper).map(asRecord).find(Boolean);
    if (!player) return [];

    const infoAttributes = readField(player, "info_attributes");
    const nameValue = firstDefined(
      readField(player, "name"),
      readField(infoAttributes, "player_legacy_toon_name")
    );
    const name = typeof nameValue === "string" ? nameValue : "Unknown player";
    const gameResult = readField(player, "game_result");
    const playerResult = readField(gameResult, name);
    const race = firstDefined(
      readField(readField(playerResult, "attributes"), "race"),
      readField(infoAttributes, "race")
    );
    const result = readField(playerResult, "result");

    return [{
      name,
      race: typeof race === "string" ? race : undefined,
      result: typeof result === "string" ? result : undefined,
    }];
  });
}

export function extractRankedHistoryMatches(response: unknown): RankedHistoryMatch[] {
  if (!Array.isArray(response)) return [];

  return response.flatMap((wrappedMatch) => {
    const wrapper = asRecord(wrappedMatch);
    if (!wrapper) return [];

    return Object.entries(wrapper).flatMap(([matchId, matchValue]) => {
      const match = asRecord(matchValue);
      if (!match) return [];
      const wrappedPlayers = readField(match, "players");
      const firstPlayerWrapper = Array.isArray(wrappedPlayers)
        ? asRecord(wrappedPlayers[0])
        : null;
      const firstPlayer = firstPlayerWrapper
        ? Object.values(firstPlayerWrapper).map(asRecord).find(Boolean)
        : null;
      const gameInfo = readField(firstPlayer, "game_info");
      const gameAttributes = readField(gameInfo, "attributes");
      const mapTitle = readField(gameAttributes, "map_name");

      return [{
        matchId,
        mapTitle: typeof mapTitle === "string" ? mapTitle : undefined,
        players: rankedHistoryPlayers(match),
        raw: matchValue,
      }];
    });
  });
}

export async function getRankedHistory(
  toon: string,
  gateway: GatewayId,
  season: number,
  offset: number,
  limit: number
): Promise<RankedHistoryMatch[]> {
  const response = await scrFetch(
    `/web-api/v1/matchmaker-gameinfo-by-toon/${encodeURIComponent(toon)}/${gateway}/1/${season}` +
      `?offset=${offset}&limit=${limit}`
  );
  if (!Array.isArray(response)) {
    throw new StarCraftApiError(
      "api-request-failed",
      "SC:R returned an unrecognized ranked-history response instead of a match list."
    );
  }
  return extractRankedHistoryMatches(response);
}

function firstDefined(...values: unknown[]): unknown {
  return values.find((value) => value !== undefined);
}

function validProfileTimestamp(value: unknown): number | undefined {
  const normalized =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())
        ? Number(value)
        : undefined;
  return normalized !== undefined && Number.isSafeInteger(normalized) && normalized > 0 && normalized !== 0xffffffff
    ? normalized
    : undefined;
}

function validateReplayUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ReplayUnavailableError("Download unavailable: SC:R returned an invalid replay URL");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ReplayUnavailableError(
      "Download unavailable: SC:R returned a replay URL with an unsupported protocol"
    );
  }

  if (url.username || url.password || isBlockedReplayHost(url.hostname)) {
    throw new ReplayUnavailableError("Download unavailable: SC:R returned an unsafe replay URL");
  }

  return url;
}

export function isBlockedReplayHost(value: string): boolean {
  const hostname = value.toLowerCase().replace(/^\[|\]$/g, "");
  if (["localhost", "localhost.localdomain", "::", "::1", "0.0.0.0"].includes(hostname)) return true;
  // Only IPv6 literals contain a colon; DNS names such as fcdn.example must not match the ULA/link-local prefixes.
  if (hostname.includes(":") && /^(f[cd][0-9a-f]{0,2}:|fe[89ab][0-9a-f]?:)/.test(hostname)) return true;
  const mappedIpv4 = hostname.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  // URL parsing rewrites [::ffff:127.0.0.1] to [::ffff:7f00:1]; decode that form back to dotted octets.
  const mappedHex = hostname.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  const hexOctets = mappedHex ? [parseInt(mappedHex[1], 16) >> 8, parseInt(mappedHex[1], 16) & 255, parseInt(mappedHex[2], 16) >> 8, parseInt(mappedHex[2], 16) & 255].join(".") : undefined;
  const ipv4 = mappedIpv4?.[1] ?? hexOctets ?? hostname;
  const octets = ipv4.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second] = octets;
  return first === 0 || first === 10 || first === 127 || first === 100 && second >= 64 && second <= 127 || first === 169 && second === 254 || first === 172 && second >= 16 && second <= 31 || first === 192 && second === 168;
}

/** The uploads of one ladder match: when it was played and where its replay is. StarCraft deletes them after 30 days. */
export async function getRankedMatchUploads(matchId: string): Promise<Array<{ createTime?: number; url?: string; md5?: string }>> {
  const response = await scrFetch(`/web-api/v1/matchmaker-gameinfo-playerinfo/${encodeURIComponent(matchId)}`);
  return extractReplayUploads(response);
}

/** When each replay record was played, and where its file is. */
export function extractReplayUploads(response: unknown): Array<{ createTime?: number; url?: string; md5?: string }> {
  return findReplayRecords(response).map((replay) => {
    const attributes = readField(replay, "attributes");
    const value = (field: string) => firstDefined(readField(attributes, field), readField(replay, field));
    const url = value("url"), md5 = value("md5");
    return {
      createTime: validProfileTimestamp(value("create_time")),
      url: typeof url === "string" ? url : undefined,
      md5: typeof md5 === "string" ? md5 : undefined,
    };
  });
}

/** The bytes of an upload from getRankedMatchUploads, kept in memory only. */
export async function fetchRankedMatchUpload(url: string, md5?: string): Promise<Uint8Array> {
  return new Uint8Array(await (await transferReplay(url, md5, validateReplayUrl)).arrayBuffer());
}
