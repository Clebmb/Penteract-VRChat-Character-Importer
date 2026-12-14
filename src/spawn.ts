/**
 * Penteract VRChat Character Importer — VC09: the avatar as a spawn entry, an NPC and a ragdoll.
 *
 * A placed avatar is a prefab like any other, so this module describes the three ways a person uses it:
 *
 * 1. **The spawn entry.** One row in the spawn menu's prefab tab, with the avatar's own name, its true height and a
 *    picture when one was drawn. A row that has no picture says so, and never draws a blank frame.
 * 2. **The NPC.** Standing where it was placed, facing the way it was placed, with its feet on the floor: the entry's
 *    own height sets the position, so it neither sinks nor floats.
 * 3. **The ragdoll.** A body whose half extents are the avatar's own bounds and whose mass comes from its height, stepped
 *    with damping and a hard floor: it falls, it settles, and it stops instead of jittering. A body that comes to rest
 *    keeps its true size; nothing here scales it.
 *
 * The avatar's own materials travel with the entry by name, because the prefab keeps them; this module never re-colours.
 */
import type { SpawnTab } from "../../../src/editor/editor";

export interface AvatarSpawnSource {
  /** The local prefab the avatar was drawn as. */
  readonly prefabId: string;
  readonly name: string;
  /** The height the model is drawn at, in metres, from its own bounds. */
  readonly heightMetres: number;
  /** Width, height and depth in metres, from the model's own bounds. */
  readonly size: readonly [number, number, number];
  /** The material names the avatar carries, kept as they are. */
  readonly materials?: readonly string[];
  /** A drawn picture for the row, or `null` when none could be drawn. */
  readonly picture?: string | null;
}

export interface AvatarSpawnEntry {
  readonly id: string;
  readonly label: string;
  readonly prefabId: string;
  readonly tab: SpawnTab;
  readonly heightMetres: number;
  readonly size: readonly [number, number, number];
  readonly materials: readonly string[];
  readonly picture: string | null;
  /** One sentence for the row: the height, and why there is no picture when there is none. */
  readonly sentence: string;
}

const slug = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "avatar";

/** The row this avatar adds to the spawn menu. */
export function spawnEntryFor(source: AvatarSpawnSource): AvatarSpawnEntry {
  const height = Number.isFinite(source.heightMetres) ? source.heightMetres : 0;
  const picture = source.picture ?? null;
  return {
    id: `vrchat.character-importer:avatar/${slug(source.name)}`,
    label: source.name || "Avatar",
    prefabId: source.prefabId,
    tab: "prefabs",
    heightMetres: height,
    size: source.size,
    materials: source.materials ?? [],
    picture,
    sentence: picture
      ? `${source.name || "Avatar"}, ${height.toFixed(2)} m tall.`
      : `${source.name || "Avatar"}, ${height.toFixed(2)} m tall; no picture, because this build draws no preview of a placed body.`,
  };
}

export interface NpcSpawn {
  readonly prefabId: string;
  /** Feet on the floor: the centre is half the height above the ground. */
  readonly position: readonly [number, number, number];
  /** The yaw the avatar was placed with, in degrees, kept exactly. */
  readonly yaw: number;
  readonly heightMetres: number;
  readonly sentence: string;
}

/** The NPC placement: standing where it was placed, facing the same way, feet on the ground. */
export function npcSpawnFor(entry: AvatarSpawnEntry, at: { readonly x: number; readonly z: number; readonly groundY?: number; readonly yaw?: number }): NpcSpawn {
  const ground = at.groundY ?? 0;
  const centre = ground + entry.heightMetres / 2;
  return {
    prefabId: entry.prefabId,
    position: [at.x, centre, at.z],
    yaw: at.yaw ?? 0,
    heightMetres: entry.heightMetres,
    sentence: `${entry.label} stands at ${centre.toFixed(2)} m, which puts its feet on ${ground.toFixed(2)} m.`,
  };
}

export interface RagdollBody {
  readonly prefabId: string;
  /** Half the avatar's own bounds, in metres. The body keeps its true size. */
  readonly halfExtents: readonly [number, number, number];
  readonly massKg: number;
  readonly linearDamping: number;
  readonly angularDamping: number;
  /** Below this speed, against the floor, the body is at rest. */
  readonly restSpeed: number;
}

export interface RagdollState {
  readonly y: number;
  readonly vy: number;
  readonly asleep: boolean;
}

/**
 * The ragdoll body for an entry.
 *
 * Mass grows with height cubed at a body's density, capped so a large avatar is heavy but not immovable; damping is
 * light enough that a throw carries and strong enough that it settles.
 */
export function ragdollFor(entry: AvatarSpawnEntry, options: { readonly density?: number; readonly maxMassKg?: number } = {}): RagdollBody {
  const density = options.density ?? 985;
  const height = Math.max(0.1, entry.heightMetres);
  const volume = Math.max(0.001, entry.size[0] * height * entry.size[2]);
  const massKg = Math.min(options.maxMassKg ?? 120, Math.max(1, volume * density * 0.35));
  return {
    prefabId: entry.prefabId,
    halfExtents: [entry.size[0] / 2, height / 2, entry.size[2] / 2],
    massKg,
    linearDamping: 0.4,
    angularDamping: 2.5,
    restSpeed: 0.08,
  };
}

/** A ragdoll dropped at `height`, at rest vertically. */
export function dropRagdoll(body: RagdollBody, height: number): RagdollState {
  return { y: Math.max(body.halfExtents[1], height), vy: 0, asleep: false };
}

/** The lowest point a body may reach: its own half height, so its feet touch the floor and never pass through it. */
const floorFor = (body: RagdollBody, groundY = 0): number => groundY + body.halfExtents[1];

/**
 * Step one ragdoll for `dt` seconds.
 *
 * Gravity pulls it down, damping slows it, and the floor stops it at its own half height. When it is against the floor
 * and slower than `restSpeed`, it sleeps and stops being stepped — which is what makes it settle instead of jitter.
 */
export function stepRagdoll(body: RagdollBody, state: RagdollState, dt: number, options: { readonly gravity?: number; readonly groundY?: number } = {}): RagdollState {
  if (state.asleep) return state;
  const gravity = options.gravity ?? -9.81;
  const floor = floorFor(body, options.groundY ?? 0);
  const time = Math.min(1 / 20, Math.max(0, dt));
  let vy = state.vy + gravity * time;
  // Damping is applied as a velocity loss per second, so a throw carries at any frame rate.
  vy *= 1 - Math.min(0.9, body.linearDamping * time);
  let y = state.y + vy * time;
  if (y <= floor) {
    y = floor;
    vy = 0;
    return { y, vy, asleep: true };
  }
  const asleep = Math.abs(vy) <= body.restSpeed && y <= floor + 1e-4;
  return { y, vy, asleep };
}

/** Run a ragdoll until it rests or `seconds` pass, and answer where it came to rest. */
export function settleRagdoll(
  body: RagdollBody,
  start: RagdollState,
  options: { readonly seconds?: number; readonly dt?: number; readonly gravity?: number; readonly groundY?: number } = {},
): { readonly state: RagdollState; readonly seconds: number; readonly steps: number } {
  const dt = options.dt ?? 1 / 60;
  const limit = options.seconds ?? 10;
  let state = start;
  let steps = 0;
  const maxSteps = Math.ceil(limit / dt);
  while (!state.asleep && steps < maxSteps) {
    state = stepRagdoll(body, state, dt, { gravity: options.gravity, groundY: options.groundY });
    steps += 1;
  }
  return { state, seconds: steps * dt, steps };
}
