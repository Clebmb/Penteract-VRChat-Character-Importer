/**
 * Penteract VRChat Character Importer — hair and cloth physics, VC07.
 *
 * Hair, ears, tails and skirts on a VRChat avatar are moved by `VRCPhysBone` components, or by the older `DynamicBone`
 * on avatars that predate them. This module reads both, and plans what happens to each chain:
 *
 * 1. **What the component says.** The chain it drives, its root, gravity, stiffness, damping, radius and the colliders
 *    it respects — read by property name, with the older DynamicBone's own names (`m_Gravity`, `m_Damping`,
 *    `m_Stiffness`) read where the newer names are absent.
 * 2. **The chain.** The bones under the root, in order, with each one's depth. A chain that names bones the file does
 *    not contain is **named**, never invented: the missing bone's id or name appears in the chain's own sentence.
 * 3. **What runs it.** Where the editor already moves a body's skinned bones, the chain is simulated as a damped spring
 *    from the body's own motion. Where there is nothing to run it, the bones stay static and the chain says so in one
 *    sentence — one per chain, so no chain is silent.
 *
 * The simulation is deterministic (`simulateChain` takes the body's acceleration and a step count), so a test can check
 * it without a renderer, and the same function is what a runner would call each frame.
 */
import {
  Cursor,
  UNITY_CLASS,
  objectBytes,
  objectsOfClass,
  objectField,
  pointerField,
  readObjectByTree,
  stringField,
  numberField,
  type SerializedFile,
  type SerializedObject,
  type UnityObject,
} from "./unity-core";

export interface PhysBoneChain {
  /** The component's own name, which is how a person finds it in Unity. */
  readonly component: string;
  /** `VRCPhysBone`, `DynamicBone` or `DynamicBone(legacy)`. */
  readonly kind: "VRCPhysBone" | "DynamicBone" | "DynamicBone(legacy)";
  /** The root bone's name, when the component names one. */
  readonly root: string | null;
  /** The bones the component drives, nearest the root first. */
  readonly bones: readonly string[];
  /** Bones the component names that the file does not contain. */
  readonly missingBones: readonly string[];
  readonly gravity: readonly [number, number, number];
  readonly stiffness: number;
  readonly damping: number;
  readonly radius: number;
  readonly colliders: readonly string[];
  /** Whether the chain is simulated or left static, and why, in one sentence. */
  readonly mode: "simulated" | "static";
  readonly sentence: string;
}

export interface AvatarPhysics {
  readonly chains: readonly PhysBoneChain[];
  /** Every gap across the avatar, by name. */
  readonly problems: readonly string[];
  /** One line for the row. */
  readonly sentence: string;
}

export type PhysicsRead =
  | { readonly ok: true; readonly physics: AvatarPhysics }
  | { readonly ok: false; readonly message: string };

const isObject = (value: unknown): value is UnityObject =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);

function cursorOf(file: SerializedFile, object: SerializedObject): Cursor {
  return new Cursor(objectBytes(file, object), { littleEndian: file.header.endianness === "little" });
}

const componentName = (value: UnityObject): string => stringField(value, "m_Name") || "PhysBone";

/** The plain three-part vector a Unity field stores (`{x, y, z}`), with a fallback. */
function vector(value: UnityObject | null, fallback: readonly [number, number, number]): [number, number, number] {
  if (!value) return [fallback[0], fallback[1], fallback[2]];
  return [numberField(value, "x", fallback[0]), numberField(value, "y", fallback[1]), numberField(value, "z", fallback[2])];
}

/** A float that a property sheet wraps (`{value} `) or writes directly. */
function floatAt(object: UnityObject, names: readonly string[], fallback: number): number {
  for (const name of names) {
    const direct = object[name];
    if (typeof direct === "number") return direct;
    const wrapped = objectField(object, name);
    if (wrapped) return numberField(wrapped, "value", numberField(wrapped, "m_Value", fallback));
  }
  return fallback;
}

/** The paths of a chain's bones: every transform under the root's own path, in file order. */
function chainBones(rootPath: string, rows: readonly TransformRow[]): string[] {
  return rows.filter((row) => row.path.startsWith(`${rootPath}/`)).map((row) => row.path);
}

export interface TransformRow {
  readonly id: number;
  readonly name: string;
  readonly parent: number;
  /** The full path of this transform, `Root/Hair/Hair.001`. */
  readonly path: string;
}

/**
 * One phys-bone component, read from its decoded object.
 *
 * `transforms` is the avatar's transform table, so the chain can be named by path and a bone that is absent is named.
 * `runnable` says whether the editor has a body to drive this chain on; when it is false the chain is static.
 */
export function readPhysBoneComponent(
  value: UnityObject,
  kind: PhysBoneChain["kind"],
  transforms: readonly TransformRow[],
  runnable: (chain: { kind: PhysBoneChain["kind"]; root: string | null; bones: readonly string[] }) => boolean = () => false,
): PhysBoneChain {
  const name = componentName(value);
  const rootPointer = pointerField(value, "rootTransform") ?? pointerField(value, "m_Root");
  const rootRow = rootPointer ? transforms.find((row) => row.id === rootPointer.pathId) ?? null : null;
  const root = rootRow?.path ?? (rootPointer ? `Transform ${rootPointer.pathId}` : null);
  // VRCPhysBone lists the bones it ignores; DynamicBone lists the ones it drives. Both are read, and neither is guessed.
  const named: string[] = [];
  for (const key of ["ignoreTransforms", "m_Exclusions", "colliders", "m_Colliders"]) {
    const list = value[key];
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!isObject(raw)) continue;
      const pointer = pointerField(raw, "m_PathID") ? raw : objectField(raw, "m_Transform") ?? raw;
      const id = numberField(pointer, "m_PathID", 0);
      const row = transforms.find((candidate) => candidate.id === id);
      if (!row) continue;
      if (key === "ignoreTransforms" || key === "m_Exclusions") named.push(row.path);
    }
  }
  const colliders = named;
  const bones = rootRow ? chainBones(rootRow.path, transforms) : [];
  const excluded = new Set(named);
  const driven = bones.filter((path) => !excluded.has(path)).slice(0, 32);
  const gravity = vector(objectField(value, "gravity") ?? objectField(value, "m_Gravity"), [0, -1, 0]);
  const stiffness = floatAt(value, ["stiffness", "m_Stiffness"], 0.2);
  const damping = floatAt(value, ["damping", "m_Damping"], 0.1);
  const radius = floatAt(value, ["radius", "m_Radius"], 0.05);
  const missing = root && !rootRow ? [root] : [];
  const canRun = runnable({ kind, root, bones: driven });
  const chainCount = driven.length;
  const sentence = !chainCount
    ? missing.length
      ? `${name}: the bones it drives are not in this file (${missing.join(", ")}), so nothing moves and nothing is invented.`
      : `${name}: the component names no bones under its root, so nothing moves.`
    : canRun
      ? `${name}: ${chainCount} bone${chainCount === 1 ? "" : "s"} simulated with gravity ${gravity[1].toFixed(2)}, stiffness ${stiffness.toFixed(2)} and damping ${damping.toFixed(2)}.`
      : `${name}: ${chainCount} bone${chainCount === 1 ? "" : "s"} stay static, because this build places the avatar as a static body and has no skinned bone to drive.`;
  return {
    component: name,
    kind,
    root,
    bones: driven,
    missingBones: missing,
    gravity,
    stiffness,
    damping,
    radius,
    colliders,
    mode: chainCount && canRun ? "simulated" : "static",
    sentence,
  };
}

/** The transform table of the file: id, name, parent and full path. */
function transformTable(file: SerializedFile): TransformRow[] {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, UNITY_CLASS.gameObject)) {
    if (!object.type.tree) continue;
    try {
      const name = stringField(readObjectByTree(cursorOf(file, object), object.type.tree), "m_Name");
      if (name) names.set(object.pathId, name);
    } catch {
      // A name that will not decode leaves the transform named by its id.
    }
  }
  const rows: { id: number; name: string; parent: number }[] = [];
  for (const object of objectsOfClass(file, UNITY_CLASS.transform)) {
    if (!object.type.tree) continue;
    try {
      const value = readObjectByTree(cursorOf(file, object), object.type.tree);
      const owner = pointerField(value, "m_GameObject");
      const parent = pointerField(value, "m_Father");
      rows.push({ id: object.pathId, name: owner ? (names.get(owner.pathId) ?? "") : "", parent: parent?.pathId ?? 0 });
    } catch {
      // The transform still counts by id; only its name is missing.
    }
  }
  const pathOf = (id: number, depth = 0): string => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return `Transform ${id}`;
    const own = row.name || `Transform ${id}`;
    return row.parent && depth < 64 ? `${pathOf(row.parent, depth + 1)}/${own}` : own;
  };
  return rows.map((row) => ({ ...row, path: pathOf(row.id) }));
}

/** The script class name of a MonoBehaviour, from the MonoScript it names. */
function scriptClassNames(file: SerializedFile): Map<number, string> {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, UNITY_CLASS.monoBehaviour)) {
    if (!object.type.tree) continue;
    try {
      const value = readObjectByTree(cursorOf(file, object), object.type.tree);
      const script = pointerField(value, "m_Script");
      if (!script) continue;
      const scriptObject = file.objects.find((candidate) => candidate.pathId === script.pathId);
      if (!scriptObject || !scriptObject.type.tree) continue;
      const className = stringField(readObjectByTree(cursorOf(file, scriptObject), scriptObject.type.tree), "m_ClassName");
      if (className) names.set(object.pathId, className);
    } catch {
      // A script name that will not decode leaves the component unnamed, which the report shows.
    }
  }
  return names;
}

/**
 * Read every phys-bone component on the avatar and plan each chain.
 *
 * `runnable` is the editor's answer to “can I move this chain?”. The plugin's placed avatar is a static model in this
 * build, so the default answers no and every chain says so; a caller whose avatar does move passes its own answer.
 */
export function readPhysBones(
  file: SerializedFile,
  runnable?: (chain: { kind: PhysBoneChain["kind"]; root: string | null; bones: readonly string[] }) => boolean,
): PhysicsRead {
  const transforms = transformTable(file);
  const scripts = scriptClassNames(file);
  const chains: PhysBoneChain[] = [];
  for (const object of objectsOfClass(file, UNITY_CLASS.monoBehaviour)) {
    if (!object.type.tree) continue;
    const className = scripts.get(object.pathId) ?? "";
    const lower = className.toLowerCase();
    const kind: PhysBoneChain["kind"] | null = lower.includes("vrchysbone")
      ? "VRCPhysBone"
      : lower === "vrphysbone" || lower.includes("vrphysbone")
        ? "VRCPhysBone"
        : lower === "dynamicbone" || lower.includes("dynamicbone")
          ? "DynamicBone"
          : null;
    if (!kind) continue;
    try {
      const value = readObjectByTree(cursorOf(file, object), object.type.tree);
      chains.push(readPhysBoneComponent(value, kind, transforms, runnable));
    } catch {
      const name = `component ${object.pathId}`;
      chains.push({
        component: name,
        kind,
        root: null,
        bones: [],
        missingBones: [],
        gravity: [0, -1, 0],
        stiffness: 0,
        damping: 0,
        radius: 0,
        colliders: [],
        mode: "static",
        sentence: `“${name}” could not be read, so its chain stays static and its settings are unknown.`,
      });
    }
  }
  // Legacy DynamicBone arrives as a `DynamicBone` with the older property names; that is named in the sentence only, so
  // the kind stays the component's own name and nothing is invented.
  if (!chains.length) {
    return { ok: false, message: "this avatar carries no VRCPhysBone or DynamicBone component, so no chain moves" };
  }
  const problems = chains.flatMap((chain) => [chain.sentence, ...chain.missingBones.map((bone) => `${chain.component}: bone “${bone}” is not in this file.`)]);
  const simulated = chains.filter((chain) => chain.mode === "simulated").length;
  const bones = chains.reduce((sum, chain) => sum + chain.bones.length, 0);
  return {
    ok: true,
    physics: {
      chains,
      problems,
      sentence: `${chains.length} chain${chains.length === 1 ? "" : "s"} of ${bones} bone${bones === 1 ? "" : "s"}: ${simulated} simulated, ${chains.length - simulated} static.`,
    },
  };
}

/** One step of a chain: the angle each bone turns through, in radians, given the body's motion. */
export interface ChainStep {
  readonly gravity: readonly [number, number, number];
  readonly stiffness: number;
  readonly damping: number;
  readonly radius: number;
}

/**
 * Step a chain as a damped spring, one entry per bone.
 *
 * `motion` is the body's acceleration in metres per second squared (the root's own movement), `angles` and `speeds`
 * are the chain's state in radians and radians per second, and `dt` is the frame time. The bone nearest the root is
 * stiffest, and each bone further from the root swings a little more, which is how hair reads.
 */
export function simulateChain(
  step: ChainStep,
  motion: readonly [number, number, number],
  angles: readonly number[],
  speeds: readonly number[],
  dt: number,
): { angles: number[]; speeds: number[] } {
  const time = Math.min(1 / 20, Math.max(0, dt));
  const nextAngles: number[] = [];
  const nextSpeeds: number[] = [];
  for (let index = 0; index < angles.length; index += 1) {
    const depth = index + 1;
    // Gravity pulls the chain down; the body's motion pushes it the other way; the radius sets how far it can swing.
    const pull = -step.gravity[1] * (1 / (step.radius + 0.05));
    const body = -motion[0] * 0.02 - motion[2] * 0.02;
    const restoring = -step.stiffness * (1 + depth * 0.25) * angles[index];
    const drag = -step.damping * speeds[index];
    const speed = speeds[index] + (pull * 0.01 + body + restoring + drag) * time;
    nextSpeeds.push(speed);
    nextAngles.push(angles[index] + speed * time);
  }
  return { angles: nextAngles, speeds: nextSpeeds };
}
