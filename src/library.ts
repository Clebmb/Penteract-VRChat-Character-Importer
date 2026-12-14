/**
 * Penteract VRChat Character Importer — the avatar library, kept in this browser.
 *
 * A read avatar becomes one row here: its name, the path it came from, the size of the file, the descriptor's four
 * numbers and what the file holds. The row is what survives a page reload and a restart. It holds no model bytes:
 * the bytes stay on this PC where they already are, and a row is a pointer with a report, which is also why nothing
 * is copied into the repository or a release.
 *
 * Two rules are written into the shape: every row keeps its path, and an import that replaces a row says so — a
 * record is never swapped under the person who imported it.
 */
import { fileBaseName } from "./avatar-cache";
import type { AvatarBundleRead, AvatarDescriptor, LipSyncMode } from "./avatar-descriptor";

/** The one key this plugin owns in the browser. A new shape gets a new version, never a silent reinterpretation. */
export const VRCHAT_LIBRARY_KEY = "penteract.vrchat-character-importer.library.v1";
export const VRCHAT_LIBRARY_VERSION = 1;

export const VRCHAT_LIBRARY_LIMITS = Object.freeze({
  avatars: 256,
  nameChars: 80,
  pathChars: 400,
  problems: 24,
});

export interface AvatarDescriptorSummary {
  readonly viewPosition: readonly [number, number, number];
  readonly voicePosition: readonly [number, number, number];
  readonly eyeHeight: number | null;
  readonly scaleIPD: number | null;
  readonly lipSync: LipSyncMode;
  readonly lipSyncValue: number | null;
  readonly identifiedBy: "script name" | "field names";
  readonly missing: readonly string[];
}

export interface AvatarRecord {
  /** Stable for one path and one file size, so reading the same file twice updates one row. */
  readonly id: string;
  readonly name: string;
  /** The file the avatar was read from, on this PC. Always kept. */
  readonly path: string;
  readonly source: "cache" | "file";
  readonly sizeBytes: number;
  /** Milliseconds since the epoch, so the library can be sorted newest first. */
  readonly addedAt: number;
  readonly descriptor: AvatarDescriptorSummary | null;
  readonly meshes: number;
  readonly skinnedMeshes: number;
  readonly materials: number;
  readonly textures: number;
  readonly animations: number;
  /** What could not be read, by name. A row with a problem still exists, so the person can see it. */
  readonly problems: readonly string[];
}

export interface AvatarLibrary {
  readonly version: number;
  readonly avatars: readonly AvatarRecord[];
}

export function emptyAvatarLibrary(): AvatarLibrary {
  return { version: VRCHAT_LIBRARY_VERSION, avatars: [] };
}

/** FNV-1a over the path and the size: short, stable and built without a crypto call. */
export function avatarId(path: string, sizeBytes: number): string {
  const text = `${path}\u0000${sizeBytes}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `vrchat-${hash.toString(16).padStart(8, "0")}`;
}

function oneLine(value: unknown, limit: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function vec(value: unknown): [number, number, number] {
  if (!Array.isArray(value) || value.length < 3) return [0, 0, 0];
  const read = (index: number): number => finite(value[index]) ?? 0;
  return [read(0), read(1), read(2)];
}

function summaryOf(descriptor: AvatarDescriptor): AvatarDescriptorSummary {
  return {
    viewPosition: descriptor.viewPosition,
    voicePosition: descriptor.voicePosition,
    eyeHeight: descriptor.eyeHeight,
    scaleIPD: descriptor.scaleIPD,
    lipSync: descriptor.lipSync,
    lipSyncValue: descriptor.lipSyncValue,
    identifiedBy: descriptor.identifiedBy,
    missing: [...descriptor.missing],
  };
}

/** One row from one read. A file with no descriptor still becomes a row, with the problem that says why. */
export function avatarRecordFromRead(
  read: AvatarBundleRead,
  options: { readonly source: "cache" | "file"; readonly sizeBytes: number; readonly addedAt: number; readonly name?: string },
): AvatarRecord {
  const descriptor = read.avatars[0] ?? null;
  const fallbackName = fileBaseName(read.path).replace(/\.vrca$/i, "") || "Avatar";
  // A descriptor with an empty `Name` is not a name: the file's own name is the next honest answer.
  const name = oneLine(options.name || descriptor?.name || fallbackName, VRCHAT_LIBRARY_LIMITS.nameChars) || "Avatar";
  const problems = [...read.problems].slice(0, VRCHAT_LIBRARY_LIMITS.problems);
  return {
    id: avatarId(read.path, options.sizeBytes),
    name,
    path: oneLine(read.path, VRCHAT_LIBRARY_LIMITS.pathChars),
    source: options.source,
    sizeBytes: Math.max(0, Math.floor(options.sizeBytes)),
    addedAt: Number.isFinite(options.addedAt) ? Math.floor(options.addedAt) : Date.now(),
    descriptor: descriptor ? summaryOf(descriptor) : null,
    meshes: read.meshes,
    skinnedMeshes: read.skinnedMeshes,
    materials: read.materials,
    textures: read.textures,
    animations: read.animations,
    problems,
  };
}

export type AvatarUpsert =
  | { readonly ok: true; readonly library: AvatarLibrary; readonly replaced: boolean }
  | { readonly ok: false; readonly message: string };

/**
 * Add or update one row. The same path and size is the same avatar, and the answer says `replaced: true` so the
 * panel can tell the person; a full library refuses by name instead of evicting a row.
 */
export function upsertAvatar(library: AvatarLibrary, record: AvatarRecord): AvatarUpsert {
  const existing = library.avatars.findIndex((avatar) => avatar.id === record.id);
  if (existing < 0 && library.avatars.length >= VRCHAT_LIBRARY_LIMITS.avatars)
    return {
      ok: false,
      message: `The library holds ${library.avatars.length} avatars, its limit. Remove one before adding “${record.name}”.`,
    };
  const avatars = library.avatars.slice();
  if (existing >= 0) avatars[existing] = record;
  else avatars.push(record);
  return { ok: true, library: { version: VRCHAT_LIBRARY_VERSION, avatars }, replaced: existing >= 0 };
}

export function findAvatar(library: AvatarLibrary, id: string): AvatarRecord | null {
  return library.avatars.find((avatar) => avatar.id === id) ?? null;
}

export function renameAvatar(library: AvatarLibrary, id: string, name: string): { library: AvatarLibrary; found: boolean } {
  const clean = oneLine(name, VRCHAT_LIBRARY_LIMITS.nameChars);
  const index = library.avatars.findIndex((avatar) => avatar.id === id);
  if (index < 0 || !clean) return { library, found: false };
  const avatars = library.avatars.slice();
  avatars[index] = { ...avatars[index]!, name: clean };
  return { library: { version: VRCHAT_LIBRARY_VERSION, avatars }, found: true };
}

/** Remove one row. The file on this PC is never touched. */
export function removeAvatar(library: AvatarLibrary, id: string): { library: AvatarLibrary; found: boolean } {
  const avatars = library.avatars.filter((avatar) => avatar.id !== id);
  return { library: { version: VRCHAT_LIBRARY_VERSION, avatars }, found: avatars.length !== library.avatars.length };
}

export interface AvatarLibraryRead {
  readonly library: AvatarLibrary;
  /** One sentence per row that could not be kept, with its place in the saved list. */
  readonly dropped: readonly string[];
}

/** Read a saved library. A bad row is named and skipped; the rest of the library still loads. */
export function readAvatarLibrary(json: string | null | undefined): AvatarLibraryRead {
  const dropped: string[] = [];
  if (typeof json !== "string" || !json.trim()) return { library: emptyAvatarLibrary(), dropped };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { library: emptyAvatarLibrary(), dropped: ["The saved avatar library is not JSON, so it was not read."] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { library: emptyAvatarLibrary(), dropped: ["The saved avatar library is not an object, so it was not read."] };
  const source = parsed as Record<string, unknown>;
  const version = finite(source["version"]);
  if (version !== VRCHAT_LIBRARY_VERSION)
    dropped.push(
      `The saved avatar library is version ${String(source["version"])}; this build reads version ${VRCHAT_LIBRARY_VERSION}. Its readable rows were kept.`,
    );
  const rows = Array.isArray(source["avatars"]) ? source["avatars"] : [];
  const avatars: AvatarRecord[] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      dropped.push(`Row ${index + 1} is not an object, so it was dropped.`);
      return;
    }
    const value = row as Record<string, unknown>;
    const id = oneLine(value["id"], 64);
    const path = oneLine(value["path"], VRCHAT_LIBRARY_LIMITS.pathChars);
    const name = oneLine(value["name"], VRCHAT_LIBRARY_LIMITS.nameChars);
    if (!id || !path || !name) {
      dropped.push(`Row ${index + 1} has no ${!id ? "id" : !path ? "path" : "name"}, so it was dropped.`);
      return;
    }
    if (seen.has(id)) {
      dropped.push(`Row ${index + 1} repeats the id “${id}”, so it was dropped.`);
      return;
    }
    seen.add(id);
    const descriptor = value["descriptor"];
    avatars.push({
      id,
      name,
      path,
      source: value["source"] === "cache" ? "cache" : "file",
      sizeBytes: Math.max(0, Math.floor(finite(value["sizeBytes"]) ?? 0)),
      addedAt: finite(value["addedAt"]) ?? 0,
      descriptor:
        descriptor && typeof descriptor === "object" && !Array.isArray(descriptor)
          ? {
              viewPosition: vec((descriptor as Record<string, unknown>)["viewPosition"]),
              voicePosition: vec((descriptor as Record<string, unknown>)["voicePosition"]),
              eyeHeight: finite((descriptor as Record<string, unknown>)["eyeHeight"]),
              scaleIPD: finite((descriptor as Record<string, unknown>)["scaleIPD"]),
              lipSync: oneLine((descriptor as Record<string, unknown>)["lipSync"], 24) as LipSyncMode || "unknown",
              lipSyncValue: finite((descriptor as Record<string, unknown>)["lipSyncValue"]),
              identifiedBy:
                (descriptor as Record<string, unknown>)["identifiedBy"] === "field names" ? "field names" : "script name",
              missing: Array.isArray((descriptor as Record<string, unknown>)["missing"])
                ? ((descriptor as Record<string, unknown>)["missing"] as unknown[])
                    .filter((entry): entry is string => typeof entry === "string")
                    .slice(0, DESCRIPTOR_KEYS)
                : [],
            }
          : null,
      meshes: Math.max(0, Math.floor(finite(value["meshes"]) ?? 0)),
      skinnedMeshes: Math.max(0, Math.floor(finite(value["skinnedMeshes"]) ?? 0)),
      materials: Math.max(0, Math.floor(finite(value["materials"]) ?? 0)),
      textures: Math.max(0, Math.floor(finite(value["textures"]) ?? 0)),
      animations: Math.max(0, Math.floor(finite(value["animations"]) ?? 0)),
      problems: Array.isArray(value["problems"])
        ? (value["problems"] as unknown[]).filter((entry): entry is string => typeof entry === "string").slice(0, VRCHAT_LIBRARY_LIMITS.problems)
        : [],
    });
  });
  return { library: { version: VRCHAT_LIBRARY_VERSION, avatars }, dropped };
}

const DESCRIPTOR_KEYS = 8;

export function writeAvatarLibrary(library: AvatarLibrary): string {
  return JSON.stringify({ version: VRCHAT_LIBRARY_VERSION, avatars: library.avatars });
}

type ReadableStorage = { getItem(key: string): string | null };
type WritableStorage = { setItem(key: string, value: string): void };

function browserStorage(): (ReadableStorage & WritableStorage) | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    // A blocked storage still leaves the in-memory library usable; the panel says so.
    return null;
  }
}

/** The saved library, read from this browser. `dropped` carries every row that did not survive. */
export function readStoredAvatarLibrary(storage: (ReadableStorage & Partial<WritableStorage>) | null = browserStorage()): AvatarLibraryRead {
  if (!storage) return { library: emptyAvatarLibrary(), dropped: ["This browser gives this page no storage, so no library was read."] };
  try {
    return readAvatarLibrary(storage.getItem(VRCHAT_LIBRARY_KEY));
  } catch {
    return { library: emptyAvatarLibrary(), dropped: ["The saved avatar library could not be read from this browser."] };
  }
}

/** Save the library. False means the browser refused, which the panel must say instead of pretending it worked. */
export function writeStoredAvatarLibrary(
  library: AvatarLibrary,
  storage: (ReadableStorage & Partial<WritableStorage>) | null = browserStorage(),
): boolean {
  if (!storage?.setItem) return false;
  try {
    storage.setItem(VRCHAT_LIBRARY_KEY, writeAvatarLibrary(library));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Reports: every avatar by name and path, with its counts and every part that is missing.                    */
/* ------------------------------------------------------------------------------------------------------------ */

const metres = (value: number | null): string => (value === null ? "not in the file" : `${value.toFixed(3)} m`);

export function avatarRecordReport(record: AvatarRecord): string {
  const lines: string[] = [];
  lines.push(`${record.name}`);
  lines.push(`  path: ${record.path}`);
  lines.push(`  source: ${record.source === "cache" ? "VRChat cache" : "file"} · ${record.sizeBytes.toLocaleString("en-US")} bytes`);
  if (record.descriptor) {
    const d = record.descriptor;
    lines.push(`  eye height: ${metres(d.eyeHeight)}`);
    lines.push(`  view position: ${d.viewPosition.map((value) => value.toFixed(3)).join(", ")}`);
    lines.push(`  voice position: ${d.voicePosition.map((value) => value.toFixed(3)).join(", ")}`);
    lines.push(`  IPD scale: ${d.scaleIPD === null ? "not in the file" : d.scaleIPD.toFixed(3)}`);
    lines.push(`  lip sync: ${d.lipSync}${d.lipSyncValue === null ? "" : ` (${d.lipSyncValue})`} · found by ${d.identifiedBy}`);
    if (d.missing.length) lines.push(`  missing from the descriptor: ${d.missing.join(", ")}`);
  } else {
    lines.push("  descriptor: none found");
  }
  lines.push(
    `  meshes: ${record.meshes} (${record.skinnedMeshes} skinned) · materials: ${record.materials} · textures: ${record.textures} · clips: ${record.animations}`,
  );
  if (record.problems.length) {
    lines.push("  not read:");
    for (const problem of record.problems) lines.push(`    - ${problem}`);
  }
  return lines.join("\n");
}

export function avatarLibraryReport(library: AvatarLibrary): string {
  if (!library.avatars.length) return "No avatars in the library.";
  return library.avatars.map(avatarRecordReport).join("\n\n");
}
