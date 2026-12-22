// Runs the built app with a hidden window against the stand-in StarCraft (scripts/demo.mjs --check) and walks through a
// game: the first start's question, waiting, two unknown players, This is me, the full card, Known Players, narrow window, tracking off, closing.
// Pictures go to .tmp/ui.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, ".."), pictures = path.join(root, ".tmp", "ui");
const errors = [];
const run = (code) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code);
const text = () => run("document.body.innerText");
async function until(what, test, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${what}\n${await text()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const shows = (...parts) => until(parts.join(" + "), async () => { const t = await text(); return parts.every((part) => t.includes(part)); });
const press = (label) => run(`(() => { const b = [...document.querySelectorAll("button")].filter((b) => b.textContent === ${JSON.stringify(label)}); if (!b.length) throw new Error("no button ${label}"); b[0].click(); })()`);
const fill = (selector, value) => run(`(() => { const field = document.querySelector(${JSON.stringify(selector)}); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event("input")); })()`);
const isOpen = () => run("document.getElementById('knownPlayersDialog').open");
const fits = () => run("[document.documentElement, ...document.querySelectorAll('.workspace, .panel, .live-body, .live-card, .header-actions, .brand, .kp-body, .kp-panel, .kp-detail, .kp-side, .kp-list, .dialog-header, .app-header')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => `${e.className || e.tagName} ${e.scrollWidth} > ${e.clientWidth}`)");
async function picture(name) {
  await new Promise((resolve) => setTimeout(resolve, 250));
  // A hidden window hands out its last frame first and only then draws a new one.
  await BrowserWindow.getAllWindows()[0].webContents.capturePage();
  await new Promise((resolve) => setTimeout(resolve, 250));
  fs.writeFileSync(path.join(pictures, `${name}.png`), (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG());
}

async function check() {
  fs.mkdirSync(pictures, { recursive: true });
  await import(pathToFileURL(path.join(root, "dist/desktop/main.js")).href);
  await app.whenReady();
  await until("the window", () => BrowserWindow.getAllWindows().length === 1);
  const window = BrowserWindow.getAllWindows()[0];
  window.webContents.on("console-message", (details) => { if (details.level === "error" || details.level === "warning") errors.push(details.message); });
  await until("the page", async () => !window.webContents.isLoading() && (await run("document.getElementById('lead').textContent.length > 0")));
  await shows("Waiting for your next ladder game", "Connected");

  // The first start asks who you are. Nothing to find yet; put off, the question stays at hand.
  await shows("Who are you?", "Open the ranked matchmaking screen.");
  await picture("14-first-start");
  assert.deepEqual(await fits(), []);
  await fill("#setupName", "IlIlIl");
  await run("document.getElementById('setupAdd').click()");
  await shows('"IlIlIl" is a barcode');
  await press("Later");
  await shows("The app does not know yet which player is you.", "Set up");
  const fonts = await run("document.fonts.ready.then(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replaceAll('\"', '')))");
  assert.ok(fonts.includes("Inter Embedded") && fonts.includes("IMD Grotesk Embedded") && fonts.includes("BOH Handwritten Embedded"), `fonts loaded: ${fonts}`);
  // The Repalyzer is not on this PC (a test never sees the real one): the button says where to get it.
  await shows("Works best together with the Repalyzer, which helps you learn more about your own games.");
  await press("Get the Repalyzer");
  await shows("starkraftika.com/repalyzer", "Open the download page");
  await picture("19-get-repalyzer");
  await run("document.getElementById('closeRepalyzer').click()");
  await picture("1-waiting");

  // Beeps are counted, not heard: a tone is two oscillators.
  await run("window.tones = 0; { const make = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.tones += 1; return make.call(this); }; } void 0");
  const beeps = async () => (await run("window.tones")) / 2;
  await run("document.getElementById('settingsButton').click()");
  await shows("Beep when the opponent is ready", "Open when StarCraft starts", "Work with the Repalyzer");
  assert.deepEqual(await run("[document.getElementById('optionSound').checked, document.getElementById('optionOpen').checked]"), [true, false]);
  await press("Play");
  assert.equal(await beeps(), 1);
  await picture("18-settings");
  // The text size: the choice, the keys, and back.
  const zoom = () => window.webContents.getZoomFactor().toFixed(2);
  const choose = (value) => run(`(() => { const s = document.getElementById("optionText"); s.value = "${value}"; s.dispatchEvent(new Event("change")); })()`);
  const key = (keyCode) => window.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers: ["control"] });
  await choose(130);
  await until("larger text", async () => zoom() === "1.30");
  key("="); await until("Ctrl and +", async () => zoom() === "1.50" && (await run("document.getElementById('optionText').value")) === "150");
  key("="); key("-"); await until("Ctrl and -", async () => zoom() === "1.30");
  key("0"); await until("Ctrl and 0", async () => zoom() === "1.00");
  await run("document.getElementById('closeSettings').click()");

  // The repair is always at hand; its message is checked in buddy.test.ts, as it depends on whether StarCraft runs here.
  await run("document.getElementById('helpButton').click()");
  await shows("Games not showing up?", "Repair cache", `SC Ladder buddy ${require("../package.json").version}`, "See all versions");
  await picture("13-help");
  await run("document.getElementById('closeHelp').click()");

  process.send("load-game");
  await shows("Players: YourID vs xSpeedlingx", "Which player is you?");
  await picture("2-who-is-you");
  assert.equal(await beeps(), 1, "nobody is the opponent yet");
  await press("This is me");
  await shows("Opponent: xSpeedlingx", "You: YourID (Europe)", "South Korea", "ZvP on Radeon 1.2");
  await shows("Often dodges ZvZ", "Games they played out");
  // A press that an update falls into still counts.
  const spot = await run("(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add to Known Players'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()");
  const mouse = (type) => window.webContents.sendInputEvent({ type, ...spot, button: "left", clickCount: 1 });
  const now = await run("window.buddy.getState()");
  mouse("mouseDown");
  for (const read of [1, 2]) window.webContents.send("buddy:state", { ...now, scout: { ...now.scout, state: "replays", progress: { read, left: 9 } } });
  await shows("Reading replays: 2 read, 9 to go");
  mouse("mouseUp");
  await shows("Who is this?");
  await press("Cancel");
  // What could not be read is said, not shown as none.
  const incomplete = () => window.webContents.send("buddy:state", { ...now, scout: { ...now.scout, state: "done", dodge: null, missing: { history: 2, replays: 7 }} });
  // Sent again and again: the app's own state comes in between.
  const held = setInterval(incomplete, 50);
  await shows("These numbers are incomplete: 2 pages of their history and 7 replays could not be read.", "their replays could not be read");
  window.setContentSize(1040, 1100);
  await picture("17-incomplete");
  window.setContentSize(1040, 840);
  clearInterval(held);
  window.webContents.send("buddy:state", now);
  assert.equal(await beeps(), 2, "the opponent is ready");
  await until("the finished card", async () => !(await text()).includes("Reading"), 40_000);
  await shows("You against them", "Their rank may be lower than their level");
  // Nothing new, nothing touched: the page stays still between updates.
  assert.equal(await run("new Promise((resolve) => { let n = 0; const o = new MutationObserver((list) => { n += list.length; }); o.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); setTimeout(() => { o.disconnect(); resolve(n); }, 4000); })"), 0);
  assert.deepEqual(await run("(() => { const p = document.querySelector('.live-scout .live-map'); return [p.naturalWidth, p.naturalHeight, p.alt]; })()"), [512, 512, "Map: Radeon 1.2"]);
  assert.equal(await run("document.querySelector('.live-id .barcode').textContent"), "IlIlIlIlIl");
  await picture("3-card");
  const height = await run("document.querySelector('.workspace').scrollHeight");
  window.setContentSize(1040, height + 68);
  await picture("4-card-whole");
  window.setContentSize(480, 1200);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await fits(), [], "nothing is cut off in a narrow window");
  await picture("5-narrow");
  assert.equal(await run("document.getElementById('connection').title"), "Connected");
  await choose(150);
  await until("the largest text", async () => zoom() === "1.50");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await fits(), [], "nor with the largest text");
  await picture("23-narrow-largest");
  window.setContentSize(1040, 1200);
  await picture("24-largest");
  await choose(100);
  await until("the usual text", async () => zoom() === "1.00");
  window.setContentSize(1040, 840);

  // The game is over and its replay is there.
  const ended = setInterval(() => window.webContents.send("buddy:state", { ...now, over: true, replaySaved: true, newLists: true }), 50);
  await shows("LAST GAME", "Last opponent: xSpeedlingx", "Played at", "The game is over and its replay is saved.");
  assert.ok(await run("document.getElementById('knownPlayersButton').classList.contains('has-news')"));
  await press("Open in Repalyzer");
  await shows("It was not found on this PC.");
  await run("document.getElementById('closeRepalyzer').click()");
  await run("document.querySelector('.workspace').scrollTop = 0");
  await picture("20-game-over");
  clearInterval(ended);
  window.webContents.send("buddy:state", now);

  // The opponent becomes a Known Player, from their card.
  await press("Add to Known Players");
  await shows("Who is this?", "IDs to add from this Battle.net account: xSpeedlingx, OverpoolOnly, mutaONmuta");
  assert.ok(!(await run("document.querySelector('.kp-ids').textContent")).includes("IlIl"), "barcodes are left out");
  await picture("6-who-is-this");
  await press("New player from this ID");
  await fill(".kp-form textarea", "Goes mutalisk every game.");
  await picture("7-new-player");
  await press("Save player");
  await shows("All changes saved", "Saved xSpeedlingx.");
  await press("Close");
  await shows("Known Player: xSpeedlingx", "Goes mutalisk every game.");
  assert.ok(!(await text()).includes("Add to Known Players"));
  await picture("8-known-opponent");

  // An ID that is typed but not added counts as a change; one that someone else has is said, and moves when you say so.
  await run("document.getElementById('knownPlayersButton').click()");
  await press("New player");
  await fill(".kp-form input", "Speedy");
  await fill("input[aria-label='Add an ID']", "LurkerEgg");
  await shows("Unsaved changes");
  await press("Save player");
  await shows("Move this ID to Speedy?", '"LurkerEgg" is an ID of xSpeedlingx.');
  await picture("25-move-id");
  await press("Leave it with both");
  await shows("Saved Speedy.", '"LurkerEgg" is also an ID of xSpeedlingx. While two players have the same ID, it recognizes neither of them.');
  await picture("26-shared-id");
  await run("document.querySelector('.kp-namechip-remove').click()");
  await press("Save player");
  await shows("No IDs yet.", "All changes saved");
  await fill("input[aria-label='Add an ID']", "LurkerEgg");
  await press("Save player");
  await shows("Move this ID to Speedy?");
  await press("Move to Speedy");
  await until("the ID to move", () => run("window.buddy.knownPlayers('read').then((s) => { const has = (n) => s.players.find((p) => p.nickname === n).names.includes('LurkerEgg'); return has('Speedy') && !has('xSpeedlingx'); })"));
  await shows("All changes saved");
  await press("Close");

  // The whole list, and This is me there.
  await run("document.getElementById('knownPlayersButton').click()");
  await shows("Korean", "Foreigner", "Ungrouped");
  await fill(".kp-search", "flash");
  await picture("9-known-players");
  await run("document.getElementById('kpTab-lists').click()");
  await shows("Provided lists", "Korean progamers", "Custom groups", "Backup", "No player list of it was found");
  await fill("input[aria-label='New group name']", "Rivals");
  await press("Add group");
  await until("the group", () => run("[...document.querySelectorAll(\"input[aria-label='Group name']\")].some((i) => i.value === 'Rivals')"));
  // The Repalyzer's list, as its file: taken over, then kept the same both ways.
  const theirs = path.join(process.env.SC_LADDER_BUDDY_DATA_DIR, "Repalyzer", "known-players.json");
  const theirNames = () => JSON.parse(fs.readFileSync(theirs, "utf8")).players.map((p) => p.nickname);
  const friend = (nickname, n) => ({ id: `user:${n}`, nickname, group: null, note: "", names: [`${nickname}ID`], createdAt: n, updatedAt: n });
  const lists = () => run("document.getElementById('kpTab-lists').click()");
  fs.mkdirSync(path.dirname(theirs), { recursive: true });
  fs.writeFileSync(theirs, JSON.stringify({ schemaVersion: 1, initialized: true, groups: [], players: [friend("Zelda", 1)] }));
  await press("Close");
  await run("document.getElementById('knownPlayersButton').click()");
  await lists();
  await press("Get players from the Repalyzer");
  await shows("1 player added here.");
  assert.deepEqual(theirNames(), ["Zelda"], "only taken from");
  await run("document.querySelector('.kp-sync').scrollIntoView({ block: 'center' })");
  await picture("21-repalyzer-list");
  await run("document.querySelector('.kp-sync input').click()");
  await shows("Both apps now have the same", "Both lists are the same.");
  assert.ok(theirNames().length > 300 && theirNames().includes("xSpeedlingx"));
  const changed = JSON.parse(fs.readFileSync(theirs, "utf8"));
  changed.players = [...changed.players.filter((p) => p.nickname !== "Zelda"), friend("Yoshi", 2)];
  fs.writeFileSync(theirs, JSON.stringify(changed));
  const here = async () => (await run("window.buddy.knownPlayers('read').then((s) => s.players.map((p) => p.nickname))"));
  await until("the change made in the Repalyzer", async () => { const names = await here(); return names.includes("Yoshi") && !names.includes("Zelda"); });
  await run("document.querySelector('.kp-sync').scrollIntoView({ block: 'center' })");
  await picture("22-lists-same");
  // A player that is open here changes there: the new details show, and saving an edit of the note keeps the new ID.
  const inTheirs = (change) => { const list = JSON.parse(fs.readFileSync(theirs, "utf8")), one = list.players.find((p) => p.nickname === "Yoshi"); if (change) { change(one); one.updatedAt = Date.now(); fs.writeFileSync(theirs, JSON.stringify(list)); } return one; };
  const chips = () => run("[...document.querySelectorAll('.kp-namechip-text')].map((e) => e.textContent).join()");
  await run("window.knownPlayers.edit('user:2')");
  await shows("YoshiID", "All changes saved");
  await run("document.activeElement.blur()");
  inTheirs((one) => one.names.push("SecondID"));
  await until("the new ID", async () => (await chips()) === "YoshiID,SecondID");
  await shows("All changes saved");
  await run("document.querySelector('.kp-form textarea').focus()");
  await fill(".kp-form textarea", "typed here");
  inTheirs((one) => { one.names.push("ThirdID"); one.nickname = "Yoshi"; });
  await until("the third ID in the list here", () => run("window.buddy.knownPlayers('read').then((s) => s.players.some((p) => p.names.includes('ThirdID')))"));
  assert.equal(await run("document.querySelector('.kp-form textarea').value"), "typed here", "not redrawn while you type");
  await press("Save player");
  await shows("Saved Yoshi.", "All changes saved");
  await until("the note in the Repalyzer", () => inTheirs().note === "typed here");
  assert.deepEqual([...inTheirs().names].sort(), ["SecondID", "ThirdID", "YoshiID"]);
  await lists();
  await run("document.querySelector('.kp-sync input').click()");
  await shows("Send players to the Repalyzer");
  await picture("10-lists");
  window.setContentSize(480, 900);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await fits(), []);
  await picture("11-lists-narrow");
  await run("document.getElementById('kpTab-players').click()");
  await run("document.querySelector('.kp-row').click()");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await fits(), []);
  await picture("12-player-narrow");
  window.setContentSize(1040, 840);

  // A game that loads is never behind this window, and what was typed is still there afterwards.
  await fill(".kp-form textarea", "half a note");
  assert.equal(await isOpen(), true);
  process.send("load-game");
  await until("Known Players to step aside", async () => !(await isOpen()));
  await shows("Opponent: xSpeedlingx", "Known Player: xSpeedlingx");
  await run("document.getElementById('knownPlayersButton').click()");
  await shows("Unsaved changes");
  assert.equal(await run("document.querySelector('.kp-form textarea').value"), "half a note");
  // Another player: first the question about what is not saved. The list stays where it was.
  await fill(".kp-search", "");
  await run("document.querySelector('.kp-list').scrollTop = 900");
  await new Promise((resolve) => setTimeout(resolve, 100));
  await run("document.querySelectorAll('.kp-row')[20].click()");
  await shows("Discard your changes?");
  await press("Keep editing");
  await until("the question to go", () => run("!document.querySelector('dialog.confirmation[open]')"));
  assert.equal(await run("document.querySelector('.kp-form textarea').value"), "half a note");
  await run("document.querySelectorAll('.kp-row')[20].click()");
  await shows("Discard your changes?");
  await run("[...document.querySelectorAll('dialog.confirmation button')].find((b) => b.textContent === 'Discard changes').click()");
  await shows("All changes saved");
  assert.deepEqual(await run("[document.querySelector('.kp-form textarea').value, document.querySelector('.kp-list').scrollTop, document.querySelectorAll('.kp-row')[20].getAttribute('aria-current')]"), ["", 900, "true"]);
  await run("document.querySelectorAll('.kp-row')[0].click()");
  await fill(".kp-form textarea", "again");
  await press("Discard changes");
  await press("Close");

  await until("the beep for the second game", async () => (await beeps()) === 3);
  await run("document.getElementById('optionSound').click()");
  await until("the setting", () => run("window.buddy.getState().then((s) => !s.options.sound)"));
  await press("Not me");
  await shows("Which player is you?");
  await run("document.getElementById('tracking').click()");
  await shows("Live tracking is off", "Paused");
  // In the matchmaking screen StarCraft tells who is logged in: the question is then one press.
  process.send("open-matchmaking");
  await press("Set up");
  await shows("You#1234", "YourID Europe", "This is not my account");
  assert.equal(await run("document.getElementById('setupNickname').value"), "YourID");
  await picture("15-found-you");
  window.setContentSize(480, 900);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await fits(), []);
  assert.ok(await run("(() => { const d = document.getElementById('setupDialog'); return d.scrollWidth <= d.clientWidth; })()"));
  await picture("16-found-you-narrow");
  window.setContentSize(1040, 840);
  await run("document.querySelector('#setupForm button[type=submit]').click()");
  await shows("You are YourID.");
  await run("document.getElementById('tracking').click()");
  await shows("Opponent: xSpeedlingx", "You: YourID (Europe)", "Connected");
  assert.deepEqual(errors, []);

  assert.equal(await beeps(), 3, "once per game");

  // A page that crashes comes back by itself, with the game.
  const back = new Promise((resolve) => window.webContents.once("did-finish-load", resolve));
  window.webContents.forcefullyCrashRenderer();
  await back;
  await shows("Opponent: xSpeedlingx", "You: YourID (Europe)");

  // Closing the window ends the app, and the next start opens it in the same place.
  const bounds = window.getNormalBounds(), closed = new Promise((resolve) => window.once("closed", resolve));
  window.close();
  await closed;
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.SC_LADDER_BUDDY_DATA_DIR, "settings.json"), "utf8"));
  assert.deepEqual(saved.window, { ...bounds, maximized: false });
}
check().then(() => { console.log(`Window check passed. Pictures: ${pictures}`); app.quit(); }, (error) => { console.error(error); app.exit(1); });
