// npm run demo: the real app against a stand-in StarCraft with made-up players; a "ladder game" loads after a few seconds.
// npm run test:ui: the same with a hidden window, checked by scripts/ui-check.cjs.
import { spawn } from "node:child_process";
import electron from "electron";
import { startFakeStarCraft } from "./fake-starcraft.mjs";

const check = process.argv.includes("--check");
const starcraft = await startFakeStarCraft({ knowsYou: !check });
const env = { ...process.env, ...starcraft.env };
delete env.ELECTRON_RUN_AS_NODE;
if (check) env.SC_LADDER_BUDDY_HIDDEN = "1";
const child = spawn(electron, [check ? "scripts/ui-check.cjs" : "."], { env, stdio: ["inherit", "inherit", "inherit", "ipc"], windowsHide: check });
if (check) child.on("message", (message) => { if (message === "load-game") void starcraft.loadGame(); if (message === "open-matchmaking") starcraft.openMatchmaking(); });
else setTimeout(() => void starcraft.loadGame(), 6_000);
child.on("exit", (code) => { starcraft.stop(); process.exitCode = code ?? 1; });
