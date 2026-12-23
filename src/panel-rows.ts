/**
 * The VRChat panel's rows, handed to the editor's local-row desk.
 *
 * A row carries the avatar's name, the numbers a person chooses by, and the one problem when there is one. It also
 * carries a picture of its own body: the bundle is drawn once when the row is built, and the drawn model's own triangles
 * become a 96 by 96 PNG. A body that cannot be drawn carries the reason instead of a blank frame or a stand-in.
 */
import {
  PLUGIN_LOCAL_ROWS_LIMITS,
  pluginLocalRows,
  registerPluginLocalRowFiller,
  registerPluginLocalRowPress,
  type PluginLocalRow,
  type PluginLocalRowFill,
  type PluginLocalRowSource,
} from "../../../src/plugins/local-rows";
import { listAvatars } from "./listing";
import { sniffAvatarMagic } from "./avatar-cache";
import { bindPoseGlb, drawAvatar } from "./draw";
import { thumbnailFromGlb } from "./thumbnail";

/** How many rows of one list get a picture, because each picture draws a whole body once. */
export const PICTURE_ROWS = 8;

/** Pictures are drawn once per file and kept, so re-opening a folder does not redraw every body. */
const pictureCache = new Map<string, { readonly picture: string | null; readonly note: string }>();

/**
 * The picture for one avatar file, drawn from its own body.
 *
 * A file whose body cannot be drawn gets the reason as its note. The reason is the drawing's own words, so a person
 * reads why rather than seeing an empty frame.
 */
export function pictureForAvatar(path: string, bytes: Uint8Array, draw: boolean = true): { picture: string | null; note: string } {
  const key = `${path}:${bytes.byteLength}`;
  const cached = pictureCache.get(key);
  if (cached) return cached;
  if (!draw) return { picture: null, note: "no picture: pictures are drawn for the first rows of a folder only" };
  const drawn = drawAvatar(bytes, path);
  if (!drawn.ok) {
    const answer = { picture: null, note: `no picture: ${drawn.message}` };
    pictureCache.set(key, answer);
    return answer;
  }
  const thumbnail = thumbnailFromGlb(bindPoseGlb(drawn.drawing.glb));
  const answer = thumbnail.ok
    ? { picture: thumbnail.dataUrl, note: `the picture shows ${thumbnail.sentence}` }
    : { picture: null, note: `no picture: ${thumbnail.reason}` };
  pictureCache.set(key, answer);
  return answer;
}

/** This plugin's id, as the desk and the panel use it. */
export const AVATAR_PLUGIN_ID = "vrchat.character-importer";

/** An avatar bundle is told by its first bytes: `UnityFS`, or a bare SerializedFile. Never by its extension. */
export function looksLikeAvatarBundle(bytes: Uint8Array): boolean {
  const magic = sniffAvatarMagic(bytes);
  return magic === "unityfs" || magic === "serialized-file";
}

/** Rows for a list of avatar files, in the order they were given. */
/** The bytes each listed row was built from, so its button can place that exact file without a second read. */
const rowBytes = new Map<string, { readonly path: string; readonly name: string; readonly bytes: Uint8Array }>();

function avatarRowsFromListing(
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  listingRows: ReturnType<typeof listAvatars>["rows"],
): PluginLocalRow[] {
  const byPath = new Map(files.map((file) => [file.path, file.bytes]));
  return listingRows.map((row, index) => {
    const bytes = byPath.get(row.path);
    if (bytes) rowBytes.set(row.id, { path: row.path, name: row.name, bytes });
    const painted = bytes
      ? pictureForAvatar(row.path, bytes, index < PICTURE_ROWS)
      : { picture: null, note: `no picture: ${row.pictureReason}` };
    const parts = [`${row.heightMetres === null ? "height unknown" : `${row.heightMetres.toFixed(3)} m`}`];
    parts.push(`${row.meshes} mesh${row.meshes === 1 ? "" : "es"}`);
    parts.push(`${row.bones} bone${row.bones === 1 ? "" : "s"}`);
    if (row.problem) parts.push(row.problem);
    return {
      id: row.id,
      title: row.name,
      subtitle: `${parts.join(" · ")} · ${row.path}`,
      picture: painted.picture,
      pictureNote: painted.note,
      action: { id: "place", label: "Place" },
    };
  });
}

export function avatarRows(files: readonly { readonly path: string; readonly bytes: Uint8Array }[]): PluginLocalRow[] {
  return avatarRowsFromListing(files, listAvatars(files).rows);
}

/**
 * The filler: one row per avatar the picked folder (or file) holds, and one sentence when there is nothing to list.
 *
 * Every file's first bytes are checked, so a texture or a licence beside the avatars is skipped without a message and a
 * folder with no avatar says so in one line instead of opening empty.
 */
export function avatarRowFiller(source: PluginLocalRowSource): PluginLocalRowFill {
  const files = source.folder?.files ?? (source.file ? [source.file] : []);
  const where = source.folder ? `“${source.folder.name}”` : "this file";
  const bundles = files.filter((file) => looksLikeAvatarBundle(file.bytes));
  if (!bundles.length)
    return {
      rows: [],
      note: `No avatar bundle in ${where}: ${files.length} file${files.length === 1 ? " was" : "s were"} checked and none starts with “UnityFS”.`,
    };
  const listed = bundles.slice(0, PLUGIN_LOCAL_ROWS_LIMITS.rows);
  const listedFiles = listed.map((file) => ({ path: file.path, bytes: file.bytes }));
  const listing = listAvatars(listedFiles);
  const rows = avatarRowsFromListing(listedFiles, listing.rows);
  const left = bundles.length - listed.length;
  if (!rows.length && listing.refused.length) {
    const reasons = [...new Set(listing.refused.map((entry) => entry.reason))].slice(0, 2).join(" ");
    return {
      rows: [],
      note: `${bundles.length} avatar bundle${bundles.length === 1 ? "" : "s"} in ${where}, but no avatar row could be built: ${reasons}`,
    };
  }
  return {
    rows,
    note: left
      ? `${bundles.length} avatar bundles in ${where}; the first ${listed.length} are shown, ${left} more are not.`
      : `${bundles.length} avatar bundle${bundles.length === 1 ? "" : "s"} in ${where}.`,
  };
}

/** Fill the desk for this plugin. Replaces the whole list, so a new read never mixes two answers. */
export function showAvatarRows(
  pluginId: string,
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
): readonly PluginLocalRow[] {
  const rows = avatarRows(files);
  pluginLocalRows.set(pluginId, rows);
  return rows;
}

/**
 * The row's button: draw and place **that** row's avatar through the editor's own prefab registry.
 *
 * The bytes are the ones the row was listed from, so the file is read once. A refusal answers with its reason, which the
 * panel shows beside the row; an avatar whose skin cannot bend still places, and says so.
 */
async function placeRow(rowId: string, editor: unknown): Promise<string | null> {
  const held = rowBytes.get(rowId);
  if (!held) return "That row's file is no longer held; scan the folder again.";
  const { placeAvatar } = await import("./place");
  const placed = await placeAvatar(editor as Parameters<typeof placeAvatar>[0], {
    name: held.name,
    path: held.path,
    bytes: held.bytes,
  });
  if (!placed.ok) return placed.message;
  const gaps = placed.placed.problems.length ? ` ${placed.placed.problems.join(" ")}` : "";
  return `${placed.placed.sentence}${gaps}`;
}

/** Linked into the build by `src/plugins/local-row-bundles.ts`, so the desk fills without the package running code. */
registerPluginLocalRowFiller(AVATAR_PLUGIN_ID, avatarRowFiller);
registerPluginLocalRowPress(AVATAR_PLUGIN_ID, placeRow);
