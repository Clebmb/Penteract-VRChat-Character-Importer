# Blocked

What is genuinely left for this plugin, in plain words.

## A real avatar file has never been opened

VRChat is not installed on this PC, so no real avatar bundle has been read. Every test and every screen check uses
synthetic bundles built byte by byte, or the generated humanoid figure. That means the readers are checked against the
format as it is documented, not against a file a person downloaded from VRChat.

What that holds back:

- A real avatar's shader names, texture names and menu assets could differ in small ways from the shapes the readers
  expect.
- A real rig's bone names and bind poses are tested only through the synthetic skeleton.
- A real bundle's size, texture count and memory cost are unknown, so the 256 MB budget is a number, not a measurement.

## The placed body does not move

Penteract draws a placed avatar as one static model at its true size. Nothing drives its skinned bones in the viewport
yet, so:

- Animation is planned and tested as data; no clip plays on a placed avatar.
- VRCPhysBone and DynamicBone chains read correctly, and each says it is static, because there is no bone to drive.

## Toggle rows have nothing to switch

Expression parameters, menus and animator layers are read, and a toggle's effect is known by the objects it switches.
A placed avatar is one model, so those objects cannot be hidden. Every toggle is listed with its reason instead of
being a row that does nothing.

## Small, named gaps

- First-person arms are the standard ones unless the avatar's rig gives arm bones; the row says which.
- A row's picture is a flat front view of the model's own triangles in its own colours, not a lit render.
- The preview list draws a picture for the first eight rows of a folder; the rest keep a named reason.

That is the whole list. It is short.
