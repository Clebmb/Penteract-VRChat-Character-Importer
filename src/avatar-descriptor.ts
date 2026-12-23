/**
 * Penteract VRChat Character Importer — the avatar descriptor, VC02.
 *
 * `VRC_AvatarDescriptor` is the component VRChat itself reads to place a model in a body. Four numbers decide how
 * the model sits: the view position (the eyes in first person), the voice position (where the mouth is heard), the
 * eye height (how tall the avatar is drawn) and the lip sync mode (what moves when someone speaks). Reading them
 * first is the difference between an avatar that stands on the floor and one that floats.
 *
 * The fields come from the bundle's own type tree, which is the same source the Unity core reads for a scene. A
 * bundle that stores no tree, or a descriptor this reader cannot identify, is reported by name instead of being
 * decoded into numbers that might be wrong.
 */
import {
  Cursor,
  UNITY_CLASS,
  className,
  findObject,
  isSerializedFile,
  isUnityFs,
  nodeBytes,
  objectBytes,
  objectsOfClass,
  openUnityFs,
  pointerField,
  readObjectByTree,
  readSerializedFile,
  stringField,
  type SerializedFile,
  type SerializedObject,
  type UnityObject,
  type UnityValue,
} from "./unity-core";
import { fileBaseName } from "./avatar-cache";

/** The script names VRChat's avatar component carries, across its two SDK generations. */
export const DESCRIPTOR_SCRIPTS = ["VRC_AvatarDescriptor", "VRCAvatarDescriptor"] as const;

/** The fields this importer reads, in the order a report lists them. */
export const DESCRIPTOR_FIELDS = [
  "Name",
  "ViewPosition",
  "VoicePosition",
  "EyeHeight",
  "ScaleIPD",
  "lipSync",
] as const;

export type LipSyncMode = "none" | "viseme" | "jawFlapBones" | "jawFlapBonesCombined" | "unknown";

const LIP_SYNC_MODES: readonly LipSyncMode[] = ["none", "viseme", "jawFlapBones", "jawFlapBonesCombined"];

/** VRChat's own enum value, turned into a word. A number outside it stays `unknown` and is printed with its value. */
export function lipSyncMode(value: number | null): LipSyncMode {
  if (value === null || !Number.isInteger(value) || value < 0 || value >= LIP_SYNC_MODES.length) return "unknown";
  return LIP_SYNC_MODES[value]!;
}

export interface AvatarDescriptor {
  /** The avatar's own name, or `""` when the descriptor and its GameObject carry none. */
  readonly name: string;
  readonly viewPosition: readonly [number, number, number];
  readonly voicePosition: readonly [number, number, number];
  /** How tall VRChat draws the avatar, in metres. `null` when the descriptor does not carry it. */
  readonly eyeHeight: number | null;
  readonly scaleIPD: number | null;
  readonly lipSync: LipSyncMode;
  /** The raw enum value, so a report never hides a number it did not recognise. */
  readonly lipSyncValue: number | null;
  /** `script name` is certain; `field names` means the bundle shipped no script name and the shape matched. */
  readonly identifiedBy: "script name" | "field names";
  /** Every field the descriptor's tree did not carry. Printed by name; never filled with a guess. */
  readonly missing: readonly string[];
}

export interface AvatarBundleRead {
  readonly path: string;
  readonly kind: "bundle" | "serialized";
  readonly unityVersion: string;
  readonly serializedFiles: number;
  readonly meshes: number;
  readonly skinnedMeshes: number;
  readonly materials: number;
  readonly textures: number;
  readonly animations: number;
  /** MonoBehaviours that are not avatar descriptors, counted so a report can say what else the file holds. */
  readonly components: number;
  readonly avatars: readonly AvatarDescriptor[];
  readonly problems: readonly string[];
}

export type AvatarBundleResult =
  | { readonly ok: true; readonly read: AvatarBundleRead }
  | { readonly ok: false; readonly message: string };

export interface ReadFile {
  readonly name: string;
  readonly file: SerializedFile;
}

/**
 * Every SerializedFile inside one file: a bundle's serialized nodes, or the file itself when it is a bare
 * SerializedFile. The rig reader and the descriptor reader both start here, so a bundle is opened in one place.
 */
export function readSerializedFiles(
  bytes: Uint8Array,
  path = "",
  decryptionKey?: Uint8Array,
): { readonly ok: true; readonly kind: "bundle" | "serialized"; readonly files: ReadFile[] } | { readonly ok: false; readonly message: string } {
  try {
    if (isUnityFs(bytes)) {
      const archive = openUnityFs(bytes, decryptionKey ? { decryptionKey } : undefined);
      const files: ReadFile[] = [];
      for (const node of archive.nodes) {
        if (!node.serialized) continue;
        files.push({ name: node.path, file: readSerializedFile(nodeBytes(archive, node)) });
      }
      return { ok: true, kind: "bundle", files };
    }
    if (isSerializedFile(bytes)) {
      return { ok: true, kind: "serialized", files: [{ name: fileBaseName(path) || "SerializedFile", file: readSerializedFile(bytes) }] };
    }
    return {
      ok: false,
      message: `${path || "This file"} does not start with the UnityFS signature and is not a SerializedFile, so it is not a VRChat avatar bundle.`,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

const isObject = (value: UnityValue | undefined): value is UnityObject =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);

/**
 * Look a field up the way Unity stores it in either generation: `ViewPosition` in the SDK's own tree and
 * `viewPosition` in a tree written from the managed class. The comparison ignores case only.
 */
function pick(value: UnityObject, name: string): UnityValue | undefined {
  const wanted = name.toLowerCase();
  for (const [key, entry] of Object.entries(value)) if (key.toLowerCase() === wanted) return entry;
  return undefined;
}

function vec3(value: UnityValue | undefined): [number, number, number] | null {
  if (!isObject(value)) return null;
  const read = (axis: string): number => {
    const raw = pick(value, axis);
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  };
  return [read("x"), read("y"), read("z")];
}

function scalar(value: UnityValue | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  return null;
}

/** A descriptor's shape, used only when the bundle stores no script name to identify it by. */
function looksLikeDescriptor(value: UnityObject): boolean {
  return ["ViewPosition", "VoicePosition", "EyeHeight"].every((name) => pick(value, name) !== undefined);
}

function cursorOf(file: SerializedFile, object: SerializedObject): Cursor {
  return new Cursor(objectBytes(file, object), {
    littleEndian: file.header.endianness === "little",
  });
}

/** The GameObjects in one file, by path id, so a descriptor with no `Name` still yields something to call it. */
function gameObjectNames(file: SerializedFile): Map<number, string> {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, UNITY_CLASS.gameObject)) {
    if (!object.type.tree) continue;
    try {
      const value = readObjectByTree(cursorOf(file, object), object.type.tree);
      const name = stringField(value, "m_Name");
      if (name) names.set(object.pathId, name);
    } catch {
      // A GameObject that will not decode simply contributes no name; the report keeps the descriptor's own.
    }
  }
  return names;
}

/** The class name of every MonoScript in one file, by path id. */
function monoScriptNames(file: SerializedFile, problems: string[]): Map<number, string> {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, UNITY_CLASS.monoScript)) {
    if (!object.type.tree) {
      problems.push(`MonoScript ${object.pathId} in this file has no type tree, so its class name was not read.`);
      continue;
    }
    try {
      const name = stringField(readObjectByTree(cursorOf(file, object), object.type.tree), "m_ClassName");
      if (name) names.set(object.pathId, name);
    } catch (error) {
      problems.push(
        `MonoScript ${object.pathId} could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return names;
}

/**
 * Read one file — a `.vrca`, or any UnityFS bundle — into what it holds.
 *
 * A refusal is one sentence: the file is not a bundle, the bundle will not decompress, or it holds nothing this
 * reader can identify. A readable file with no descriptor is `ok: true` with a problem that says so, because the
 * person still needs to know what is inside it.
 */
export function readAvatarBundle(bytes: Uint8Array, path = "", decryptionKey?: Uint8Array): AvatarBundleResult {
  const opened = readSerializedFiles(bytes, path, decryptionKey);
  if (!opened.ok) return { ok: false, message: opened.message };
  const files = opened.files;
  const kind = opened.kind;

  const problems: string[] = [];
  const avatars: AvatarDescriptor[] = [];
  let meshes = 0;
  let skinnedMeshes = 0;
  let materials = 0;
  let textures = 0;
  let animations = 0;
  let components = 0;
  let unityVersion = "";

  for (const { name, file } of files) {
    unityVersion ||= file.unityVersion;
    meshes += objectsOfClass(file, UNITY_CLASS.mesh).length;
    materials += objectsOfClass(file, UNITY_CLASS.material).length;
    textures += objectsOfClass(file, UNITY_CLASS.texture2D).length;
    animations += objectsOfClass(file, UNITY_CLASS.animationClip).length;
    skinnedMeshes += objectsOfClass(file, 137).length;
    const scripts = monoScriptNames(file, problems);
    const names = gameObjectNames(file);

    for (const object of objectsOfClass(file, UNITY_CLASS.monoBehaviour)) {
      if (!object.type.tree) {
        components += 1;
        problems.push(
          `MonoBehaviour ${object.pathId} in ${name} has no type tree, so its fields were not read and it cannot be checked for an avatar descriptor.`,
        );
        continue;
      }
      let value: UnityObject;
      try {
        value = readObjectByTree(cursorOf(file, object), object.type.tree);
      } catch (error) {
        components += 1;
        problems.push(
          `MonoBehaviour ${object.pathId} in ${name} could not be read: ${error instanceof Error ? error.message : String(error)}`,
        );
        continue;
      }
      const script = pointerField(value, "m_Script");
      const scriptName = script ? (scripts.get(script.pathId) ?? "") : "";
      const descriptorScript = (DESCRIPTOR_SCRIPTS as readonly string[]).includes(scriptName);
      const shaped = looksLikeDescriptor(value);
      if (!descriptorScript && !(shaped && !scriptName)) {
        components += 1;
        if (shaped) {
          problems.push(
            `MonoBehaviour ${object.pathId} in ${name} carries avatar descriptor fields but its script is “${scriptName || "(no name)"}”, so it was not read as an avatar.`,
          );
        }
        continue;
      }

      const missing: string[] = [];
      const viewPosition = vec3(pick(value, "ViewPosition"));
      if (!viewPosition) missing.push("ViewPosition");
      const voicePosition = vec3(pick(value, "VoicePosition"));
      if (!voicePosition) missing.push("VoicePosition");
      const eyeHeight = scalar(pick(value, "EyeHeight"));
      if (eyeHeight === null) missing.push("EyeHeight");
      const scaleIPD = scalar(pick(value, "ScaleIPD"));
      if (scaleIPD === null) missing.push("ScaleIPD");
      const rawLipSync = scalar(pick(value, "lipSync"));
      if (rawLipSync === null) missing.push("lipSync");
      const ownName = stringField(value, "Name").trim();
      const owner = pointerField(value, "m_GameObject");
      const ownerName = owner ? (names.get(owner.pathId) ?? "") : "";
      const avatarName = ownName || ownerName;
      if (!avatarName) missing.push("Name");

      avatars.push({
        name: avatarName,
        viewPosition: viewPosition ?? [0, 0, 0],
        voicePosition: voicePosition ?? [0, 0, 0],
        eyeHeight,
        scaleIPD,
        lipSync: lipSyncMode(rawLipSync),
        lipSyncValue: rawLipSync,
        identifiedBy: descriptorScript ? "script name" : "field names",
        missing,
      });
    }
  }

  if (!files.length) problems.push("This bundle holds no SerializedFile, so there is nothing to read inside it.");
  if (!avatars.length && files.length) {
    problems.push(
      `No VRC_AvatarDescriptor was found in this file (${files.map((entry) => entry.name).join(", ")}), so it is not an avatar or its descriptor has no readable tree.`,
    );
  }

  return {
    ok: true,
    read: {
      path,
      kind,
      unityVersion,
      serializedFiles: files.length,
      meshes,
      skinnedMeshes,
      materials,
      textures,
      animations,
      components,
      avatars,
      problems,
    },
  };
}

/** One line for a list, naming the avatar and the file it came from. */
export function avatarDescriptorLine(descriptor: AvatarDescriptor, path: string): string {
  const eye = descriptor.eyeHeight === null ? "eye height missing" : `eye height ${descriptor.eyeHeight.toFixed(3)} m`;
  return `${descriptor.name || fileBaseName(path)} — ${eye} — ${descriptor.identifiedBy} — ${path}`;
}

/** Every class the reader counted, for a report, with the class name it came from. */
export function countedClasses(read: AvatarBundleRead): readonly string[] {
  return [
    `${read.meshes} mesh${read.meshes === 1 ? "" : "es"}`,
    `${read.skinnedMeshes} skinned mesh${read.skinnedMeshes === 1 ? "" : "es"}`,
    `${read.materials} material${read.materials === 1 ? "" : "s"}`,
    `${read.textures} texture${read.textures === 1 ? "" : "s"}`,
    `${read.animations} animation clip${read.animations === 1 ? "" : "s"}`,
    `${read.components} other component${read.components === 1 ? "" : "s"}`,
  ];
}

/** The class name for an object, for a sentence that names what could not be read. */
export function objectClassName(classId: number): string {
  return className(classId);
}

/** True when a path id names a GameObject in this file; used by the tests to prove the pointer route works. */
export function hasGameObject(file: SerializedFile, pathId: number): boolean {
  return findObject(file, pathId)?.classId === UNITY_CLASS.gameObject;
}
