// The desktop app: one window that shows the state of the Buddy (src/buddy.ts). There is no server: the page is loaded
// from disk and talks to this process through preload.cts. The window never takes focus by itself while you play. With
// "Open when StarCraft starts" the app stays beside the clock without a window, and starts with Windows (--background).
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell, Tray } from "electron";
import { Buddy, type PlayerRef, type SetupAnswer } from "../buddy.js";
import { KnownPlayers } from "../known-players/known-players.js";
import { LiveService } from "../live/live-service.js";
import { LadderMaps, ladderMapFolders } from "../live/map-title.js";
import { readReplayFacts } from "../live/replay-facts.js";
import { ScoutService } from "../live/scout-service.js";
import { ScoutStore } from "../live/scout-store.js";
import { REPALYZER_PAGE, RepalyzerApp } from "../repalyzer/app.js";
import { BarcodeNotes } from "../repalyzer/barcode-notes.js";
import { RepalyzerLists } from "../repalyzer/lists.js";
import { SavedReplays } from "../repalyzer/saved-replay.js";
import { SettingsFile, TEXT_SIZES } from "../settings.js";
import { fetchRankedMatchUpload, getFullProfile, getGatewayStatus, getLastSuccessfulStarCraftPort, getRankedHistory, getRankedMatchUploads, isStarCraftRunning, type GatewayId } from "../starcraft/api.js";
import { configureLogging, logDesktopError } from "./logging.js";
import { StarCraftWatch } from "./starcraft-watch.js";
import { DEFAULT_WINDOW, MIN_WINDOW, restoredWindowState } from "./window-state.js";

const NAME = "SC Ladder buddy", RELEASES_PAGE = "https://github.com/BorislavHr/sc-ladder-buddy/releases";
const PAGE_ERROR_LIMIT = 50;
/** A page that crashed is loaded again, but not over and over: this many times, with this long between two counting as a new start. */
const RELOAD_LIMIT = 3, RELOAD_RESET_MS = 60_000, RELOAD_PAUSE_MS = 500;
/** How often the player lists of both apps are compared; nothing is read while neither file changed. */
const SYNC_MS = 2_000;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

app.setName(NAME);
// SC_LADDER_BUDDY_DATA_DIR gives tests and the demo their own folder, and with it their own single-instance lock.
const dataFolder = process.env.SC_LADDER_BUDDY_DATA_DIR ? path.resolve(process.env.SC_LADDER_BUDDY_DATA_DIR)
  : path.join(process.env.LOCALAPPDATA ?? app.getPath("appData"), NAME);
app.setPath("userData", dataFolder);
/** The Repalyzer's data folder. Tests and the demo never get the real one. */
const repalyzerFolder = process.env.SC_LADDER_BUDDY_DATA_DIR ? path.join(dataFolder, "Repalyzer") : path.join(path.dirname(dataFolder), "Repalyzer");

let mainWindow: BrowserWindow | undefined;
let buddy: Buddy | undefined;
let store: ScoutStore | null = null;
let tray: Tray | null = null;

function createBuddy(settings: SettingsFile, known: KnownPlayers): Buddy {
  // Without the file the scout still works; it only starts from nothing for a rematch.
  try { store = new ScoutStore(path.join(dataFolder, "scouted-games.sqlite")); } catch (error) { logDesktopError("Scouted games will not be kept:", error); }
  const maps = new LadderMaps(ladderMapFolders(app.getPath("documents")));
  return new Buddy({
    live: new LiveService({
      fetchProfile: (name, gateway) => getFullProfile(name, gateway as GatewayId),
      currentPort: getLastSuccessfulStarCraftPort,
      isStarCraftRunning,
    }),
    scouts: new ScoutService({
      history: (toon, gateway, season, offset, limit) => getRankedHistory(toon, gateway as GatewayId, season, offset, limit),
      uploads: getRankedMatchUploads,
      download: fetchRankedMatchUpload,
      facts: readReplayFacts,
      mapTitle: (hash) => maps.titleOf(hash),
      store,
    }),
    known,
    settings,
    repalyzer: {
      app: process.env.SC_LADDER_BUDDY_DATA_DIR ? new RepalyzerApp(async () => [process.env.SC_LADDER_BUDDY_REPALYZER ?? ""]) : new RepalyzerApp(),
      replays: new SavedReplays(path.join(app.getPath("documents"), "StarCraft", "Maps", "Replays")),
      barcodes: new BarcodeNotes(path.join(dataFolder, "barcodes.json")),
    },
    checkConnection: getGatewayStatus,
    onState: (state) => { if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isCrashed()) mainWindow.webContents.send("buddy:state", state); },
  });
}

function player(value: unknown): PlayerRef {
  const { name, gateway } = (value ?? {}) as Partial<PlayerRef>;
  if (typeof name !== "string" || typeof gateway !== "number") throw new Error("Not a player.");
  return { name, gateway };
}

function setupAnswer(value: unknown): SetupAnswer {
  const { nickname, account, names } = (value ?? {}) as Partial<SetupAnswer>;
  if (typeof nickname !== "string" || !nickname.trim() || !Array.isArray(account) || !Array.isArray(names)) throw new Error("Enter a nickname.");
  if (!account.length && !names.length) throw new Error("Add at least one ID.");
  return { nickname: nickname.trim().slice(0, 80), account: account.map(player), names: names.map(String) };
}

async function exportKnownPlayers(known: KnownPlayers): Promise<boolean> {
  const text = known.exported();
  const options = { title: "Export Known Players", defaultPath: path.join(app.getPath("documents"), "known-players.json"), filters: [{ name: "JSON", extensions: ["json"] }] };
  const { filePath } = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
  if (filePath) await writeFile(filePath, text, "utf8");
  return Boolean(filePath);
}

/** byItself: opened because StarCraft started, so it must not take focus. onTextSize: larger (1), smaller (-1) or as it was (0). */
function createWindow(settings: SettingsFile, byItself: boolean, onTextSize: (step: number) => void): BrowserWindow {
  const areas = screen.getAllDisplays().map((display) => display.workArea);
  const restored = restoredWindowState(settings.value.window, areas);
  const window = new BrowserWindow({
    ...(restored ? { x: restored.x, y: restored.y, width: restored.width, height: restored.height } : DEFAULT_WINDOW),
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    title: NAME,
    icon: path.join(root, "public", "icon.ico"),
    backgroundColor: "#070c14",
    show: false,
    webPreferences: {
      preload: path.join(root, "dist", "desktop", "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // The card must be drawn when a game loads, also in a window that another one covers.
      backgroundThrottling: false,
      zoomFactor: settings.value.textSize / 100,
      // The beep comes without a click.
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  window.removeMenu();
  // Tests never show the window, so they cannot take focus from a game.
  let maximizeLater = false;
  if (process.env.SC_LADDER_BUDDY_HIDDEN) window.webContents.setAudioMuted(true);
  else window.once("ready-to-show", () => {
    if (!byItself) { if (restored?.maximized) window.maximize(); else window.show(); return; }
    // Maximizing takes the focus on Windows: until you click the window it only fills the screen.
    if (restored?.maximized) {
      maximizeLater = true;
      window.setBounds(screen.getDisplayMatching(restored).workArea);
      window.once("focus", () => { maximizeLater = false; window.setBounds(restored); window.maximize(); });
    }
    window.showInactive();
  });
  window.on("close", () => {
    const { x, y, width, height } = maximizeLater ? restored! : window.getNormalBounds();
    settings.save({ window: { x, y, width, height, maximized: maximizeLater || window.isMaximized() } });
  });
  // The page is local and links nowhere.
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  // Without a menu these keys and Ctrl + mouse wheel do nothing by themselves.
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !input.control || input.alt) return;
    const step = ({ "+": 1, "=": 1, "-": -1, "0": 0 } as Record<string, number>)[input.key];
    if (step === undefined) return;
    event.preventDefault();
    onTextSize(step);
  });
  window.webContents.on("zoom-changed", (_event, direction) => onTextSize(direction === "in" ? 1 : -1));
  // Chromium remembers a zoom of its own for the page; the setting is the one that counts.
  window.webContents.on("did-finish-load", () => window.webContents.setZoomFactor(settings.value.textSize / 100));
  let pageErrors = 0;
  window.webContents.on("console-message", (details) => {
    if (details.level === "error" && ++pageErrors <= PAGE_ERROR_LIMIT) console.error(`Page error: ${details.message} (${path.basename(details.sourceId)}:${details.lineNumber})`);
  });
  const load = () => window.loadFile(path.join(root, "public", "index.html")).catch((error: unknown) => logDesktopError("The page could not be loaded:", error));
  let reloads = 0, crashedAt = 0;
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    if (reason === "clean-exit") return;
    const now = Date.now();
    reloads = now - crashedAt >= RELOAD_RESET_MS ? 1 : reloads + 1;
    crashedAt = now;
    console.error(`The page stopped (${reason})${reloads > RELOAD_LIMIT ? " again and again; it is not loaded again" : "; it is loaded again"}`);
    if (reloads <= RELOAD_LIMIT) setTimeout(() => { if (!window.isDestroyed()) void load(); }, RELOAD_PAUSE_MS);
  });
  void load();
  return window;
}

function launch(): void {
  configureLogging(path.join(dataFolder, "logs"));
  // An error nobody expected goes to the log. Electron would show it in a box over the game, and the next second has a new try.
  process.on("uncaughtException", (error) => logDesktopError("Unexpected error:", error));
  process.on("unhandledRejection", (error) => logDesktopError("Unexpected error:", error));
  const settings = new SettingsFile(path.join(dataFolder, "settings.json"));
  const known = new KnownPlayers(path.join(dataFolder, "known-players.json"), path.join(root, "data"));
  const current = (buddy = createBuddy(settings, known));
  const lists = new RepalyzerLists(known, repalyzerFolder, dataFolder, { get: () => settings.value.knownMe, set: (id) => settings.save({ knownMe: id }) }, settings.value.syncPlayers);
  const syncLists = () => {
    if (!settings.value.repalyzer || !lists.sync()) return;
    current.tick();
    mainWindow?.webContents.send("buddy:players-changed");
  };
  ipcMain.handle("buddy:get-state", () => current.state());
  ipcMain.handle("buddy:set-tracking", (_event, on: unknown) => current.setTracking(on === true));
  ipcMain.handle("buddy:this-is-me", (_event, value: unknown) => current.thisIsMe(player(value)));
  ipcMain.handle("buddy:not-me", (_event, value: unknown) => current.notMe(player(value)));
  ipcMain.handle("buddy:known-players", async (_event, command: unknown, value: unknown) => {
    if (command === "export") return exportKnownPlayers(known);
    let exchange: unknown;
    if (command === "this-is-me") current.setKnownMe(typeof value === "string" ? value : null);
    else if (command === "repalyzer-get") exchange = lists.get();
    else if (command === "repalyzer-send") exchange = lists.send();
    else if (command === "repalyzer-sync") { lists.setSync(value === true); settings.save({ syncPlayers: value === true }); }
    else if (command !== "read") { known.run(String(command), value); if (settings.value.repalyzer) lists.sync(); }
    if (command !== "read") current.tick();
    return { ...known.view(), me: settings.value.knownMe, repalyzer: settings.value.repalyzer ? lists.view() : null, exchange };
  });
  ipcMain.handle("buddy:setup-info", () => current.setupInfo());
  ipcMain.handle("buddy:finish-setup", (_event, value: unknown) => current.finishSetup(setupAnswer(value)));
  ipcMain.handle("buddy:skip-setup", () => current.skipSetup());
  ipcMain.handle("buddy:map-picture", (_event, hash: unknown) => (typeof hash === "string" ? current.mapPicture(hash) : null));
  ipcMain.handle("buddy:repair-cache", () => current.repairCache());
  ipcMain.handle("buddy:repalyzer", (_event, command: unknown) => {
    if (command === "open") return current.openRepalyzer();
    if (command === "open-replay") return current.openReplay();
    if (command === "get") return shell.openExternal(REPALYZER_PAGE);
    throw new Error("Unknown Repalyzer action.");
  });

  const version = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string }).version;
  ipcMain.handle("buddy:version", () => version);
  ipcMain.handle("buddy:open-releases", () => shell.openExternal(RELEASES_PAGE));
  const setTextSize = (size: number) => {
    settings.save({ textSize: size });
    mainWindow?.webContents.setZoomFactor(size / 100);
    current.tick();
  };
  const stepTextSize = (step: number) => {
    const at = TEXT_SIZES.indexOf(settings.value.textSize) + step;
    setTextSize(step ? TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, at))] : 100);
  };

  const open = (byItself = false) => {
    if (!mainWindow) {
      mainWindow = createWindow(settings, byItself, stepTextSize);
      // Without a window nothing is read; only StarCraft is waited for, when that is wanted.
      mainWindow.on("focus", () => current.lookForRepalyzer());
      const syncing = setInterval(syncLists, SYNC_MS);
      mainWindow.on("closed", () => { mainWindow = undefined; clearInterval(syncing); current.stop(); });
      current.start();
      syncLists();
    } else if (!byItself) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  };
  const watch = new StarCraftWatch(isStarCraftRunning, () => open(true));
  const applyBackground = () => {
    const on = settings.value.openWithStarCraft;
    if (!on) { watch.stop(); tray?.destroy(); tray = null; return; }
    if (!tray) {
      tray = new Tray(path.join(root, "public", "icon.ico"));
      tray.setToolTip(`${NAME}: opens when StarCraft starts`);
      tray.setContextMenu(Menu.buildFromTemplate([{ label: `Open ${NAME}`, click: () => open() }, { type: "separator" }, { label: "Quit", click: () => app.quit() }]));
      tray.on("click", () => open());
    }
    watch.start();
  };
  ipcMain.handle("buddy:set-option", (_event, name: unknown, on: unknown) => {
    if (name === "sound") settings.save({ sound: on === true });
    else if (name === "repalyzer") settings.save({ repalyzer: on === true });
    else if (name === "textSize" && TEXT_SIZES.includes(on as number)) setTextSize(on as number);
    else if (name === "openWithStarCraft") {
      startWithWindows(on === true);
      settings.save({ openWithStarCraft: on === true });
      applyBackground();
    } else throw new Error("Unknown option.");
    current.tick();
  });
  app.on("second-instance", (_event, argv) => { if (!argv.includes(BACKGROUND)) open(); });

  applyBackground();
  if (!process.argv.includes(BACKGROUND)) open();
  else if (!settings.value.openWithStarCraft) app.quit();
}

const BACKGROUND = "--background";
/** Only the installed app: when run from the project or a test, there is nothing that Windows could start. */
function startWithWindows(on: boolean): void {
  if (!app.isPackaged || process.env.SC_LADDER_BUDDY_DATA_DIR) return;
  const entry = { path: process.execPath, args: [BACKGROUND] };
  app.setLoginItemSettings({ ...entry, name: NAME, openAtLogin: on });
  // Looked up by name: "openAtLogin" only knows an entry named after the app's model ID.
  const written = app.getLoginItemSettings(entry).launchItems.some((item) => item.name === NAME);
  if (written !== on) throw new Error("Windows did not accept the change to its startup apps.");
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.whenReady().then(launch).catch((error: unknown) => {
    logDesktopError("The app could not start:", error);
    dialog.showErrorBox(`${NAME} could not start`, error instanceof Error ? error.message : String(error));
    app.quit();
  });
  app.on("window-all-closed", () => { if (!tray) app.quit(); });
  app.on("will-quit", () => {
    buddy?.stop();
    try { store?.close(); } catch (error) { logDesktopError("The scouted games could not be closed:", error); }
  });
}
