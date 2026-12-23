/**
 * Penteract VRChat Character Importer — the body, VC04's reading half.
 *
 * A VRChat avatar is drawn by one or more `SkinnedMeshRenderer` components: each names a mesh, the bones that move its
 * vertices, and its material slots. This module reads them and answers four questions a person needs before anything
 * is drawn:
 *
 * 1. **What is on this avatar?** Every skinned mesh by name and path, with its mesh, its vertex and triangle count.
 * 2. **What moves it?** Every bone the mesh names, given a humanoid slot when its name matches one, and listed as
 *    extra when it does not. A mesh whose bones do not cover the rig is a gap with a name.
 * 3. **Is it bindable?** A skinned mesh without bind poses cannot have its vertices moved by its bones. That is
 *    reported as a problem with the mesh's name, never filled with an identity pose.
 * 4. **How tall is it?** The mesh's own bounds, in metres, which is the number VRChat draws it at. Nothing is scaled.
 *
 * Drawing is not done here. The skinned GLB writer belongs to the Unity core, so this module produces the report that
 * a drawn avatar will be checked against.
 *
 * The mesh's vertex data is decoded by the core's own `readMesh`; this module only reads the metadata around it
 * (bounds, bind poses, blend-shape names, bones), so the format is still read in one place.
 */
import {
  Cursor,
  UNITY_CLASS,
  objectBytes,
  objectsOfClass,
  pointerField,
  readMesh,
  readObjectByTree,
  stringField,
  type SerializedFile,
  type SerializedObject,
  type UnityObject,
  type UnityValue,
} from "./unity-core";
import { readSerializedFiles } from "./avatar-descriptor";
import { humanoidSlot } from "./rig";

export interface BodyBone {
  readonly bone: string;
  readonly path: string;
  /** The slot on Penteract's skeleton, or `null` when this bone has no humanoid slot. */
  readonly slot: string | null;
}

export interface SkinnedMesh {
  readonly name: string;
  /** The object path of the renderer that draws it. */
  readonly path: string;
  readonly meshName: string;
  readonly vertexCount: number;
  readonly triangles: number;
  readonly bones: readonly BodyBone[];
  /** How many bind poses the mesh carries; `null` when its vertex data could not be decoded. Zero cannot drive it. */
  readonly bindPoses: number | null;
  readonly blendShapes: readonly string[];
  /** The mesh's own bounds in metres: width, height and depth. */
  readonly size: readonly [number, number, number];
  /** The height the mesh is drawn at, in metres, straight from its bounds. */
  readonly heightMetres: number;
  /** What is missing for this mesh, by name. */
  readonly problems: readonly string[];
}

export interface AvatarBody {
  readonly skinnedMeshes: readonly SkinnedMesh[];
  /** Every gap across the whole avatar, by name, so no mesh can hide one. */
  readonly problems: readonly string[];
  /** The tallest skinned mesh, which is how tall the avatar is drawn. `null` when nothing has bounds. */
  readonly heightMetres: number | null;
  readonly rigBones: number;
  readonly bonesWithoutSlot: readonly string[];
}

export type BodyRead = { readonly ok: true; readonly body: AvatarBody } | { readonly ok: false; readonly message: string };

const isObject = (value: unknown): value is UnityObject =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);

function cursorOf(file: SerializedFile, object: SerializedObject): Cursor {
  return new Cursor(objectBytes(file, object), { littleEndian: file.header.endianness === "little" });
}

function namesOf(file: SerializedFile, classId: number): Map<number, string> {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, classId)) {
    if (!object.type.tree) continue;
    try {
      const name = stringField(readObjectByTree(cursorOf(file, object), object.type.tree), "m_Name");
      if (name) names.set(object.pathId, name);
    } catch {
      // A name that will not decode leaves the object named by its id; the report still counts it.
    }
  }
  return names;
}

/** The full path of every Transform, by its own path id, which is what a renderer's bone list names. */
function transformPaths(file: SerializedFile): Map<number, string> {
  const names = namesOf(file, UNITY_CLASS.gameObject);
  const rows = new Map<number, { name: string; parent: number }>();
  for (const object of objectsOfClass(file, UNITY_CLASS.transform)) {
    if (!object.type.tree) continue;
    try {
      const value = readObjectByTree(cursorOf(file, object), object.type.tree);
      const owner = pointerField(value, "m_GameObject");
      const parent = pointerField(value, "m_Father");
      rows.set(object.pathId, {
        name: owner ? (names.get(owner.pathId) ?? "") : "",
        parent: parent?.pathId ?? 0,
      });
    } catch {
      // The bone's own name still reaches the report; only its path is missing.
    }
  }
  const pathOf = (id: number, depth = 0): string => {
    const row = rows.get(id);
    if (!row) return `Transform ${id}`;
    const own = row.name || `Transform ${id}`;
    return row.parent && depth < 64 ? `${pathOf(row.parent, depth + 1)}/${own}` : own;
  };
  const paths = new Map<number, string>();
  for (const id of rows.keys()) paths.set(id, pathOf(id));
  return paths;
}

/** The bones a renderer names, in its own order, by path. */
function bonesOf(value: UnityObject, file: SerializedFile, paths: Map<number, string>): BodyBone[] {
  const raw = value["m_Bones"];
  const bones: BodyBone[] = [];
  if (!Array.isArray(raw)) return bones;
  for (const entry of raw) {
    if (!isObject(entry)) continue;
    const fileId = typeof entry["m_FileID"] === "number" ? entry["m_FileID"] : 0;
    const pathId = typeof entry["m_PathID"] === "number" ? entry["m_PathID"] : 0;
    if (!pathId) continue;
    // The bone is named by its Transform's path id; the GameObject behind it carries the name.
    const bonePath = paths.get(pathId) ?? `Transform ${pathId}`;
    const name = bonePath.split("/").pop() ?? bonePath;
    if (fileId !== 0) {
      bones.push({ bone: name, path: `${bonePath} (in another file)`, slot: humanoidSlot(name) });
      continue;
    }
    void file;
    bones.push({ bone: name, path: bonePath, slot: humanoidSlot(name) });
  }
  return bones;
}

/** A mesh's own bounds, read straight from its tree, so a height is known even when its vertex data does not decode. */
function aabbSize(mesh: UnityObject): [number, number, number] {
  const aabb = mesh["m_LocalAABB"];
  if (!isObject(aabb)) return [0, 0, 0];
  const axis = (name: string, field: string): number => {
    const value = aabb[name];
    if (!isObject(value)) return 0;
    const raw = value[field];
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  };
  return [axis("m_Extent", "x") * 2, axis("m_Extent", "y") * 2, axis("m_Extent", "z") * 2];
}

/** The blend shapes a mesh carries, by their own names. */
function blendShapeNames(mesh: UnityObject): string[] {
  const shapes = mesh["m_Shapes"];
  if (!isObject(shapes)) return [];
  const list = shapes["shapes"] ?? shapes["m_Shapes"];
  if (!Array.isArray(list)) return [];
  const names: string[] = [];
  for (const raw of list as UnityValue[]) {
    if (!isObject(raw)) continue;
    const name = typeof raw["name"] === "string" ? raw["name"] : "";
    if (name) names.push(name);
    else names.push("(unnamed shape)");
  }
  return names;
}

/**
 * Read every skinned mesh in one avatar file, with the gaps named.
 *
 * A renderer with no mesh, a mesh with no bind poses, a bone with no humanoid slot and a mesh with no bounds each add
 * a sentence with the object it belongs to. None of them is silent, and none of them is patched with a stand-in.
 */
export function readAvatarBody(bytes: Uint8Array, path = "", decryptionKey?: Uint8Array): BodyRead {
  const opened = readSerializedFiles(bytes, path, decryptionKey);
  if (!opened.ok) return opened;
  const skinnedMeshes: SkinnedMesh[] = [];
  const problems: string[] = [];
  let rigBoneCount = 0;

  for (const { name, file } of opened.files) {
    const paths = transformPaths(file);
    const gameObjectNames = namesOf(file, UNITY_CLASS.gameObject);
    rigBoneCount += objectsOfClass(file, UNITY_CLASS.transform).length;
    const rendererObjects = objectsOfClass(file, 137);
    if (!rendererObjects.length) {
      problems.push(`${name} holds no SkinnedMeshRenderer, so its body cannot be drawn as a skinned mesh.`);
      continue;
    }
    for (const object of rendererObjects) {
      const where = `SkinnedMeshRenderer ${object.pathId} in ${name}`;
      if (!object.type.tree) {
        problems.push(`${where} has no type tree, so its mesh and bones were not read.`);
        continue;
      }
      let value: UnityObject;
      try {
        value = readObjectByTree(cursorOf(file, object), object.type.tree);
      } catch (error) {
        problems.push(`${where} could not be read: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const meshPointer = pointerField(value, "m_Mesh");
      if (!meshPointer) {
        problems.push(`${where} names no mesh, so it draws nothing.`);
        continue;
      }
      const meshObject = objectsOfClass(file, 43).find((entry) => entry.pathId === meshPointer.pathId);
      if (!meshObject?.type.tree) {
        problems.push(`${where} names mesh ${meshPointer.pathId}, which this file does not hold.`);
        continue;
      }
      let meshValue: UnityObject;
      try {
        meshValue = readObjectByTree(cursorOf(file, meshObject), meshObject.type.tree);
      } catch (error) {
        problems.push(`${where} names a mesh that could not be read: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const read = readMesh(meshValue);
      const meshName = stringField(meshValue, "m_Name") || `Mesh ${meshPointer.pathId}`;
      if (!read.ok) {
        problems.push(`${where} names “${meshName}”, which could not be decoded: ${read.reason}`);
      }
      const mesh = read.ok ? read.mesh : null;
      const bones = bonesOf(value, file, paths);
      const owner = pointerField(value, "m_GameObject");
      // The renderer sits on a GameObject, not a Transform, so its own name is what a person recognises.
      const ownerPath = owner
        ? (gameObjectNames.get(owner.pathId) || paths.get(owner.pathId) || `GameObject ${owner.pathId}`)
        : where;
      const bindPoses = mesh ? mesh.bindPoses.length / 16 : null;
      const shapes = blendShapeNames(meshValue);
      const meshProblems: string[] = [];
      if (!bones.length) meshProblems.push(`“${meshName}” names no bones, so it cannot follow a rig.`);
      if (mesh && bindPoses === 0) meshProblems.push(`“${meshName}” carries no bind pose, so its bones cannot move its vertices yet.`);
      // The mesh's own bounds are in the file whether or not its vertex data decodes, so the height is measured either way.
      const bounds = mesh ? mesh.bounds.size : aabbSize(meshValue);
      if (!mesh) meshProblems.push(`“${meshName}” has no readable vertex data, so its bind poses and triangles were not read.`);
      const size: [number, number, number] = [bounds[0], bounds[1], bounds[2]];
      if (size[1] <= 0) meshProblems.push(`“${meshName}” has no height in its bounds.`);
      const unslotted = bones.filter((bone) => !bone.slot).map((bone) => `${bone.bone} (${bone.path})`);
      if (unslotted.length) meshProblems.push(`Bones with no humanoid slot: ${unslotted.join(", ")}.`);
      skinnedMeshes.push({
        name: ownerPath.split("/").pop() || meshName,
        path: ownerPath,
        meshName,
        vertexCount: mesh?.vertexCount ?? 0,
        triangles: mesh?.triangles ?? 0,
        bones,
        bindPoses,
        blendShapes: shapes,
        size,
        heightMetres: size[1],
        problems: meshProblems,
      });
      for (const problem of meshProblems) problems.push(`${ownerPath}: ${problem}`);
    }
  }

  if (!skinnedMeshes.length && !problems.length) problems.push("This file holds no skinned mesh.");
  const tallest = skinnedMeshes.reduce<SkinnedMesh | null>((best, mesh) => (!best || mesh.heightMetres > best.heightMetres ? mesh : best), null);
  const bonesWithoutSlot = [...new Set(skinnedMeshes.flatMap((mesh) => mesh.bones.filter((bone) => !bone.slot).map((bone) => bone.bone)))];
  return {
    ok: true,
    body: {
      skinnedMeshes,
      problems,
      heightMetres: tallest && tallest.heightMetres > 0 ? tallest.heightMetres : null,
      rigBones: rigBoneCount,
      bonesWithoutSlot,
    },
  };
}

/** One sentence per avatar, for a report's first line: what the body is and how tall it is drawn. */
export function bodySentence(body: AvatarBody): string {
  if (!body.skinnedMeshes.length) return "This avatar has no skinned mesh, so there is no body to draw.";
  const meshes = body.skinnedMeshes.length;
  const bones = body.skinnedMeshes.reduce((sum, mesh) => sum + mesh.bones.length, 0);
  const height = body.heightMetres === null ? "height unknown" : `${body.heightMetres.toFixed(3)} m tall`;
  return `${meshes} skinned mesh${meshes === 1 ? "" : "es"}, ${bones} bone${bones === 1 ? "" : "s"}, ${height}.`;
}
