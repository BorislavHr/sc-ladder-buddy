import assert from "node:assert/strict";
import test from "node:test";
import { restoredWindowState } from "./window-state.js";

const screen = { x: 0, y: 0, width: 1920, height: 1040 };
const second = { x: 1920, y: 0, width: 2560, height: 1400 };

test("a saved place on a screen is used as it was", () => {
  assert.deepEqual(restoredWindowState({ x: 100, y: 50, width: 1400, height: 900, maximized: true }, [screen]), { x: 100, y: 50, width: 1400, height: 900, maximized: true });
  assert.deepEqual(restoredWindowState({ x: 2100, y: 100, width: 1600, height: 1000 }, [screen, second]), { x: 2100, y: 100, width: 1600, height: 1000, maximized: false });
});

test("a place on a monitor that is gone, or with the title bar off screen, opens the default window", () => {
  assert.equal(restoredWindowState({ x: 2100, y: 100, width: 1600, height: 1000 }, [screen]), null);
  assert.equal(restoredWindowState({ x: 100, y: -30, width: 1200, height: 800 }, [screen]), null);
  assert.equal(restoredWindowState({ x: 1850, y: 100, width: 1200, height: 800 }, [screen]), null);
});

test("the size stays within the screen and the window's minimum", () => {
  assert.deepEqual(restoredWindowState({ x: 0, y: 0, width: 4000, height: 3000 }, [screen]), { x: 0, y: 0, width: 1920, height: 1040, maximized: false });
  assert.deepEqual(restoredWindowState({ x: 10, y: 10, width: 300, height: 200 }, [screen]), { x: 10, y: 10, width: 480, height: 420, maximized: false });
});

test("missing or damaged saved state is ignored", () => {
  for (const saved of [undefined, null, "big", {}, { x: 1, y: 2, width: "wide", height: 3 }, { x: NaN, y: 0, width: 900, height: 700 }]) assert.equal(restoredWindowState(saved, [screen]), null);
});
