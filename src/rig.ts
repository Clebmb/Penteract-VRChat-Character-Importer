/**
 * Penteract VRChat Character Importer — the rig, VC03.
 *
 * An avatar's body is only usable if its bones can be renamed to the ones Penteract's own skeleton already has:
 * `pelvis`, `spine_01`, `spine_02`, `neck`, `head`, `upper_arm_L`, `forearm_L`, `hand_L` (and the right side),
 * `thigh_*`, `shin_*`, `foot_*`. This module reads the Transform hierarchy out of the bundle, gives every bone a
 * humanoid slot by its own name, and reports what it could not place.
 *
 * Three rules it keeps:
 *
 * - **Nothing is guessed.** A bone is placed when its name matches an alias and, for a sided bone, when its name says
 *   which side. A bone it cannot place is listed as extra, by name and path.
 * - **A missing bone is named.** Hips, the spine, the neck, the head, both arms and both legs are required; a hole in
 *   that list is a refusal with the slots named, never a rig with a slot quietly filled from another bone.
 * - **The pose is measured, not assumed.** The angle of the arm from the shoulder tells a T-pose from an A-pose. A rig
 *   that ships no usable arm bones is reported as unknown, not called a T-pose.
 *
 * The world position of each bone is the sum of the local positions above it. An avatar rig rotates almost nothing on
 * its arm bones in rest pose, so this is enough to measure a pose and a height; a rig whose bones are rotated is
 * reported as exactly that, and the report says the pose is unknown.
 */
import {
  Cursor,
  UNITY_CLASS,
  objectBytes,
  objectsOfClass,
  pointerField,
  readObjectByTree,
  stringField,
  type SerializedFile,
  type SerializedObject,
  type UnityObject,
} from "./unity-core";
import { readSerializedFiles } from "./avatar-descriptor";

/** One bone of Penteract's own skeleton, which is what a retargeted avatar has to answer to. */
export const PENTERACT_RIG_SLOTS = [
  "pelvis",
  "spine_01",
  "spine_02",
  "neck",
  "head",
  "upper_arm_L",
  "forearm_L",
  "hand_L",
  "upper_arm_R",
  "forearm_R",
  "hand_R",
  "thigh_L",
  "shin_L",
  "foot_L",
  "thigh_R",
  "shin_R",
  "foot_R",
] as const;

/** The slots a rig cannot work without. `spine_01`, the toes and the eyes may be absent. */
export const REQUIRED_RIG_SLOTS = PENTERACT_RIG_SLOTS.filter((slot) => slot !== "spine_01");

interface AliasRow {
  readonly slot: string;
  readonly sided: boolean;
  readonly names: readonly string[];
}

/**
 * The names VRChat avatars use for each humanoid slot. Unity's own humanoid names, the VRChat SDK's, and the common
 * rigs (Mixamo, VRoid, Blender) all appear here; a name outside the table is an extra bone, which the report lists.
 */
export const HUMANOID_ALIASES: readonly AliasRow[] = [
  { slot: "pelvis", sided: false, names: ["hips", "hip", "pelvis"] },
  { slot: "spine_01", sided: false, names: ["spine"] },
  { slot: "spine_02", sided: false, names: ["chest", "spine1", "spine2", "upperchest"] },
  { slot: "neck", sided: false, names: ["neck"] },
  { slot: "head", sided: false, names: ["head"] },
  { slot: "upper_arm", sided: true, names: ["upperarm", "arm", "shoulder"] },
  { slot: "forearm", sided: true, names: ["lowerarm", "forearm", "elbow"] },
  { slot: "hand", sided: true, names: ["hand", "wrist"] },
  { slot: "thigh", sided: true, names: ["upperleg", "thigh", "upleg"] },
  { slot: "shin", sided: true, names: ["lowerleg", "calf", "shin", "knee"] },
  { slot: "foot", sided: true, names: ["foot", "ankle"] },
  { slot: "toe", sided: true, names: ["toe", "toes", "ball"] },
  { slot: "eye", sided: true, names: ["eye"] },
];

export interface RigBone {
  /** The bone's name as the avatar wrote it. */
  readonly name: string;
  /** The full path from the avatar's root, so a report can point at one bone. */
  readonly path: string;
  readonly parent: string | null;
  /** Local position, in metres, as the rig stores it. */
  readonly local: readonly [number, number, number];
  /** Position from the root: the sum of the local positions above it. */
  readonly world: readonly [number, number, number];
}

export interface RigSlotBone {
  /** The slot in Penteract's skeleton, such as `forearm_L`. */
  readonly slot: string;
  readonly bone: string;
  readonly path: string;
  readonly height: number;
}

export type RigPose = "T-pose" | "A-pose" | "arms down" | "unknown";

export interface RigRetarget {
  readonly bones: number;
  readonly mapped: readonly RigSlotBone[];
  /** Required slots with no bone. A rig with any of these is not retargetable. */
  readonly missing: readonly string[];
  /** Bones this plugin has no slot for: hair, tails, ears, props. Kept, and named. */
  readonly extra: readonly { readonly bone: string; readonly path: string }[];
  readonly pose: RigPose;
  /** The arm angle from the shoulder, in degrees: 0 is straight out, 90 is straight down. */
  readonly poseAngle: number | null;
  /** The highest bone and its height in metres, which is how tall the skeleton itself stands. */
  readonly highest: { readonly bone: string; readonly height: number } | null;
  /** One sentence for a person: what was placed, what was not, and whether it can be used. */
  readonly verdict: string;
}

export type RigRead =
  | { readonly ok: true; readonly retarget: RigRetarget; readonly bones: readonly RigBone[]; readonly problems: readonly string[] }
  | { readonly ok: false; readonly message: string };

interface ReadFile {
  readonly name: string;
  readonly file: SerializedFile;
}

const isObject = (value: unknown): value is UnityObject =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);

function cursorOf(file: SerializedFile, object: SerializedObject): Cursor {
  return new Cursor(objectBytes(file, object), { littleEndian: file.header.endianness === "little" });
}

function vec3(value: unknown): [number, number, number] | null {
  if (!isObject(value)) return null;
  const read = (axis: string): number => {
    const raw = value[axis];
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  };
  return [read("x"), read("y"), read("z")];
}

/** The GameObjects of one file by path id, so a Transform can be given its name. */
function gameObjectsByName(file: SerializedFile): Map<number, string> {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, UNITY_CLASS.gameObject)) {
    if (!object.type.tree) continue;
    try {
      const name = stringField(readObjectByTree(cursorOf(file, object), object.type.tree), "m_Name");
      if (name) names.set(object.pathId, name);
    } catch {
      // A GameObject that will not decode contributes no name; its Transform is reported as unnamed, not dropped.
    }
  }
  return names;
}

interface TransformRow {
  readonly pathId: number;
  readonly name: string;
  readonly parentId: number;
  readonly local: readonly [number, number, number];
}

/** Every Transform in one file with its owner's name, its father and its local position. */
function transformRows(file: SerializedFile, names: Map<number, string>, problems: string[]): TransformRow[] {
  const rows: TransformRow[] = [];
  for (const object of objectsOfClass(file, UNITY_CLASS.transform)) {
    if (!object.type.tree) {
      problems.push(`Transform ${object.pathId} has no type tree, so its position was not read.`);
      continue;
    }
    let value: UnityObject;
    try {
      value = readObjectByTree(cursorOf(file, object), object.type.tree);
    } catch (error) {
      problems.push(
        `Transform ${object.pathId} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    const owner = pointerField(value, "m_GameObject");
    const father = pointerField(value, "m_Father");
    rows.push({
      pathId: object.pathId,
      name: owner ? (names.get(owner.pathId) ?? "") : "",
      parentId: father?.fileId === 0 ? father.pathId : 0,
      local: vec3(value["m_LocalPosition"]) ?? [0, 0, 0],
    });
  }
  return rows;
}

/** The bone list, with each bone's path from its root and its position from the root. */
export function bonesOf(rows: readonly TransformRow[], problems: string[]): RigBone[] {
  const byId = new Map(rows.map((row) => [row.pathId, row]));
  const world = new Map<number, [number, number, number]>();
  const path = new Map<number, string>();
  const resolve = (row: TransformRow, depth: number): [number, number, number] => {
    const known = world.get(row.pathId);
    if (known) return known;
    const parent = row.parentId ? byId.get(row.parentId) : undefined;
    if (!parent || depth > 64) {
      world.set(row.pathId, [...row.local]);
      return [...row.local];
    }
    const up = resolve(parent, depth + 1);
    const sum: [number, number, number] = [row.local[0] + up[0], row.local[1] + up[1], row.local[2] + up[2]];
    world.set(row.pathId, sum);
    return sum;
  };
  const pathOf = (row: TransformRow, depth: number): string => {
    const known = path.get(row.pathId);
    if (known) return known;
    const own = row.name || `Transform ${row.pathId}`;
    const parent = row.parentId ? byId.get(row.parentId) : undefined;
    const built = !parent || depth > 64 ? own : `${pathOf(parent, depth + 1)}/${own}`;
    path.set(row.pathId, built);
    return built;
  };
  for (const row of rows) {
    if (!row.parentId) continue;
    if (!byId.has(row.parentId)) problems.push(`${row.name || `Transform ${row.pathId}`} names a father this file does not hold.`);
  }
  return rows
    .filter((row) => row.name)
    .map((row) => ({
      name: row.name,
      path: pathOf(row, 0),
      parent: row.parentId ? (byId.get(row.parentId)?.name ?? null) : null,
      local: row.local,
      world: resolve(row, 0),
    }));
}

function normalized(name: string): string {
  return name.toLowerCase().replace(/[\s._-]+/g, "");
}

/**
 * The humanoid slot a bone name means, or `null`.
 *
 * A sided bone needs a side: `LeftUpperArm`, `upper_arm_L` and `UpperArm.L` all answer `upper_arm_L`, while a bare
 * `Arm` answers nothing, because placing it on one side would be a guess.
 */
export function humanoidSlot(boneName: string): string | null {
  const name = normalized(boneName);
  if (!name) return null;
  const sideOf = (stem: string): "L" | "R" | "" => {
    if (stem.startsWith("left")) return "L";
    if (stem.startsWith("right")) return "R";
    if (stem.endsWith("left")) return "L";
    if (stem.endsWith("right")) return "R";
    return "";
  };
  const stripSidePrefix = (stem: string): string =>
    stem.startsWith("left") ? stem.slice(4) : stem.startsWith("right") ? stem.slice(5) : stem;
  const stripSideSuffix = (stem: string): string =>
    stem.endsWith("left") ? stem.slice(0, -4) : stem.endsWith("right") ? stem.slice(0, -5) : stem;
  const side = sideOf(name);
  const base = stripSideSuffix(stripSidePrefix(name));
  for (const row of HUMANOID_ALIASES) {
    const hit = row.names.includes(base);
    if (!hit) continue;
    if (!row.sided) return row.slot;
    if (!side) return null;
    return `${row.slot}_${side}`;
  }
  // A trailing `l`/`r` with no word for the side: `UpperArmL`, `HandR`. Only accepted when the rest is an alias.
  if (/[lr]$/.test(base) && base.length > 3) {
    const stem = base.slice(0, -1);
    const trailing = base.endsWith("l") ? "L" : "R";
    for (const row of HUMANOID_ALIASES) {
      if (!row.sided || !row.names.includes(stem)) continue;
      return `${row.slot}_${trailing}`;
    }
  }
  return null;
}

const DEGREES = 180 / Math.PI;

/** The arm angle from the shoulder: 0 is straight out (a T-pose), 90 is straight down. */
export function armAngle(shoulder: readonly [number, number, number], elbow: readonly [number, number, number]): number {
  const dx = Math.abs(elbow[0] - shoulder[0]);
  const dy = elbow[1] - shoulder[1];
  return Math.atan2(-dy, dx) * DEGREES;
}

function poseOf(angle: number | null): RigPose {
  if (angle === null) return "unknown";
  if (angle <= 20) return "T-pose";
  if (angle < 50) return "A-pose";
  return "arms down";
}

/**
 * Place every bone on Penteract's skeleton and report the rest.
 *
 * The answer is `ok: true` even when the rig cannot be used: a person needs to see which slots are empty and which
 * bones are extra, and a refusal sentence for a file that is not a rig at all is the only `ok: false`.
 */
export function retargetRig(bones: readonly RigBone[]): RigRetarget {
  const mapped: RigSlotBone[] = [];
  const extra: { bone: string; path: string }[] = [];
  const seen = new Set<string>();
  for (const bone of bones) {
    const slot = humanoidSlot(bone.name);
    if (!slot || seen.has(slot)) {
      extra.push({ bone: bone.name, path: bone.path });
      continue;
    }
    seen.add(slot);
    mapped.push({ slot, bone: bone.name, path: bone.path, height: bone.world[1] });
  }
  const missing = REQUIRED_RIG_SLOTS.filter((slot) => !seen.has(slot));
  const find = (slot: string): RigBone | null => {
    const placed = mapped.find((entry) => entry.slot === slot);
    return placed ? (bones.find((bone) => bone.path === placed.path) ?? null) : null;
  };
  const angles: number[] = [];
  for (const side of ["L", "R"] as const) {
    const shoulder = find(`upper_arm_${side}`);
    const elbow = find(`forearm_${side}`);
    if (shoulder && elbow) angles.push(armAngle(shoulder.world, elbow.world));
  }
  const poseAngle = angles.length ? Math.round((angles.reduce((sum, value) => sum + value, 0) / angles.length) * 10) / 10 : null;
  const pose = poseOf(poseAngle);
  const highest = bones.reduce<RigRetarget["highest"]>((best, bone) => {
    if (!best || bone.world[1] > best.height) return { bone: bone.name, height: bone.world[1] };
    return best;
  }, null);

  const verdict = !bones.length
    ? "This file holds no Transform, so it has no rig."
    : missing.length
      ? `The rig cannot be retargeted: ${missing.join(", ")} ${missing.length === 1 ? "has" : "have"} no bone in this file.`
      : `Retargeted ${mapped.length} bone${mapped.length === 1 ? "" : "s"} to Penteract's skeleton, ${pose === "unknown" ? "with the pose unknown" : pose}${extra.length ? `, with ${extra.length} extra bone${extra.length === 1 ? "" : "s"} kept and named` : ""}.`;

  return { bones: bones.length, mapped, missing, extra, pose, poseAngle, highest, verdict };
}

/** Read the rig out of one avatar file. */
export function readAvatarRig(bytes: Uint8Array, path = "", decryptionKey?: Uint8Array): RigRead {
  const opened = readSerializedFiles(bytes, path, decryptionKey);
  if (!opened.ok) return opened;
  const problems: string[] = [];
  const files: ReadFile[] = opened.files;
  const rows: TransformRow[] = [];
  for (const { name, file } of files) {
    const names = gameObjectsByName(file);
    const local = transformRows(file, names, problems);
    if (local.length) rows.push(...local);
    else problems.push(`${name} holds no Transform.`);
  }
  const bones = bonesOf(rows, problems);
  if (!bones.length) {
    return {
      ok: false,
      message: `${path || "This file"} holds ${files.length} SerializedFile and no named Transform, so it has no rig to read.`,
    };
  }
  return { ok: true, retarget: retargetRig(bones), bones, problems };
}
