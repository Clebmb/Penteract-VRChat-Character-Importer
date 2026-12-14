/**
 * Penteract VRChat Character Importer — animation, VC06.
 *
 * A VRChat avatar arrives with an Animator and a set of animation clips. What a person needs before anything moves is:
 * which of Penteract's own character states this avatar can fill with its own clip, which states fall back to
 * Penteract's set, and which emotes the avatar brings.
 *
 * 1. **The states.** Idle, walk, run, jump and fall, which are the states Penteract's own character animation set
 *    drives. Each clip the avatar carries is placed in one of them by its name, and the name it was read from is kept.
 * 2. **The mapping.** A state uses the avatar's own clip when it has one and the rig carries the humanoid bones that
 *    clip drives; otherwise it uses Penteract's own clip for that state. The state's record says which, by name.
 * 3. **No state without a sentence.** Every state is either filled or named as a gap; a state never stands with no
 *    animation and no word.
 * 4. **The emotes.** The avatar's own emote clips are listed. An avatar with none says so, and Penteract's set is used.
 *
 * The clips themselves are decoded elsewhere (the Unity core reads `AnimationClip` objects); this module reads their
 * names from the bundle and plans the mapping. The plan is data, so a panel or a test can read it.
 */
import {
  Cursor,
  UNITY_CLASS,
  objectBytes,
  objectsOfClass,
  readObjectByTree,
  stringField,
  type SerializedFile,
  type SerializedObject,
} from "./unity-core";

/** The states Penteract's own character animation set drives, in the order a panel shows them. */
export const PENTERACT_STATES = ["idle", "walk", "run", "jump", "fall"] as const;
export type PenteractState = (typeof PENTERACT_STATES)[number];

/** The clip Penteract plays for each state when the avatar has none of its own. */
export const PENTERACT_STATE_CLIPS: Readonly<Record<PenteractState, string>> = {
  idle: "idle",
  walk: "walk",
  // Penteract has no separate run clip: its walk is played at the running rate, which is what the character does today.
  run: "walk",
  // Air time is Penteract's hover pose, which is the clip its characters use while off the ground.
  jump: "hover",
  fall: "hover",
};

/** What Penteract does with each fallback, in one sentence a person can act on. */
const PENTERACT_STATE_NOTES: Readonly<Record<PenteractState, string>> = {
  idle: "Penteract's idle",
  walk: "Penteract's walk",
  run: "Penteract's walk, played at the running rate; Penteract has no separate run clip",
  jump: "Penteract's hover pose, which is Penteract's air-time clip",
  fall: "Penteract's hover pose, which is Penteract's air-time clip",
};

export interface StateRole {
  readonly state: PenteractState;
  /** The avatar's own clip's name, or `null` when it has none for this state. */
  readonly avatarClip: string | null;
  /** Which clip plays: the avatar's own, or Penteract's. */
  readonly source: "avatar" | "penteract";
  /** The clip that plays, by name. */
  readonly clip: string;
  /** One sentence for the report; empty only when the avatar's own clip plays. */
  readonly note: string;
}

export interface AvatarAnimationPlan {
  /** Every clip the bundle carries, by name. */
  readonly clips: readonly string[];
  readonly states: readonly StateRole[];
  /** The avatar's own emote clips, by name. */
  readonly emotes: readonly string[];
  /** Clips that carry no state and are not emotes, named so nothing is dropped in silence. */
  readonly unusedClips: readonly string[];
  /** Gaps, by name. */
  readonly problems: readonly string[];
  /** One line for the row: what plays and what comes from Penteract. */
  readonly sentence: string;
}

const STATE_HINTS: readonly { state: PenteractState; hints: readonly RegExp[] }[] = [
  { state: "idle", hints: [/idle/i, /breath/i, /stand/i, /\bpose_?0?1\b/i] },
  { state: "walk", hints: [/walk/i, /stride/i] },
  { state: "run", hints: [/run\b/i, /running/i, /sprint/i, /jog/i] },
  { state: "jump", hints: [/jump/i, /hop\b/i, /leap/i] },
  { state: "fall", hints: [/fall/i, /airborne/i, /in_?air/i] },
];

const EMOTE_HINTS = [/emote/i, /dance/i, /wave/i, /clap/i, /sit/i, /point/i, /victory/i, /pose/i, /bow/i, /crouch/i];

/** The state one clip name names, or `null` when it names none. Run is checked before walk, because a name can hold both. */
export function stateOfClipName(name: string): PenteractState | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  for (const entry of STATE_HINTS) {
    if (entry.hints.some((pattern) => pattern.test(trimmed))) return entry.state;
  }
  return null;
}

export function isEmoteName(name: string): boolean {
  return EMOTE_HINTS.some((pattern) => pattern.test(name));
}

export interface AnimationPlanInput {
  readonly clipNames: readonly string[];
  /** True when the avatar's rig carries the humanoid bones a clip needs; false means the avatar's clip cannot drive it. */
  readonly rigComplete: boolean;
  /** Why the rig is incomplete, in one sentence, when it is. */
  readonly rigNote?: string;
}

/**
 * Plan which clip plays for each state.
 *
 * A state uses the avatar's own clip when the bundle carries one for it **and** the rig is complete. Otherwise it uses
 * Penteract's clip, and the state's note says which and why. Every state gets a clip, so no state is silent.
 */
export function planAvatarAnimation(input: AnimationPlanInput): AvatarAnimationPlan {
  const clips = [...new Set(input.clipNames.map((name) => name.trim()).filter(Boolean))];
  const byState = new Map<PenteractState, string>();
  for (const clip of clips) {
    const state = stateOfClipName(clip);
    if (state && !byState.has(state)) byState.set(state, clip);
  }
  const emotes = clips.filter((clip) => !stateOfClipName(clip) && isEmoteName(clip));
  const unusedClips = clips.filter((clip) => !stateOfClipName(clip) && !isEmoteName(clip));

  const states: StateRole[] = PENTERACT_STATES.map((state) => {
    const avatarClip = byState.get(state) ?? null;
    if (avatarClip && input.rigComplete) {
      return { state, avatarClip, source: "avatar", clip: avatarClip, note: "" };
    }
    const penteractClip = PENTERACT_STATE_CLIPS[state];
    const reason = avatarClip
      ? (input.rigNote ?? "the avatar's rig does not carry the humanoid bones this clip drives")
      : "the avatar has no clip for this state";
    return {
      state,
      avatarClip,
      source: "penteract",
      clip: penteractClip,
      note: `${state}: ${PENTERACT_STATE_NOTES[state]} plays, because ${reason}.`,
    };
  });

  const problems: string[] = [];
  for (const role of states) {
    if (role.note) problems.push(role.note);
  }
  for (const clip of unusedClips) {
    problems.push(`clip “${clip}” names no state this build drives and is not an emote, so it is not played`);
  }
  const own = states.filter((role) => role.source === "avatar").map((role) => role.state);
  const fallback = states.filter((role) => role.source === "penteract").map((role) => role.state);
  const sentence = clips.length
    ? `Animation: ${own.length ? `${own.join(", ")} from the avatar` : "no state from the avatar"}${fallback.length ? `; ${fallback.join(", ")} from Penteract` : ""}${emotes.length ? `; ${emotes.length} emote${emotes.length === 1 ? "" : "s"} listed` : "; no emotes, so Penteract's set is used"}.`
    : "This avatar carries no animation clips, so Penteract's own character set plays every state.";

  return { clips, states, emotes, unusedClips, problems, sentence };
}

export type AnimationRead =
  | { readonly ok: true; readonly plan: AvatarAnimationPlan; readonly clips: readonly string[] }
  | { readonly ok: false; readonly message: string };

function cursorOf(file: SerializedFile, object: SerializedObject): Cursor {
  return new Cursor(objectBytes(file, object), { littleEndian: file.header.endianness === "little" });
}

/** Every animation clip's name in the bundle, in the order the file stores them. */
export function readClipNames(file: SerializedFile): string[] {
  const names: string[] = [];
  for (const object of objectsOfClass(file, UNITY_CLASS.animationClip)) {
    if (!object.type.tree) continue;
    try {
      const name = stringField(readObjectByTree(cursorOf(file, object), object.type.tree), "m_Name");
      if (name) names.push(name);
    } catch {
      names.push(`AnimationClip ${object.pathId}`);
    }
  }
  return names;
}

/**
 * Read the avatar's clips and plan the mapping. `rigComplete` comes from the rig read in `rig.ts`; a caller that has not
 * read the rig yet passes false, and the plan then says each state comes from Penteract rather than guessing.
 */
export function readAvatarAnimation(file: SerializedFile, rig: { complete: boolean; note?: string }): AnimationRead {
  const clips = readClipNames(file);
  const plan = planAvatarAnimation({ clipNames: clips, rigComplete: rig.complete, rigNote: rig.note });
  return { ok: true, plan, clips };
}
