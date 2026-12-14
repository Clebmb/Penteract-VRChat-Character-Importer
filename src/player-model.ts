/**
 * Penteract VRChat Character Importer — VC10: the avatar as the player's own character model.
 *
 * Penteract's player model is two GLB files — first-person arms and a third-person body — plus a thumbnail, an id and
 * a scale (`src/world/player-appearance.ts`). This module turns a placed avatar into exactly that record:
 *
 * 1. **The list.** The avatar is added to the character model list with its own name, and a height line so a body that is
 *    very tall or very short is chosen with its true size known. Its scale is always 1: nothing is made bigger or
 *    smaller to fit.
 * 2. **Third person.** The body is the drawn avatar, so the player's body is the avatar at its own height with its own
 *    materials.
 * 3. **First person.** The view uses the avatar's own eye height: the descriptor's view position first, then the
 *    descriptor's eye height, then Penteract's own eye height for a body that tall. The arms are the avatar's where the
 *    rig gives arm bones; otherwise the standard arms are used and one line says so.
 *
 * Registering is the editor's own `registerPluginPlayerModel`, so an unload removes exactly this model and no built-in
 * is ever replaced.
 */
import { registerPluginPlayerModel, type PlayerModelDefinition } from "../../../src/world/player-appearance";
import { EYE_HEIGHT } from "../../../src/renderer/playtest-view";

/** The arms Penteract already ships, used when an avatar's rig gives no arm bones of its own. */
export const STANDARD_ARMS = "/models/player/dummy-arms.glb";
/** The picture Penteract already ships for a player model, used until a preview of a placed body is drawn. */
export const STANDARD_THUMBNAIL = "/models/player/robot-headshot.png";

export type EyeSource = "descriptor view position" | "descriptor eye height" | "Penteract's eye height for this height";
export type ArmsSource = "avatar" | "standard";

export interface AvatarPlayerModelInput {
  readonly pluginId: string;
  readonly name: string;
  /** A URL the editor's own loader can read for the third-person body: the drawn avatar. */
  readonly body: string;
  /** The avatar's own arms GLB, when the rig gives arm bones. */
  readonly arms?: string | null;
  /** A drawn picture; `null` when none was drawn. */
  readonly thumbnail?: string | null;
  /** The height the avatar is drawn at, in metres. */
  readonly heightMetres: number;
  /** The descriptor's view position Y — where the eyes sit in first person — when the file has it. */
  readonly viewPositionY?: number | null;
  /** The descriptor's own eye height, when the file has it. */
  readonly descriptorEyeHeight?: number | null;
}

export interface AvatarPlayerModel {
  readonly definition: PlayerModelDefinition & { readonly plugin: string };
  readonly heightMetres: number;
  /** The eye height the first-person view uses, in metres. */
  readonly eyeHeightMetres: number;
  readonly eyeSource: EyeSource;
  readonly armsSource: ArmsSource;
  /** One sentence for the list, naming the height and the eye height. */
  readonly sentence: string;
  /** One line when the standard arms are used, naming the rig gap. */
  readonly armsNote: string;
}

const slug = (name: string): string =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "avatar";

/** Penteract's own first-person eye height for a body of this height, which is what Play uses without a descriptor. */
export function penteractEyeHeight(heightMetres: number): number {
  return EYE_HEIGHT * (heightMetres / 1.8);
}

/**
 * The player model for an avatar.
 *
 * The eye height is the descriptor's view position when the file has one, because that is where VRChat puts the eyes;
 * then the descriptor's eye height; then Penteract's own eye height for a body this tall. The source is named, so a
 * view that is not the avatar's own is never presented as if it were.
 */
export function playerModelFor(input: AvatarPlayerModelInput): AvatarPlayerModel {
  const height = Number.isFinite(input.heightMetres) ? input.heightMetres : 0;
  const view = input.viewPositionY ?? null;
  const descriptorEye = input.descriptorEyeHeight ?? null;
  const eyeHeightMetres = view !== null ? view : descriptorEye !== null ? descriptorEye : penteractEyeHeight(height);
  const eyeSource: EyeSource =
    view !== null ? "descriptor view position" : descriptorEye !== null ? "descriptor eye height" : "Penteract's eye height for this height";
  const arms = input.arms ?? null;
  const armsSource: ArmsSource = arms ? "avatar" : "standard";
  const definition = {
    id: `${input.pluginId}:avatar/${slug(input.name)}`,
    name: input.name || "Avatar",
    body: input.body,
    arms: arms ?? STANDARD_ARMS,
    thumbnail: input.thumbnail ?? STANDARD_THUMBNAIL,
    // True size: the avatar is never scaled to fit Penteract's body.
    scale: 1,
    plugin: input.pluginId,
  };
  const armsNote = arms
    ? ""
    : "The first-person view uses the standard arms, because this avatar's rig gives no arm bones.";
  return {
    definition,
    heightMetres: height,
    eyeHeightMetres,
    eyeSource,
    armsSource,
    sentence: `${input.name || "Avatar"} — ${height.toFixed(2)} m tall — first person eyes at ${eyeHeightMetres.toFixed(2)} m (${eyeSource}).`,
    armsNote,
  };
}

/**
 * A URL the editor's loader can read for a model held in memory.
 *
 * A blob URL is used where the platform has one, because it keeps the bytes out of the page; a data URL is the fallback.
 * The model format is not guessed from the URL — a prefab's `modelFormat` carries that.
 */
export function modelUrlOf(bytes: Uint8Array): string {
  try {
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function" && typeof Blob === "function")
      return URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: "model/gltf-binary" }));
  } catch {
    // fall through to the data URL
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:model/gltf-binary;base64,${typeof btoa === "function" ? btoa(binary) : ""}`;
}

/** Add the model to the character model list. False means the editor refused it, which is named by the caller. */
export function addAvatarPlayerModel(model: AvatarPlayerModel): boolean {
  return registerPluginPlayerModel(model.definition);
}

/** What a picker shows for one row: the name and the height, in one line. */
export function playerModelRow(model: AvatarPlayerModel): { readonly id: string; readonly label: string; readonly detail: string } {
  return {
    id: model.definition.id,
    label: model.definition.name,
    detail: `${model.heightMetres.toFixed(2)} m tall, eyes at ${model.eyeHeightMetres.toFixed(2)} m${model.armsNote ? "; standard arms" : ""}.`,
  };
}
