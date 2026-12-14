/**
 * Penteract VRChat Character Importer — the avatar's own materials, VC05.
 *
 * An avatar is not one colour. Its skin, hair, clothes and eyes are separate materials, usually on a toon shader with
 * its own texture, tint, cutout, cull mode and emission. This module reads them from the bundle and maps each one onto
 * a Penteract material:
 *
 * 1. **The properties.** Albedo texture with its tiling and offset, tint, transparency (`_Mode`, `_Surface`,
 *    `_Cutoff`), cull mode (so double-sided hair stays double-sided) and emission colour and map.
 * 2. **The shader families avatars use.** Poiyomi, lilToon, Unitychan, VRChat/Mobile, Unity Standard and unlit are
 *    named as families with the Penteract surface they become: a lit surface, a lit surface with toon shading, or an
 *    unlit one.
 * 3. **Every shader it cannot match, by name,** with the closest match that was used instead, so nothing becomes a
 *    flat colour without a word.
 * 4. **Every texture it cannot find, by property and id,** so a missing texture is a name and not a blank surface.
 *
 * The property table itself is read by the Unity core's `readMaterial`; this module names the family, resolves the
 * texture references to names, and turns each material into the record Penteract draws with.
 */
import {
  readMaterial,
  type CullMode,
  type Transparency,
  type UnityMaterial,
} from "../../unity-scene-importer/src/materials";
import {
  Cursor,
  UNITY_CLASS,
  objectBytes,
  objectsOfClass,
  objectField,
  pointerField,
  readObjectByTree,
  stringField,
  type SerializedFile,
  type SerializedObject,
  type UnityObject,
} from "./unity-core";

/** The shader families avatars actually arrive with, and the Penteract surface each becomes. */
export type ShaderFamily =
  | "poiyomi"
  | "liltoon"
  | "unitychan"
  | "vrchat-mobile"
  | "standard"
  | "unlit"
  | "unknown";

/** The Penteract surface a family is drawn with. Toon is a lit surface with toon shading; unlit ignores light. */
export type PenteractSurface = "lit" | "toon" | "unlit";

export interface ShaderMatch {
  readonly family: ShaderFamily;
  readonly surface: PenteractSurface;
  readonly mapped: boolean;
  /** One sentence for the report. Empty when the shader was matched. */
  readonly note: string;
}

const FAMILY_HINTS: readonly { family: ShaderFamily; surface: PenteractSurface; hints: readonly string[] }[] = [
  { family: "poiyomi", surface: "toon", hints: ["poiyomi", "poi/toon", "poi/"] },
  { family: "liltoon", surface: "toon", hints: ["liltoon", "lil/", "liltoon/"] },
  { family: "unitychan", surface: "toon", hints: ["unitychan", "unity-chan", "unitychan toon"] },
  { family: "vrchat-mobile", surface: "lit", hints: ["vrchat/mobile"] },
  { family: "standard", surface: "lit", hints: ["standard", "universal render pipeline/lit", "urp/lit"] },
  { family: "unlit", surface: "unlit", hints: ["unlit", "vrchat/unlit", "sprites/"] },
];

/**
 * Name the shader's family and the Penteract surface it becomes.
 *
 * A shader no family matches is reported by its full name, with the closest surface that was used: unlit when the name
 * says unlit, otherwise toon when it says toon or anime, otherwise lit.
 */
export function matchShader(shader: string): ShaderMatch {
  const lower = shader.trim().toLowerCase();
  if (!lower) {
    return {
      family: "unknown",
      surface: "lit",
      mapped: false,
      note: "the material names no shader; it is drawn with Penteract's lit surface",
    };
  }
  // Most specific first, so `vrchat/mobile/toon standard` is the mobile family and not the standard one.
  for (const entry of FAMILY_HINTS) {
    if (entry.hints.some((hint) => lower.includes(hint))) {
      // A mobile shader can be lit or unlit, and its own name says which; the family stays the mobile one.
      const surface = /unlit/.test(lower) ? "unlit" : entry.surface;
      return { family: entry.family, surface, mapped: true, note: "" };
    }
  }
  const surface: PenteractSurface = /unlit/.test(lower) ? "unlit" : /toon|anime|cel/.test(lower) ? "toon" : "lit";
  return {
    family: "unknown",
    surface,
    mapped: false,
    note: `the shader is “${shader.trim()}”, which this build has no family for; drawn as ${surface === "lit" ? "Penteract's lit surface" : surface === "toon" ? "Penteract's toon surface" : "an unlit surface"}`,
  };
}

export interface MaterialTexture {
  /** The shader property, e.g. `_MainTex` or `_Cutout`. */
  readonly property: string;
  /** The texture's name, or `null` when the bundle does not contain the texture the material names. */
  readonly texture: string | null;
  readonly tiling: readonly [number, number];
  readonly offset: readonly [number, number];
}

export interface AvatarMaterial {
  readonly name: string;
  readonly shader: string;
  readonly family: ShaderFamily;
  readonly surface: PenteractSurface;
  readonly mapped: boolean;
  /** The tint, red green blue alpha, in 0 to 1. */
  readonly colour: readonly [number, number, number, number];
  readonly transparency: Transparency;
  /** The alpha below which a cutout material does not draw. `null` when the material is not a cutout. */
  readonly alphaCutoff: number | null;
  /** True when both faces draw, which is how hair is usually set up. */
  readonly doubleSided: boolean;
  readonly emission: readonly [number, number, number] | null;
  readonly tiling: readonly [number, number];
  readonly offset: readonly [number, number];
  readonly textures: readonly MaterialTexture[];
  /** Gaps for this material, by name: an unmatched shader, a missing texture. */
  readonly problems: readonly string[];
}

export interface AvatarMaterialAccess {
  readonly materials: readonly AvatarMaterial[];
  /** Every gap across the avatar, by name, so no material can hide one. */
  readonly problems: readonly string[];
  readonly unmatchedShaders: readonly string[];
  readonly missingTextures: readonly string[];
  /** One sentence for the panel. */
  readonly sentence: string;
}

export type MaterialsRead =
  | { readonly ok: true; readonly access: AvatarMaterialAccess }
  | { readonly ok: false; readonly message: string };

const isObject = (value: unknown): value is UnityObject =>
  !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);

function cursorOf(file: SerializedFile, object: SerializedObject): Cursor {
  return new Cursor(objectBytes(file, object), { littleEndian: file.header.endianness === "little" });
}

/** Every texture env the material stores, in the order the shader declares them. */
function textureEntries(object: UnityObject): { property: string; pointer: number | null; tiling: [number, number]; offset: [number, number] }[] {
  const saved = objectField(object, "m_SavedProperties") ?? object;
  const entries = saved["m_TexEnvs"];
  if (!Array.isArray(entries)) return [];
  const rows: { property: string; pointer: number | null; tiling: [number, number]; offset: [number, number] }[] = [];
  for (const raw of entries) {
    if (!isObject(raw)) continue;
    const first = raw["first"];
    const property = typeof first === "string" ? first : stringField(objectField(raw, "first") ?? {}, "name");
    const second = objectField(raw, "second");
    if (!property || !second) continue;
    const pointer = pointerField(second, "m_Texture");
    const scale = objectField(second, "m_Scale");
    const offset = objectField(second, "m_Offset");
    rows.push({
      property,
      pointer: pointer?.pathId ?? null,
      tiling: [scale ? Number(scale["x"] ?? 1) : 1, scale ? Number(scale["y"] ?? 1) : 1],
      offset: [offset ? Number(offset["x"] ?? 0) : 0, offset ? Number(offset["y"] ?? 0) : 0],
    });
  }
  return rows;
}

/**
 * Turn one material object into record Penteract draws with.
 *
 * `textures` maps a texture's path id to its name, as the whole bundle holds them; an id that is not in it is a
 * texture this bundle does not contain, and it is named by its property and id.
 */
export function readAvatarMaterial(
  object: UnityObject,
  shaderName: string,
  textures: ReadonlyMap<number, string> = new Map(),
): AvatarMaterial {
  const read: UnityMaterial = readMaterial(object, shaderName);
  const match = matchShader(shaderName);
  const entries = textureEntries(object).map((entry) => ({
    property: entry.property,
    texture: entry.pointer != null ? (textures.get(entry.pointer) ?? null) : null,
    tiling: entry.tiling,
    offset: entry.offset,
  }));
  const problems: string[] = [];
  if (!match.mapped) problems.push(`material “${read.name || "unnamed"}”: ${match.note}`);
  for (const entry of textureEntries(object)) {
    if (entry.pointer == null) continue;
    if (textures.has(entry.pointer)) continue;
    problems.push(
      `material “${read.name || "unnamed"}” names texture ${entry.pointer} for ${entry.property}, and this bundle does not contain it`,
    );
  }
  const cutout = read.transparency === "cutout";
  return {
    name: read.name || "Material",
    shader: shaderName,
    family: match.family,
    surface: match.surface,
    mapped: match.mapped,
    colour: read.color,
    transparency: read.transparency,
    alphaCutoff: cutout ? read.cutoff : null,
    doubleSided: read.cull === "none" || read.cull === "front",
    emission: read.emission,
    tiling: read.tiling,
    offset: read.offset,
    textures: entries,
    problems,
  };
}

/** The name of every Shader in the file, by its path id. */
function shaderNames(file: SerializedFile): Map<number, string> {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, UNITY_CLASS.shader)) {
    if (!object.type.tree) continue;
    try {
      const value = readObjectByTree(cursorOf(file, object), object.type.tree);
      const parsed = objectField(value, "m_ParsedForm");
      const name = (parsed && stringField(parsed, "m_Name")) || stringField(value, "m_Name");
      if (name) names.set(object.pathId, name);
    } catch {
      // A shader whose name will not decode keeps its material unnamed by shader, which the report shows.
    }
  }
  return names;
}

/** The name of every texture in the file, by its path id. */
function textureNames(file: SerializedFile): Map<number, string> {
  const names = new Map<number, string>();
  for (const object of objectsOfClass(file, UNITY_CLASS.texture)) {
    if (!object.type.tree) continue;
    try {
      const name = stringField(readObjectByTree(cursorOf(file, object), object.type.tree), "m_Name");
      if (name) names.set(object.pathId, name);
    } catch {
      // An unnamed texture is still a texture; only its own name is lost.
    }
  }
  return names;
}

/** Read every material in the bundle, name every gap, and say what the avatar will look like. */
export function readAvatarMaterials(file: SerializedFile): MaterialsRead {
  const shaders = shaderNames(file);
  const textures = textureNames(file);
  const materials: AvatarMaterial[] = [];
  for (const object of objectsOfClass(file, UNITY_CLASS.material)) {
    if (!object.type.tree) continue;
    try {
      const value = readObjectByTree(cursorOf(file, object), object.type.tree);
      const shader = pointerField(value, "m_Shader");
      const shaderName = shader ? (shaders.get(shader.pathId) ?? "") : "";
      materials.push(readAvatarMaterial(value, shaderName, textures));
    } catch {
      materials.push({
        name: `Material ${object.pathId}`,
        shader: "",
        family: "unknown",
        surface: "lit",
        mapped: false,
        colour: [1, 1, 1, 1],
        transparency: "opaque",
        alphaCutoff: null,
        doubleSided: false,
        emission: null,
        tiling: [1, 1],
        offset: [0, 0],
        textures: [],
        problems: [`material ${object.pathId} could not be read, so it is drawn as a plain lit surface`],
      });
    }
  }
  if (!materials.length) return { ok: false, message: "this avatar has no materials, so nothing could be read" };
  const problems = materials.flatMap((material) => material.problems);
  const unmatchedShaders = materials.filter((material) => !material.mapped).map((material) => material.shader || "(no shader)");
  const missingTextures = materials.flatMap((material) =>
    material.textures.filter((entry) => !entry.texture).map((entry) => `${material.name} ${entry.property}`),
  );
  const families = [...new Set(materials.map((material) => material.family))];
  return {
    ok: true,
    access: {
      materials,
      problems,
      unmatchedShaders: [...new Set(unmatchedShaders)],
      missingTextures,
      sentence: `${materials.length} material${materials.length === 1 ? "" : "s"} on ${families.join(", ")}${unmatchedShaders.length ? `, ${unmatchedShaders.length} shader${unmatchedShaders.length === 1 ? "" : "s"} by name` : ""}${missingTextures.length ? `, ${missingTextures.length} missing texture${missingTextures.length === 1 ? "" : "s"}` : ""}.`,
    },
  };
}

/** The record Penteract draws one material with. */
export interface PenteractMaterialRecord {
  readonly name: string;
  readonly surface: PenteractSurface;
  readonly baseColor: readonly [number, number, number];
  readonly opacity: number;
  readonly alphaCutoff: number | null;
  readonly doubleSided: boolean;
  readonly emissive: readonly [number, number, number] | null;
  readonly tiling: readonly [number, number];
  readonly offset: readonly [number, number];
  readonly albedo: string | null;
  readonly cull: CullMode;
}

export function penteractMaterialRecord(material: AvatarMaterial): PenteractMaterialRecord {
  const albedo = material.textures.find((entry) => /maintex|basemap|albedo|diffuse|tex$/i.test(entry.property))?.texture ?? null;
  const alpha = material.colour[3];
  return {
    name: material.name,
    surface: material.surface,
    baseColor: [material.colour[0], material.colour[1], material.colour[2]],
    // A cutout keeps its tint, because the texture's own alpha does the cutting; a blend uses the tint's alpha.
    opacity: material.transparency === "blend" ? alpha : 1,
    alphaCutoff: material.alphaCutoff,
    doubleSided: material.doubleSided,
    emissive: material.emission,
    tiling: material.tiling,
    offset: material.offset,
    albedo,
    cull: material.doubleSided ? "none" : "back",
  };
}
