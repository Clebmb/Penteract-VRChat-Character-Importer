/**
 * VC12 — the memory budget and unloading, for the models this plugin holds.
 *
 * An avatar's GLB and its drawn model are held in memory while the plugin uses them. Two rules keep that honest:
 *
 * 1. **A budget that refuses by name.** The models a session holds may add up to `AVATAR_MEMORY_BUDGET` bytes. A model
 *    that would go over is refused with its name and both numbers, never dropped later without a word.
 * 2. **Unloading one that is not in use.** `releaseUnused` frees every model whose id is no longer in use, and reports
 *    what it freed by name, so a person can see the list shrink.
 *
 * The bytes are copies of the model files; nothing here writes to disk or touches the network.
 */

/** How many bytes of model this session may hold, all avatars together. */
export const AVATAR_MEMORY_BUDGET = 256 * 1024 * 1024;

export interface HeldAvatarModel {
  readonly id: string;
  readonly name: string;
  readonly bytes: number;
}

export type AvatarHoldResult =
  | { readonly ok: true; readonly held: HeldAvatarModel; readonly totalBytes: number }
  | { readonly ok: false; readonly message: string; readonly totalBytes: number };

const mb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export class AvatarModelMemory {
  private readonly held = new Map<string, HeldAvatarModel>();
  private readonly limitBytes: number;

  constructor(limitBytes: number = AVATAR_MEMORY_BUDGET) {
    this.limitBytes = limitBytes;
  }

  get totalBytes(): number {
    let sum = 0;
    for (const model of this.held.values()) sum += model.bytes;
    return sum;
  }

  get count(): number {
    return this.held.size;
  }

  models(): readonly HeldAvatarModel[] {
    return [...this.held.values()];
  }

  /**
   * Hold one model's bytes. A model that would pass the budget is refused with its own name, the size it needs and the
   * size the session already holds; re-holding the same id replaces it, so a second read of one avatar is not refused.
   */
  hold(id: string, name: string, bytes: number): AvatarHoldResult {
    const existing = this.held.get(id);
    const used = this.totalBytes - (existing?.bytes ?? 0);
    const next = used + bytes;
    if (next > this.limitBytes) {
      return {
        ok: false,
        totalBytes: this.totalBytes,
        message: `“${name}” needs ${mb(bytes)} and this session already holds ${mb(used)} of its ${mb(this.limitBytes)} model budget, so it was not loaded. Unload an avatar first.`,
      };
    }
    const held: HeldAvatarModel = { id, name, bytes };
    this.held.set(id, held);
    return { ok: true, held, totalBytes: next };
  }

  /** Free one model by id. `null` means it was not held, so nothing changed. */
  release(id: string): HeldAvatarModel | null {
    const model = this.held.get(id) ?? null;
    if (!model) return null;
    this.held.delete(id);
    return model;
  }

  /**
   * Free every model whose id is not in `inUse`, and answer what was freed by name. This is the unload a panel runs
   * after a list changes, so a model nobody is standing next to does not stay in memory.
   */
  releaseUnused(inUse: Iterable<string>): readonly HeldAvatarModel[] {
    const keep = new Set(inUse);
    const freed: HeldAvatarModel[] = [];
    for (const [id, model] of [...this.held]) {
      if (keep.has(id)) continue;
      this.held.delete(id);
      freed.push(model);
    }
    return freed;
  }

  /** One sentence for a panel: what is held and what the budget is. */
  sentence(): string {
    if (!this.held.size) return `No avatar model is held; the budget is ${mb(this.limitBytes)}.`;
    return `${this.held.size} avatar model${this.held.size === 1 ? "" : "s"} held, ${mb(this.totalBytes)} of ${mb(this.limitBytes)}.`;
  }
}
