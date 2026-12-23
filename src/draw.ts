/**
 * VC04's drawn half — an avatar becomes a skinned GLB through the Unity core's existing writer.
 *
 * The editor already draws skinned models: a player model and a prefab are GLB files whose bones the renderer drives.
 * So drawing an avatar is one conversion, not a second renderer: the bundle goes through the core's own
 * `importUnityBundle`, which reads the `SkinnedMeshRenderer` (class 137) and its bones, and `buildSceneGlb`, which writes
 * `JOINTS_0`, `WEIGHTS_0`, `inverseBindMatrices` and one node per bone.
 *
 * Two rules hold here:
 *
 * 1. **True size.** The height is measured from the file's own POSITION bounds, in metres. Nothing is scaled, ever.
 * 2. **A skin that cannot bend is said out loud.** The core reports every skin it drew in bind pose with its reason; each
 *    becomes a line with the object's path, so a row can show it instead of a silently frozen avatar.
 */
import { importUnityBundle } from "../../unity-scene-importer/src/import";

export interface AvatarDrawing {
  readonly glb: Uint8Array;
  /** The avatar's own height in metres, from its POSITION accessor bounds. `null` when the file has no vertices. */
  readonly heightMetres: number | null;
  /** How many skinned meshes the core wrote, and how many of them can bend. */
  readonly skins: number;
  readonly bentSkins: number;
  /** One line per gap, each naming the object it belongs to. */
  readonly problems: readonly string[];
}

export type AvatarDraw = { readonly ok: true; readonly drawing: AvatarDrawing } | { readonly ok: false; readonly message: string };

interface GlbJson {
  readonly meshes?: readonly {
    readonly primitives?: readonly {
      readonly attributes?: Record<string, number>;
    }[];
  }[];
  readonly accessors?: readonly {
    readonly bufferView?: number;
    readonly byteOffset?: number;
    readonly count?: number;
    readonly type?: string;
    readonly min?: readonly number[];
    readonly max?: readonly number[];
  }[];
  readonly bufferViews?: readonly { readonly byteOffset?: number; readonly byteLength?: number }[];
}

/** The GLB's JSON chunk, read as data. A file that will not parse is a refusal, not a guess. */
function glbJson(bytes: Uint8Array): GlbJson | null {
  if (bytes.length < 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x4654_6c67) return null;
  const length = view.getUint32(12, true);
  if (20 + length > bytes.length) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))) as GlbJson;
  } catch {
    return null;
  }
}

/**
 * The file's own height: the vertical extent of every `POSITION` vertex, read from the binary chunk.
 *
 * The accessors' `min`/`max` are used when they are there and the vertices themselves when they are not, so a writer
 * that leaves them out does not become a model with an unknown size.
 */
/** The GLB's binary chunk, where the vertices are. */
function glbBinary(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 28) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  const start = 20 + jsonLength;
  if (start + 8 > bytes.length) return null;
  const length = view.getUint32(start, true);
  if (start + 8 + length > bytes.length) return null;
  return bytes.subarray(start + 8, start + 8 + length);
}

function heightOf(json: GlbJson, bin: Uint8Array): number | null {
  const accessors = json.accessors ?? [];
  let low: number | null = null;
  let high: number | null = null;
  const see = (y: number): void => {
    if (!Number.isFinite(y)) return;
    low = low === null ? y : Math.min(low, y);
    high = high === null ? y : Math.max(high, y);
  };
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const index = primitive.attributes?.["POSITION"];
      if (typeof index !== "number") continue;
      const accessor = accessors[index];
      if (!accessor) continue;
      const min = accessor.min?.[1];
      const max = accessor.max?.[1];
      if (typeof min === "number" && typeof max === "number") {
        see(min);
        see(max);
        continue;
      }
      const view = json.bufferViews?.[accessor.bufferView ?? -1];
      const count = accessor.count ?? 0;
      if (!view || !count || accessor.type !== "VEC3") continue;
      const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
      if (start + count * 12 > bin.length) continue;
      const data = new DataView(bin.buffer, bin.byteOffset + start, count * 12);
      for (let vertex = 0; vertex < count; vertex += 1) see(data.getFloat32(vertex * 12 + 4, true));
    }
  }
  if (low === null || high === null || high <= low) return null;
  return high - low;
}

/**
 * Draw one avatar: bundle bytes in, one skinned GLB out, at the file's own size.
 *
 * Nothing is placed and nothing is scaled here; the caller hands the GLB to the loader it already uses for player models
 * and prefabs, which is what puts the avatar in the viewport.
 */
export function drawAvatar(bytes: Uint8Array, path = "", decryptionKey?: Uint8Array): AvatarDraw {
  if (!bytes.length) return { ok: false, message: "The avatar file is empty, so there is nothing to draw." };
  let read: ReturnType<typeof importUnityBundle>;
  try {
    read = importUnityBundle(bytes, { name: path, ...(decryptionKey ? { decryptionKey } : {}) });
  } catch (error) {
    return {
      ok: false,
      message: `${path || "The avatar file"} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!read.ok) return { ok: false, message: `${path || "The avatar file"} was not drawn: ${read.message}` };
  const glb = read.glb?.bytes ?? new Uint8Array(0);
  if (!glb.length) return { ok: false, message: `${path || "The avatar file"} produced no model, so nothing was drawn.` };
  const json = glbJson(glb);
  const bin = glbBinary(glb);
  const skins = json ? (json as GlbJson & { skins?: unknown[] }).skins?.length ?? 0 : 0;
  // The core names each skin it could not bend with the object's path and its reason; those lines reach the report.
  const problems = (read.report?.missing ?? [])
    .filter((entry) => entry.kind === "mesh")
    .map((entry) => `${entry.path}: ${entry.reason}`);
  const bentSkins = skins - problems.length;
  return {
    ok: true,
    drawing: {
      glb,
      heightMetres: json && bin ? heightOf(json, bin) : null,
      skins,
      bentSkins: Math.max(0, bentSkins),
      problems,
    },
  };
}

/**
 * The same model with its skin taken out, for a prop.
 *
 * A prop in this editor is a static mesh, and the path that drives bones is the player-model path. A skinned GLB handed to
the prop loader has its vertices in the bind pose already, so dropping the skin draws exactly the pose the file was bound
in: the body looks right standing still, and the skin stays in the file that the player-model path will use.
 */
export function bindPoseGlb(glb: Uint8Array): Uint8Array {
  const json = glbJson(glb);
  const bin = glbBinary(glb);
  if (!json || !bin) return glb;
  const data = json as GlbJson & { skins?: unknown; nodes?: { skin?: number }[]; scenes?: unknown };
  delete data.skins;
  for (const node of data.nodes ?? []) delete node.skin;
  for (const mesh of data.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const attributes = primitive.attributes as Record<string, number> | undefined;
      if (!attributes) continue;
      delete attributes["JOINTS_0"];
      delete attributes["WEIGHTS_0"];
    }
  }
  return rebuildGlb(data as GlbJson, bin);
}

/** A GLB from a JSON chunk and a binary chunk, each padded to four bytes as the format requires. */
function rebuildGlb(json: GlbJson, bin: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (text.length % 4)) % 4;
  const binPad = (4 - (bin.length % 4)) % 4;
  const jsonLength = text.length + jsonPad;
  const binLength = bin.length + binPad;
  const total = 12 + 8 + jsonLength + 8 + binLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x4654_6c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f_534a, true);
  out.set(text, 20);
  for (let index = 0; index < jsonPad; index += 1) out[20 + text.length + index] = 0x20;
  const binStart = 20 + jsonLength;
  view.setUint32(binStart, binLength, true);
  view.setUint32(binStart + 4, 0x004e_4942, true);
  out.set(bin, binStart + 8);
  return out;
}

/** One sentence for a row or a notice: what was drawn, how tall, and what cannot bend. */
export function drawingSentence(drawing: AvatarDrawing): string {
  const height = drawing.heightMetres === null ? "height unknown" : `${drawing.heightMetres.toFixed(3)} m tall`;
  const skin = drawing.skins === 0
    ? "no skinned mesh"
    : `${drawing.skins} skinned mesh${drawing.skins === 1 ? "" : "es"}, ${drawing.bentSkins} can bend`;
  const problems = drawing.problems.length ? ` ${drawing.problems.length} could not bend: ${drawing.problems.slice(0, 2).join(" ")}` : "";
  return `Drew ${height} with ${skin}.${problems}`;
}
