// What the scout card needs from one ladder replay: how long it was and who played. Only the replay's header is read, never
// what the players did, so the app knows nothing about anyone's builds.
import { readScrepJson } from "../replays/screp.js";

const FRAME_SECONDS = 0.042;
export type RaceLetter = "P" | "T" | "Z";
export type ReplayFacts = { seconds: number; /** Their names. */ players: string[] };

type ScrepReplay = { Header?: { Frames?: number; Players?: Array<{ Name?: string; Race?: { Name?: string }; Type?: { Name?: string }; Observer?: boolean }> } };

export const raceLetter = (race: unknown): RaceLetter | null => ({ protoss: "P", terran: "T", zerg: "Z" } as Record<string, RaceLetter>)[String(race ?? "").toLowerCase()] ?? null;

/** The facts in SCREP's report; null when it is not a game between two players. */
export function factsFromScrep(value: unknown): ReplayFacts | null {
  const { Header } = (value ?? {}) as ScrepReplay, frames = Header?.Frames;
  const players = (Header?.Players ?? []).filter((p) => !p.Observer && p.Type?.Name === "Human" && raceLetter(p.Race?.Name));
  if (players.length !== 2 || !Number.isFinite(frames)) return null;
  return { seconds: Math.round(frames! * FRAME_SECONDS), players: players.map((p) => String(p.Name ?? "").trim()) };
}

/** Reads one replay at low priority; null when it is not a two-player game. Throws when it cannot be read. */
export async function readReplayFacts(bytes: Uint8Array): Promise<ReplayFacts | null> {
  const json = await readScrepJson(bytes);
  if (json === null) throw new Error("SCREP is not available.");
  return factsFromScrep(json);
}
