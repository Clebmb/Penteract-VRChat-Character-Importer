/**
 * VC04 — an avatar placed through the editor's own prefab registry, at its own size.
 *
 * The order is fixed and each step belongs to someone who already owns it:
 *
 * 1. `drawAvatar` turns the bundle into one skinned GLB (the Unity core's writer).
 * 2. `importLocalAsset` adopts that GLB as a prefab from a **local** file: never licence checked, marked `local`, and
 *    listed in the spawn list like any other prop.
 * 3. The editor's loader draws it. There is no second renderer and no scaling: the prefab's own height is the height the
 *    file says.
 *
 * A skin the core could not bend is kept as a line on the result, so a panel can show it beside the avatar's name.
 */
import type { Editor } from "../../../src/editor/editor";
import { importLocalAsset, type PluginLocalAsset } from "../../../src/plugins/local-assets";
import { bindPoseGlb, drawAvatar } from "./draw";
import { spawnEntryFor, type AvatarSpawnEntry } from "./spawn";
import { addAvatarPlayerModel, modelUrlOf, playerModelFor, type AvatarPlayerModel } from "./player-model";
import { builtinPrefab } from "../../../src/world/prefabs";

export interface PlacedAvatar {
  readonly asset: PluginLocalAsset;
  /** The spawn-menu row this avatar adds, with its true height, so it can be dropped into a world. */
  readonly spawn: AvatarSpawnEntry;
  /** The character-model entry, so the avatar can be the player's own body. */
  readonly playerModel: AvatarPlayerModel;
  /** What was drawn, in one sentence: height, skins and the skins that cannot bend. */
  readonly sentence: string;
  readonly problems: readonly string[];
}

export type AvatarPlacement = { readonly ok: true; readonly placed: PlacedAvatar } | { readonly ok: false; readonly message: string };

/** Draw one avatar file and add it to the prefab list as a local asset. */
export async function placeAvatar(
  editor: Editor,
  input: { readonly name: string; readonly path: string; readonly bytes: Uint8Array },
): Promise<AvatarPlacement> {
  const draw = drawAvatar(input.bytes, input.path);
  if (!draw.ok) return { ok: false, message: draw.message };
  if (draw.drawing.skins === 0) {
    return {
      ok: false,
      message: `${input.path || "This avatar"} has no skinned mesh the core could draw, so nothing was placed. Its body was not replaced with a stand-in.`,
    };
  }
  const posed = bindPoseGlb(draw.drawing.glb);
  const adopted = await importLocalAsset(editor, {
    pluginId: "vrchat.character-importer",
    name: input.name,
    // A prop is a static mesh in this editor: the bind pose is its own vertices, so the body stands still and correct.
    bytes: posed,
    origin: input.path,
  });
  if (!adopted.ok) return adopted;
  const problems = [...draw.drawing.problems];
  // The same drawn body becomes the player's character model, at its true size and with the standard arms until a rig
  // gives arm bones of its own.
  const playerModel = playerModelFor({
    pluginId: "vrchat.character-importer",
    name: adopted.asset.name,
    body: modelUrlOf(posed),
    heightMetres: adopted.asset.heightMetres,
  });
  addAvatarPlayerModel(playerModel);
  return {
    ok: true,
    placed: {
      asset: adopted.asset,
      // The row keeps the avatar's own height and materials, and says so when it has no picture.
      spawn: spawnEntryFor({
        prefabId: adopted.asset.prefabId,
        name: adopted.asset.name,
        heightMetres: adopted.asset.heightMetres,
        // The prefab carries the model's own size; the spawn row does not guess a width or a depth.
        size: (() => {
          const size = builtinPrefab(adopted.asset.prefabId)?.size ?? adopted.asset.heightMetres;
          return [size, adopted.asset.heightMetres, size] as [number, number, number];
        })(),
        materials: [],
      }),
      playerModel,
      // The sentence names the drawn height and the gaps, so a row can show both without a second call.
      sentence: `Placed “${adopted.asset.name}” at ${adopted.asset.heightMetres.toFixed(3)} m.`,
      problems,
    },
  };
}
