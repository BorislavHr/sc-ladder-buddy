// The main window's size, place and maximized state, saved when it closes and restored at the next start.

export type WindowState = { x: number; y: number; width: number; height: number; maximized?: boolean };
type Area = { x: number; y: number; width: number; height: number };

export const DEFAULT_WINDOW = { width: 1040, height: 900 };
export const MIN_WINDOW = { width: 480, height: 420 };
/** How much of the title bar must be on a screen for a saved place to be used: enough to grab and move the window. */
const GRAB = { width: 120, height: 40 };

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * The saved window state to open with, or null for the default centred window. A saved place is only used when the
 * window's title bar is on one of `workAreas` (a monitor that was unplugged, or a lower resolution, would leave the window
 * out of reach). The size is limited to the screen it opens on and never below the window's minimum.
 */
export function restoredWindowState(saved: unknown, workAreas: Area[]): WindowState | null {
  if (!saved || typeof saved !== "object") return null;
  const value = saved as Partial<WindowState>;
  if (![value.x, value.y, value.width, value.height].every(finite)) return null;
  const area = workAreas.find((item) =>
    value.x! + value.width! - GRAB.width >= item.x && value.x! + GRAB.width <= item.x + item.width &&
    value.y! >= item.y && value.y! + GRAB.height <= item.y + item.height);
  if (!area) return null;
  const width = Math.round(Math.min(Math.max(value.width!, MIN_WINDOW.width), Math.max(area.width, MIN_WINDOW.width)));
  const height = Math.round(Math.min(Math.max(value.height!, MIN_WINDOW.height), Math.max(area.height, MIN_WINDOW.height)));
  return { x: Math.round(value.x!), y: Math.round(value.y!), width, height, maximized: value.maximized === true };
}
