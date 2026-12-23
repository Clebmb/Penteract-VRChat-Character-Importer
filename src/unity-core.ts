/**
 * Penteract VRChat Character Importer — the Unity reading core, behind one narrow door.
 *
 * VRChat avatars are Unity asset bundles, and Penteract already reads those in
 * `plugins/unity-scene-importer/` (UnityFS, SerializedFile, type trees, meshes, textures, materials). This plugin
 * does not rebuild any of it: every import below is the core's own export, so a fix in the core reaches this plugin
 * and there is still exactly one reader of the format.
 *
 * Only what this plugin uses is re-exported, so the interface it depends on is small and reviewable. If the core is
 * not present, this file is the one place that fails, not every module.
 */
export { Cursor, UnityFormatError, startsWith } from "../../unity-scene-importer/src/binary";
export {
  UNITY_CLASS,
  className,
  findObject,
  objectBytes,
  objectsOfClass,
  readSerializedFile,
  readSerializedHeader,
  type SerializedFile,
  type SerializedObject,
} from "../../unity-scene-importer/src/serialized-file";
export {
  field,
  numberField,
  objectField,
  pointerField,
  readObjectByTree,
  stringField,
  type UnityObject,
  type UnityValue,
} from "../../unity-scene-importer/src/type-tree";
export { readMesh, type MeshRead, type UnityMesh } from "../../unity-scene-importer/src/mesh";
export {
  isSerializedFile,
  isUnityFs,
  nodeBytes,
  openUnityFs,
  readUnityFsHeader,
  type UnityFsArchive,
  type UnityFsNode,
} from "../../unity-scene-importer/src/unityfs";
export {
  VRCHAT_UNITYCN_SALT,
  decryptUnityCnBlock,
  deriveVrchatWorldKey,
  parseUnityCnKey,
  vrchatBlueprintIdIn,
} from "../../unity-scene-importer/src/unity-cn";
