/**
 * Penteract VRChat Character Importer — where an avatar bundle can be found on this PC.
 *
 * VRChat keeps the bundles it downloads in a cache folder under the Windows user profile:
 * `…\AppData\LocalLow\VRChat\VRChat\Cache-WindowsPlayer`. A bundle downloaded as an avatar is also a plain `.vrca`
 * file when someone saves it. Neither needs an account, a token or a login: a folder is a folder and a file is a
 * file. This module is pure — it is given the environment and the file names, and it answers with what it would
 * read and what it would skip, with the reason, so nothing disappears without a word.
 *
 * The caller reads the bytes (the editor's own file access does that); this module never opens a file itself.
 */
import { isSerializedFile, isUnityFs, startsWith } from "./unity-core";

/** The Steam application id of VRChat, which is how the Proton prefix folder is named. */
export const VRCHAT_STEAM_APP_ID = "438100";

/** The folder VRChat writes its bundle cache into, on every platform it runs on. */
export const VRCHAT_CACHE_FOLDER = "Cache-WindowsPlayer";

export type CachePlatform = "windows" | "linux" | "mac";

export interface CacheFolder {
  /** A short name for the folder's place, for the panel's list. */
  readonly label: string;
  readonly path: string;
  readonly platform: CachePlatform;
}

export interface CacheEnvironment {
  readonly userProfile?: string;
  readonly localAppData?: string;
  readonly home?: string;
}

const SEPARATORS = /[\\/]+/g;

/**
 * One spelling of a path: forward slashes, no empty segment and no `..`. Two ways of writing the same folder
 * compare equal, which matters because the Windows profile can be named by either `Local` or `LocalLow`.
 */
export function normalizeFolderPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(SEPARATORS, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  return /^[A-Za-z]:/.test(joined) ? joined : joined ? `/${joined.replace(/^\/+/, "")}` : "/";
}

/** Every place this PC may keep VRChat's bundle cache, in the order they are worth trying. */
export function vrchatCacheFolders(env: CacheEnvironment = {}): CacheFolder[] {
  const folders: CacheFolder[] = [];
  const add = (label: string, path: string, platform: CachePlatform): void => {
    const normalized = normalizeFolderPath(path);
    if (folders.some((folder) => folder.path === normalized)) return;
    folders.push({ label, path: normalized, platform });
  };
  const profile = env.userProfile?.trim() ?? "";
  const local = env.localAppData?.trim() ?? "";
  const home = env.home?.trim() ?? "";
  if (profile) add("VRChat cache", `${profile}/AppData/LocalLow/VRChat/VRChat/${VRCHAT_CACHE_FOLDER}`, "windows");
  if (local) add("VRChat cache", `${local}/../LocalLow/VRChat/VRChat/${VRCHAT_CACHE_FOLDER}`, "windows");
  if (home) {
    for (const steam of [".steam/steam", ".local/share/Steam"]) {
      add(
        "VRChat cache (Steam Play)",
        `${home}/${steam}/steamapps/compatdata/${VRCHAT_STEAM_APP_ID}/pfx/drive_c/users/steamuser/AppData/LocalLow/VRChat/VRChat/${VRCHAT_CACHE_FOLDER}`,
        "linux",
      );
    }
    add("VRChat cache (macOS)", `${home}/Library/Application Support/VRChat/VRChat/${VRCHAT_CACHE_FOLDER}`, "mac");
  }
  return folders;
}

/** The last segment of a path, which is what a report can print without the whole folder in front of it. */
export function fileBaseName(path: string): string {
  const parts = path.replace(SEPARATORS, "/").split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1]! : path;
}

/** What a file's first bytes say it is. Read from the file, never from its extension. */
export type AvatarFileMagic = "unityfs" | "unityraw" | "serialized-file" | "none";

export function sniffAvatarMagic(bytes: Uint8Array): AvatarFileMagic {
  if (isUnityFs(bytes)) return "unityfs";
  if (startsWith(bytes, "UnityRaw")) return "unityraw";
  if (isSerializedFile(bytes)) return "serialized-file";
  return "none";
}

export interface CacheEntry {
  readonly path: string;
  readonly size: number;
}

export interface AvatarCandidate {
  readonly path: string;
  /** The name the file itself carries; the avatar's own name comes from its descriptor once it is read. */
  readonly name: string;
  readonly sizeBytes: number;
  /** `vrca` is a file someone saved; `cache-entry` is a file VRChat wrote with no extension. */
  readonly kind: "vrca" | "cache-entry";
  /** What to do next, in one sentence: this is the panel's hint, not a hidden rule. */
  readonly note: string;
}

export interface AvatarSkip {
  readonly path: string;
  readonly reason: string;
}

export interface AvatarScan {
  readonly candidates: readonly AvatarCandidate[];
  readonly skipped: readonly AvatarSkip[];
}

const NOT_A_BUNDLE_EXTENSIONS = new Set([".json", ".txt", ".log", ".xml", ".db", ".url", ".lnk", ".png", ".jpg"]);
const STREAM_EXTENSIONS = new Set([".ress", ".resource", ".assets.resS"]);

/** The name VRChat gives the payload file inside one cache entry, and the index beside it. */
const CACHE_PAYLOAD_NAMES = new Set(["__data", "data"]);
const CACHE_INDEX_NAMES = new Set(["__info", "info", "index"]);

function extensionOf(name: string): string {
  const at = name.lastIndexOf(".");
  return at <= 0 ? "" : name.slice(at).toLowerCase();
}

/**
 * Turn a directory listing into the files worth opening.
 *
 * A `.vrca` is a candidate by name. A cache payload is a candidate by name. Everything else is either a file this
 * import has no use for — VRChat's own index, a stream beside a bundle, a picture — or a file whose name says
 * nothing, which is listed as skipped with that sentence unless `includeUnknown` asks for it anyway. The second
 * path exists because guessing from a name would be silent, and this plugin does not do that.
 */
export function scanCacheEntries(
  entries: readonly CacheEntry[],
  options: { readonly includeUnknown?: boolean } = {},
): AvatarScan {
  const candidates: AvatarCandidate[] = [];
  const skipped: AvatarSkip[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const path = normalizeFolderPath(entry.path);
    if (!path || path === "/") {
      skipped.push({ path: String(entry.path), reason: "This entry has no path, so it cannot be read." });
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);
    const name = fileBaseName(path);
    const lower = name.toLowerCase();
    const extension = extensionOf(name);
    const sizeBytes = Number.isFinite(entry.size) && entry.size > 0 ? Math.floor(entry.size) : 0;
    if (extension === ".vrca") {
      candidates.push({ path, name, sizeBytes, kind: "vrca", note: "A saved avatar bundle; open it as a UnityFS bundle." });
      continue;
    }
    if (CACHE_PAYLOAD_NAMES.has(lower)) {
      candidates.push({
        path,
        name,
        sizeBytes,
        kind: "cache-entry",
        note: "A VRChat cache payload with no extension; read its first bytes to confirm it is a UnityFS bundle.",
      });
      continue;
    }
    if (CACHE_INDEX_NAMES.has(lower)) {
      skipped.push({ path, reason: "VRChat's cache index for an entry, not a bundle." });
      continue;
    }
    if (STREAM_EXTENSIONS.has(extension)) {
      skipped.push({ path, reason: "A stream file beside a bundle (.resS), not an avatar itself." });
      continue;
    }
    if (NOT_A_BUNDLE_EXTENSIONS.has(extension)) {
      skipped.push({ path, reason: `A ${extension.slice(1)} file, which is not a Unity bundle.` });
      continue;
    }
    if (options.includeUnknown) {
      candidates.push({
        path,
        name,
        sizeBytes,
        kind: "cache-entry",
        note: "The file name does not say what this is; it is offered because you asked for unknown files too.",
      });
      continue;
    }
    skipped.push({ path, reason: "The file name does not say it is a bundle; turn on “read unknown files” to try it." });
  }
  const byName = (a: { path: string }, b: { path: string }): number => a.path.localeCompare(b.path);
  return { candidates: candidates.sort(byName), skipped: skipped.sort(byName) };
}
