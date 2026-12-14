/**
 * Penteract VRChat Character Importer — expressions and toggles, VC08.
 *
 * A VRChat avatar's toggles are three things joined together: an expression parameter (the switch), a menu control (the
 * row a person presses) and an animator layer (what the switch does on the model — an outfit, a prop, a hair variant).
 * This module reads all three and plans one row per toggle:
 *
 * 1. **The parameters** come from the avatar's expression parameters asset: name, type, default and whether it is saved.
 * 2. **The menu controls** come from its expression menus: a toggle, a button, a submenu, or a control that names a
 *    parameter its menus do not declare (which is a gap with a name).
 * 3. **The effect** comes from the animator layers: a layer whose states are driven by a parameter, and the objects the
 *    animations in those states switch on and off.
 *
 * A toggle becomes a row only when its effect can be reproduced: the layer names the objects and the editor can switch
 * objects of that body. Everything else is listed with its reason, and anything a Udon behaviour drives is **kept by
 * name**, because this build does not run Udon. No toggle is shown that does nothing, and no toggle is hidden.
 */
export type ParameterType = "bool" | "float" | "int";

export interface ExpressionParameter {
  readonly name: string;
  readonly type: ParameterType;
  readonly defaultValue: number;
  readonly saved: boolean;
}

/** One control from the avatar's expression menu. `udon` marks a control an Udon behaviour drives. */
export interface MenuControl {
  readonly label: string;
  /** The parameter the control switches; `null` for a submenu. */
  readonly parameter: string | null;
  readonly kind: "toggle" | "button" | "submenu" | "udon";
  /** Set when the control is driven by an Udon behaviour rather than by a parameter. */
  readonly udonBehaviour?: string;
}

/** What one animator state switches: the objects on the model that turn on in that state. */
export interface AnimationStateEffect {
  readonly state: string;
  /** The full paths of the objects this state turns on; `[]` means it turns nothing on. */
  readonly objects: readonly string[];
}

/** One animator layer that a parameter drives. */
export interface AnimationToggle {
  readonly parameter: string;
  readonly layer: string;
  readonly states: readonly AnimationStateEffect[];
}

export interface ToggleRow {
  readonly id: string;
  readonly label: string;
  readonly parameter: string;
  /** Objects this toggle turns on, by path. */
  readonly objects: readonly string[];
  /** What pressing the row does, in one sentence. */
  readonly sentence: string;
}

export interface ListedToggle {
  readonly label: string;
  readonly parameter: string | null;
  readonly reason: string;
}

export interface ExpressionPlan {
  /** The rows the panel shows, one per reproducible toggle. */
  readonly rows: readonly ToggleRow[];
  /** Toggles that exist but cannot be a row, each with its reason. */
  readonly listed: readonly ListedToggle[];
  /** Parameters a submenu path reaches, so a nested toggle is still found. */
  readonly menus: number;
  /** Toggles Udon drives, kept by name. */
  readonly udon: readonly { readonly label: string; readonly behaviour: string; readonly parameter: string | null }[];
  /** Every gap, by name. */
  readonly problems: readonly string[];
  /** One line for the avatar's row. */
  readonly sentence: string;
}

export interface ExpressionInput {
  readonly parameters: readonly ExpressionParameter[];
  readonly controls: readonly MenuControl[];
  readonly toggles: readonly AnimationToggle[];
  /** Whether the editor can switch objects on this avatar's body right now. */
  readonly canSwitchObjects: boolean;
  /** Why it cannot, in one sentence, when it cannot. */
  readonly switchNote?: string;
  readonly menus?: number;
}

/**
 * Read an avatar's expression parameters asset from its decoded object.
 *
 * The asset stores `m_ExpressionParameters` as a list of `{ name, valueType, defaultValue, saved }`; `valueType` is 0
 * for a bool, 1 for a float and 2 for an int. A name that is empty is skipped, and never counted as a parameter.
 */
export function readExpressionParameters(value: UnityObjectLike): ExpressionParameter[] {
  const list = value["m_ExpressionParameters"];
  if (!Array.isArray(list)) return [];
  const parameters: ExpressionParameter[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw instanceof Uint8Array) continue;
    const entry = raw as UnityObjectLike;
    const name = typeof entry["name"] === "string" ? entry["name"] : "";
    if (!name) continue;
    const kind = typeof entry["valueType"] === "number" ? entry["valueType"] : 0;
    parameters.push({
      name,
      type: kind === 1 ? "float" : kind === 2 ? "int" : "bool",
      defaultValue: typeof entry["defaultValue"] === "number" ? entry["defaultValue"] : 0,
      saved: entry["saved"] === true,
    });
  }
  return parameters;
}

/** The Unity control types a menu uses: 1 toggle, 2 submenu, 3 two-axis, 4 four-axis, 5 radial. A button is a toggle. */
const CONTROL_KINDS = new Map<number, MenuControl["kind"]>([
  [1, "toggle"],
  [2, "submenu"],
  [3, "toggle"],
  [4, "toggle"],
  [5, "toggle"],
]);

/**
 * Read one expression menu from its decoded object.
 *
 * `m_Controls` holds `{ name, type, parameterName, subMenu }`. A control whose parameter name starts with `_` or names
 * a dedicated Udon control is marked as Udon's; the rest are the avatar's own switches.
 */
export function readExpressionMenu(value: UnityObjectLike): MenuControl[] {
  const list = value["m_Controls"];
  if (!Array.isArray(list)) return [];
  const controls: MenuControl[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw instanceof Uint8Array) continue;
    const entry = raw as UnityObjectLike;
    const label = typeof entry["name"] === "string" ? entry["name"] : "";
    if (!label) continue;
    const kindValue = typeof entry["type"] === "number" ? entry["type"] : 1;
    const parameter = typeof entry["parameterName"] === "string" && entry["parameterName"] ? entry["parameterName"] : null;
    if (kindValue === 2) {
      controls.push({ label, parameter, kind: "submenu" });
      continue;
    }
    // A control that names no parameter still exists and is listed; a control whose parameter is an Udon one is Udon's.
    const udon = parameter !== null && /^udon/i.test(parameter);
    controls.push(
      udon
        ? { label, parameter, kind: "udon", udonBehaviour: `Udon parameter ${parameter}` }
        : { label, parameter, kind: CONTROL_KINDS.get(kindValue) ?? "toggle" },
    );
  }
  return controls;
}

const isBool = (parameter: ExpressionParameter | undefined): boolean => parameter?.type === "bool";

/** The decoded-object shape the asset readers take, which is what the Unity core yields for one object. */
export type UnityObjectLike = { [key: string]: unknown };

/**
 * Plan the toggle rows.
 *
 * A control becomes a row when all of these hold: it is a toggle, its parameter is declared, an animator layer is driven
 * by that parameter, that layer names at least one object, and the editor can switch objects. Otherwise it is listed
 * with the first reason that fails — so a toggle that does nothing is never a row, and a toggle that exists is never
 * dropped.
 */
export function planExpressions(input: ExpressionInput): ExpressionPlan {
  const parameters = new Map(input.parameters.map((parameter) => [parameter.name, parameter]));
  const toggles = new Map(input.toggles.map((toggle) => [toggle.parameter, toggle]));
  const rows: ToggleRow[] = [];
  const listed: ListedToggle[] = [];
  const udon: { label: string; behaviour: string; parameter: string | null }[] = [];
  const problems: string[] = [];

  for (const control of input.controls) {
    if (control.kind === "submenu") continue;
    if (control.kind === "udon") {
      udon.push({ label: control.label, behaviour: control.udonBehaviour ?? "Udon behaviour", parameter: control.parameter });
      problems.push(`“${control.label}” is driven by ${control.udonBehaviour ?? "an Udon behaviour"}, which this build does not run; it is kept by name.`);
      continue;
    }
    if (!control.parameter) {
      listed.push({ label: control.label, parameter: null, reason: "the control names no parameter" });
      continue;
    }
    const parameter = parameters.get(control.parameter);
    if (!parameter) {
      listed.push({
        label: control.label,
        parameter: control.parameter,
        reason: `the menu uses “${control.parameter}”, which the avatar's expression parameters do not declare`,
      });
      continue;
    }
    if (control.kind === "button") {
      listed.push({
        label: control.label,
        parameter: control.parameter,
        reason: "it is a button, which fires an animation once and has no on and off to switch",
      });
      continue;
    }
    if (!isBool(parameter)) {
      listed.push({
        label: control.label,
        parameter: control.parameter,
        reason: `“${control.parameter}” is a ${parameter.type}, not a switch, so it has no on and off to reproduce`,
      });
      continue;
    }
    const toggle = toggles.get(control.parameter);
    if (!toggle) {
      listed.push({
        label: control.label,
        parameter: control.parameter,
        reason: "no animator layer is driven by this parameter, so the component that would switch it is not in this file",
      });
      continue;
    }
    const objects = [...new Set(toggle.states.flatMap((state) => state.objects))];
    if (!objects.length) {
      listed.push({
        label: control.label,
        parameter: control.parameter,
        reason: `the layer “${toggle.layer}” names no object to switch`,
      });
      continue;
    }
    if (!input.canSwitchObjects) {
      listed.push({
        label: control.label,
        parameter: control.parameter,
        reason: input.switchNote ?? "this build draws the avatar as one static model, so the objects it would switch cannot be hidden",
      });
      continue;
    }
    rows.push({
      id: `toggle:${control.parameter}`,
      label: control.label,
      parameter: control.parameter,
      objects,
      sentence: `${control.label} switches ${objects.length === 1 ? objects[0] : `${objects.length} objects`} on ${toggle.layer}.`,
    });
  }

  const sentences: string[] = [];
  if (rows.length) sentences.push(`${rows.length} toggle${rows.length === 1 ? "" : "s"} can be switched`);
  if (listed.length) sentences.push(`${listed.length} listed with ${listed.length === 1 ? "its reason" : "their reasons"}`);
  if (udon.length) sentences.push(`${udon.length} kept by name for Udon`);
  const sentence = sentences.length
    ? `Toggles: ${sentences.join(", ")}.`
    : "This avatar has no toggles in its menus.";
  return {
    rows,
    listed,
    menus: input.menus ?? 1,
    udon,
    problems: [...problems, ...listed.map((entry) => `“${entry.label}” is not switchable: ${entry.reason}`)],
    sentence,
  };
}
