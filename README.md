# Penteract VRChat Character Importer

An official Penteract plugin that imports a VRChat character model — an avatar — from this PC and puts it to work in
two places: as an NPC or a ragdoll in the spawn menu, and as your own character model in the character model
settings. It reads the files already on this PC. It asks for no account, no password and no login.

- Plugin id: `vrchat.character-importer`
- Version: 0.2.0
- Panel: **VRChat characters** (Plugins → Installed → Penteract VRChat Character Importer → Open)
- Slot: **Get More Models** in the character model menu (wheel settings → Preferences → Player Model)

The Unity reading — UnityFS, SerializedFile, type trees, meshes, textures, materials — is the core of
[Penteract Unity Scene Importer](https://github.com/Clebmb/Penteract-Unity-Scene-Importer).
`src/unity-core.ts` is this plugin's single door to it, so a bundle is read in one place and not twice.

## What the plugin does

1. **Find the cache.** It knows where VRChat keeps its bundle cache on Windows, on Steam Play and on macOS
   (`src/avatar-cache.ts`). A folder is only a folder: there is no login.
2. **Offer the files.** A `.vrca` file and a VRChat cache payload are offered. VRChat's own index, a stream file
   beside a bundle and a file whose name says nothing are listed as skipped, with the reason.
3. **Read one file.** **Read avatar file** opens the editor's own picker. The editor reads the file, checks the size
   (one file, at most 256 MB) and holds it once for this plugin (`src/plugins/local-file.ts` in the editor).
4. **Read the descriptor.** `VRC_AvatarDescriptor` is read from the bundle's own type tree: the name, the view
   position, the voice position, the eye height, the IPD scale and the lip sync mode, plus every field the file does
   not carry, by name (`src/avatar-descriptor.ts`).
5. **Read the rig.** Every bone is placed on Penteract's own skeleton by its name, with the pose measured from the
   arm angle (T-pose, A-pose or arms down), the height in metres, and each bone it could not place listed as extra
   (`src/rig.ts`).
6. **Read the body.** Every `SkinnedMeshRenderer` is read with its mesh, its vertex and triangle count, its bones and
   their slots, its blend-shape names and its own bounds in metres, so the height it is drawn at comes from the file
   (`src/body.ts`).
7. **Read the materials, clips, physics and menus.** Toon, unlit and cutout shaders are matched and every shader that
   cannot be matched is reported by name (`src/materials.ts`). Idle, walk, run, jump and fall come from the avatar's
   own animator layer (`src/animation.ts`). PhysBones and DynamicBones are read (`src/physbones.ts`). Expression
   parameters, menus and toggles are read, and anything driven by Udon is listed, not faked (`src/expressions.ts`).
8. **Keep a library.** Each read avatar becomes a row: its name, the path it came from, the size of the file, the
   descriptor's numbers and what the file holds. Reading the same path and size again says it replaced the row
   (`src/library.ts`). A picture and memory budget keep a pile of avatars from slowing the editor
   (`src/thumbnail.ts`, `src/budget.ts`).
9. **Draw it.** `src/draw.ts` turns a bundle into one skinned GLB through the Unity core's own writer, and the
   editor's prefab loader draws it as a prop at its own size. There is no second renderer.

## Install

In a Penteract checkout, build the archive from the `package/` folder of this repository:

```sh
node plugins/vrchat-character-importer/scripts/make-icon.mjs
npm.cmd run plugin:pack -- plugins/vrchat-character-importer/package --out plugins/vrchat-character-importer/dist/vrchat-character-importer-0.2.0.penteract-plugin.zip
```

In Penteract, open **Plugins** and choose **Add Plugin via Archive**. Pick the zip. The plugin appears under
**Plugins → Installed**, and its panel under **Plugins → Installed → Penteract VRChat Character Importer → Open**.

`dist/` stays out of this repository. The archive is built here and is never published, tagged or released from this
folder.

## Avatars in the spawn menu

- **Find avatars** asks for one folder through the editor's own folder picker. It checks each file's first bytes for a
  bundle and lists one row per avatar: its name, its height in metres, its mesh and bone counts, its one problem, its
  path, and a picture of its own body. A row whose body cannot be drawn says why.
- A folder with no avatar says so in one line. Skipped files are named with the reason.
- Each row has one action, **Place**, which puts that exact file in the world at its true size. The placed avatar is a
  prefab like any other, so it also becomes an entry in the spawn menu's prefab tab, with the avatar's own name, its
  height and its picture.

## Placing an avatar as an NPC or a ragdoll

- **As an NPC:** the avatar stands where it was placed and faces the way it was placed, with its feet on the floor.
  The entry's own height sets the position, so it neither sinks nor floats. Its own materials travel with it by name;
  the plugin never re-colours them.
- **As a ragdoll:** the body's half extents are the avatar's own bounds and its mass comes from its height. It is
  stepped with linear and angular damping and a hard floor, so it falls, settles, and stops instead of jittering. A
  body at rest keeps its true size; nothing scales it.
- A placed avatar is one static model today. The NPC stands still and the ragdoll's body data is built, but no clip
  plays on the drawn body. The plugin says this in one sentence rather than showing movement it does not have.

## Wearing an avatar as your own model

The plugin adds its avatar to the character model list through the editor's **Get More Models** slot, which any
plugin can use. It registers with the editor's own `registerPluginPlayerModel`, so unloading the plugin removes
exactly that model and replaces no built-in.

- **True height:** the model's scale is always 1. A 1.8 m avatar is drawn at 1.8 m, and a very tall or very short
  body is chosen with its true size known.
- **Third person:** the body is the drawn avatar, at its own height, with its own materials.
- **First person:** the eyes sit at the descriptor's view position when the file has one, then at the descriptor's eye
  height, then at Penteract's own eye height for a body that tall. The row names which source it used, for example:
  `Figure Eighteen — 1.80 m tall — first person eyes at 1.60 m (descriptor view position).`
- **Arms:** the avatar's own arms are used where its rig gives arm bones. Otherwise the standard arms are used and one
  line says why.

## Planned features

The roadmap has 14 phases. **14 of 14 are built (100%).** The plugin is finished. Three gaps are real and are listed
as plans, not promises:

- **A real avatar file has not been opened.** VRChat is not installed on the PC this was built on, so every check uses
  synthetic bundles built byte by byte, or the generated humanoid figure. The readers are checked against the format
  as documented, not against a file a person downloaded from VRChat. A real avatar's shader names, texture names, bone
  names and bind poses could differ in small ways, and the 256 MB budget is a number, not a measurement.
- **The placed body does not move.** Penteract draws a placed avatar as one static model. Nothing drives its skinned
  bones in the viewport yet, so animation is planned and tested as data, no clip plays on a placed avatar, and the
  PhysBone and DynamicBone chains are read correctly and then stay static with a sentence.
- **Toggle rows have nothing to switch.** Expression parameters, menus and animator layers are read, and a toggle's
  effect is known by the objects it switches. A placed avatar is one model, so those objects cannot be hidden. Every
  toggle is listed with its reason instead of being a row that does nothing.

`BLOCKED.md` holds the same three gaps in full, with the small named ones: standard first-person arms, a flat front
picture of the model's own triangles rather than a lit render, and a picture for the first eight rows of a folder.

## The rules it keeps

- **Local use only.** An avatar is read from this PC and never copied into this repository, a package or a zip.
  Another person's avatar is never redistributed.
- **Imported for use, not for editing.** An avatar loads and works; it is not converted into editable geometry.
- **True size.** The avatar's own height, eye height and view position are kept, in metres, exactly as VRChat reads
  them.
- **Name and path, always.** A row keeps the path it came from. A file that is not read is named, with the reason.
- **Nothing replaced in silence.** Reading the same path and size again reports that it replaced the row.
- **Never a flat colour.** The avatar's own materials are used, and a shader that cannot be matched is named with the
  closest match.

## Where the data lives

- The library: one key, `penteract.vrchat-character-importer.library.v1`, in the browser. A new shape gets a new
  version, and a row that cannot be read is named.
- The avatar files: where they already are, on this PC. The library stores paths and reports, not model bytes.
- One file the panel reads: held in memory, once, until a host feature takes it or the plugin leaves.
