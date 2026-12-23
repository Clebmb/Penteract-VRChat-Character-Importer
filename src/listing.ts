/**
 * Penteract VRChat Character Importer — one row per avatar, for the panel's list.
 *
 * The panel is data, so it cannot read a folder or draw a row by itself. What it can do is receive rows, and this
 * module builds them from the three readers that already exist: the descriptor, the rig and the body. A row carries
 * exactly what a person needs to choose an avatar, and every gap it finds becomes **one** line, in the row's own
 * words, so nothing is dropped and nothing is hidden behind a second click.
 *
 * A picture is not made here: a thumbnail has to be drawn from the body, and the drawn body waits for the Unity core's
 * skinned GLB writer. A row says `picture: null` and why, instead of showing a stand-in.
 */
import { readAvatarBundle, type AvatarDescriptor } from "./avatar-descriptor";
import { readAvatarBody } from "./body";
import { readAvatarRig } from "./rig";
import { fileBaseName } from "./avatar-cache";

export interface AvatarListingRow {
  /** Stable for one path and one size. */
  readonly id: string;
  /** The avatar's own name, else the file's name. Always present. */
  readonly name: string;
  /** The file on this PC. Always present. */
  readonly path: string;
  readonly sizeBytes: number;
  /** The height VRChat draws it at, in metres: the tallest skinned mesh, else the descriptor's eye height. */
  readonly heightMetres: number | null;
  readonly whichHeight: "mesh bounds" | "descriptor eye height" | "unknown";
  readonly meshes: number;
  readonly bones: number;
  readonly materials: number;
  readonly textures: number;
  /** One line for the row: the first thing that is wrong, or `""` when nothing is. */
  readonly problem: string;
  /** Every problem, by name, for the detail view. */
  readonly problems: readonly string[];
  /** A picture for the row, or `null` with the reason in `pictureReason`. */
  readonly picture: string | null;
  readonly pictureReason: string;
  readonly descriptor: AvatarDescriptor | null;
}

export interface AvatarListing {
  readonly rows: readonly AvatarListingRow[];
  /** Files that produced no row, each with the sentence that says why. */
  readonly refused: readonly { readonly path: string; readonly reason: string }[];
}

/** A short, stable id for a path and a size; the library uses the same rule. */
function rowId(path: string, sizeBytes: number): string {
  const text = `${path}\u0000${sizeBytes}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `vrchat-${hash.toString(16).padStart(8, "0")}`;
}

/** The first problem in a person's order of interest: the body, then the rig, then the descriptor. */
function firstProblem(body: readonly string[], rig: readonly string[], descriptor: readonly string[]): string {
  return body[0] ?? rig[0] ?? descriptor[0] ?? "";
}

/**
 * One row for one avatar file, or a refusal with the sentence that names it.
 *
 * The three readers run independently, so a file whose body reads but whose rig does not still becomes a row that says
 * what the rig is missing. Only a file that is not a bundle at all is refused.
 */
export function listAvatar(
  bytes: Uint8Array,
  path: string,
  sizeBytes = bytes.length,
  decryptionKey?: Uint8Array,
): { readonly ok: true; readonly row: AvatarListingRow } | { readonly ok: false; readonly reason: string } {
  const read = readAvatarBundle(bytes, path, decryptionKey);
  if (!read.ok) return { ok: false, reason: read.message };
  const body = readAvatarBody(bytes, path, decryptionKey);
  const rig = readAvatarRig(bytes, path, decryptionKey);
  const descriptor = read.read.avatars[0] ?? null;
  const heightFromMesh = body.ok ? body.body.heightMetres : null;
  const heightMetres = heightFromMesh ?? descriptor?.eyeHeight ?? null;
  const whichHeight: AvatarListingRow["whichHeight"] =
    heightFromMesh !== null ? "mesh bounds" : descriptor?.eyeHeight != null ? "descriptor eye height" : "unknown";
  const problems = [
    ...(body.ok ? body.body.problems : []),
    ...(rig.ok ? rig.problems : []),
    ...(rig.ok && rig.retarget.missing.length ? [`The rig has no bone for: ${rig.retarget.missing.join(", ")}.`] : []),
    ...read.read.problems,
    ...(descriptor ? descriptor.missing.map((field) => `The descriptor does not carry ${field}.`) : []),
  ];
  const fallbackName = fileBaseName(path).replace(/\.vrca$/i, "") || "Avatar";
  return {
    ok: true,
    row: {
      id: rowId(path, sizeBytes),
      name: descriptor?.name || fallbackName,
      path,
      sizeBytes,
      heightMetres,
      whichHeight,
      meshes: body.ok ? body.body.skinnedMeshes.length : 0,
      bones: rig.ok ? rig.bones.length : 0,
      materials: read.read.materials,
      textures: read.read.textures,
      problem: firstProblem(
        body.ok ? body.body.problems : [],
        rig.ok ? rig.problems : [],
        read.read.problems,
      ) || (rig.ok && rig.retarget.missing.length ? `The rig has no bone for: ${rig.retarget.missing.join(", ")}.` : ""),
      problems,
      picture: null,
      pictureReason:
        "A picture is drawn from the body, and the drawn body waits for the Unity core's skinned GLB writer.",
      descriptor,
    },
  };
}

/** The sentence a row shows beside its name: height, meshes, bones, and the one problem. */
export function listingRowSentence(row: AvatarListingRow): string {
  const parts: string[] = [];
  parts.push(row.heightMetres === null ? "height unknown" : `${row.heightMetres.toFixed(3)} m`);
  parts.push(`${row.meshes} mesh${row.meshes === 1 ? "" : "es"}`);
  parts.push(`${row.bones} bone${row.bones === 1 ? "" : "s"}`);
  if (row.problem) parts.push(row.problem);
  return `${row.name} — ${parts.join(" · ")} — ${row.path}`;
}

/**
 * Rows for a list of files. A file that is not a bundle is refused by name, and the rest still list.
 */
export function listAvatars(
  files: readonly { readonly path: string; readonly bytes: Uint8Array; readonly decryptionKey?: Uint8Array }[],
): AvatarListing {
  const rows: AvatarListingRow[] = [];
  const refused: { path: string; reason: string }[] = [];
  for (const file of files) {
    const listed = listAvatar(file.bytes, file.path, file.bytes.length, file.decryptionKey);
    if (listed.ok) rows.push(listed.row);
    else refused.push({ path: file.path, reason: listed.reason });
  }
  return { rows, refused };
}
