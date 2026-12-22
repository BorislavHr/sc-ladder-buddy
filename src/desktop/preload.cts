import { contextBridge, ipcRenderer } from "electron";

// The page gets these few calls and nothing else of Electron or Node.
contextBridge.exposeInMainWorld("buddy", {
  getState: () => ipcRenderer.invoke("buddy:get-state"),
  onState: (listener: (state: unknown) => void) => { ipcRenderer.on("buddy:state", (_event, state: unknown) => listener(state)); },
  setTracking: (on: boolean) => ipcRenderer.invoke("buddy:set-tracking", on),
  thisIsMe: (player: unknown) => ipcRenderer.invoke("buddy:this-is-me", player),
  notMe: (player: unknown) => ipcRenderer.invoke("buddy:not-me", player),
  knownPlayers: (command: string, value?: unknown) => ipcRenderer.invoke("buddy:known-players", command, value),
  setupInfo: () => ipcRenderer.invoke("buddy:setup-info"),
  finishSetup: (answer: unknown) => ipcRenderer.invoke("buddy:finish-setup", answer),
  skipSetup: () => ipcRenderer.invoke("buddy:skip-setup"),
  mapPicture: (hash: string) => ipcRenderer.invoke("buddy:map-picture", hash),
  /** on: true or false, or the size for textSize. */
  setOption: (name: string, on: unknown) => ipcRenderer.invoke("buddy:set-option", name, on),
  version: () => ipcRenderer.invoke("buddy:version"),
  openReleases: () => ipcRenderer.invoke("buddy:open-releases"),
  repairCache: () => ipcRenderer.invoke("buddy:repair-cache"),
  /** "open", "open-replay" (the game on the card) or "get" (its download page). */
  repalyzer: (command: string) => ipcRenderer.invoke("buddy:repalyzer", command),
  onPlayersChanged: (listener: () => void) => { ipcRenderer.on("buddy:players-changed", () => listener()); },
});
