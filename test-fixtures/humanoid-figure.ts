/**
 * A humanoid stand-in for the drawn-avatar check: six boxes (head, torso, two arms, two legs) merged into one mesh,
 * 1.8 m from the ground to the top of the head, one opaque material, the whole surface wound counter-clockwise as seen
 * from outside.
 *
 * It exists because a flat quad cannot show whether a body draws: a plane has one face, so backface culling hides it
 * from the far side and any test of a renderer is a coin toss. These boxes are closed, so a missing body means the
 * renderer, not the shape.
 *
 * The bytes are written here, not read from a file, so the same body can be rebuilt anywhere and at any time.
 */

/** One box: centre and half extents, in metres. */
interface Box {
  readonly centre: readonly [number, number, number];
  readonly half: readonly [number, number, number];
}

const FIGURE_BOXES: readonly Box[] = [
  { centre: [0, 1.62, 0], half: [0.11, 0.13, 0.1] }, // head
  { centre: [0, 1.3, 0], half: [0.18, 0.22, 0.11] }, // torso
  { centre: [-0.27, 1.25, 0], half: [0.08, 0.24, 0.08] }, // left arm
  { centre: [0.27, 1.25, 0], half: [0.08, 0.24, 0.08] }, // right arm
  { centre: [-0.09, 0.44, 0], half: [0.08, 0.44, 0.08] }, // left leg
  { centre: [0.09, 0.44, 0], half: [0.08, 0.44, 0.08] }, // right leg
];

/** Six faces of a unit cube, each with its normal and four corners from outside. */
const FACES: readonly { readonly n: readonly [number, number, number]; readonly v: readonly (readonly [number, number, number])[] }[] = [
  { n: [0, 0, 1], v: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
  { n: [0, 0, -1], v: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
  { n: [1, 0, 0], v: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
  { n: [-1, 0, 0], v: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
  { n: [0, 1, 0], v: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
  { n: [0, -1, 0], v: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
];

/** The figure's own facts, so a test and a screen check talk about the same numbers. */
export const HUMANOID_FIGURE = Object.freeze({
  heightMetres: 1.8,
  vertices: 144,
  triangles: 72,
  colour: [0.85, 0.45, 0.25, 1] as const,
});

const pad4 = (n: number): number => (4 - (n % 4)) % 4;

/** The GLB, written byte by byte: a JSON chunk and a binary chunk, each padded to four bytes. */
export function figureGlbBytes(): Uint8Array {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const box of FIGURE_BOXES) {
    for (const face of FACES) {
      const first = positions.length / 3;
      for (const corner of face.v) {
        positions.push(
          box.centre[0] + corner[0] * box.half[0],
          box.centre[1] + corner[1] * box.half[1],
          box.centre[2] + corner[2] * box.half[2],
        );
        normals.push(...face.n);
      }
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
  }
  const vertexCount = positions.length / 3;
  const positionBytes = new Uint8Array(new Float32Array(positions).buffer);
  const normalBytes = new Uint8Array(new Float32Array(normals).buffer);
  const indexBytes = new Uint8Array(new Uint16Array(indices).buffer);

  const parts: Uint8Array[] = [];
  const views: { buffer: number; byteOffset: number; byteLength: number; target: number }[] = [];
  let offset = 0;
  for (const [bytes, target] of [
    [positionBytes, 34962],
    [normalBytes, 34962],
    [indexBytes, 34963],
  ] as const) {
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    parts.push(bytes, new Uint8Array(pad4(bytes.length)));
    offset += bytes.length + pad4(bytes.length);
  }
  const binLength = offset;
  const bin = new Uint8Array(binLength);
  let written = 0;
  for (const part of parts) {
    bin.set(part, written);
    written += part.length;
  }

  const json = {
    asset: { version: "2.0", generator: "penteract humanoid figure fixture" },
    scene: 0,
    scenes: [{ name: "Figure", nodes: [0] }],
    nodes: [{ name: "Figure", mesh: 0 }],
    meshes: [
      {
        name: "Figure",
        primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0, mode: 4 }],
      },
    ],
    materials: [
      {
        name: "FigureColour",
        pbrMetallicRoughness: {
          baseColorFactor: HUMANOID_FIGURE.colour,
          metallicFactor: 0,
          roughnessFactor: 0.7,
        },
        doubleSided: true,
      },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: vertexCount,
        type: "VEC3",
        min: [-0.35, 0, -0.2],
        max: [0.35, HUMANOID_FIGURE.heightMetres, 0.2],
      },
      { bufferView: 1, componentType: 5126, count: vertexCount, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = jsonBytes.length + pad4(jsonBytes.length);
  const total = 12 + 8 + jsonLength + 8 + bin.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x4654_6c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f_534a, true);
  out.set(jsonBytes, 20);
  for (let index = 0; index < pad4(jsonBytes.length); index += 1) out[20 + jsonBytes.length + index] = 0x20;
  const binStart = 20 + jsonLength;
  view.setUint32(binStart, bin.length, true);
  view.setUint32(binStart + 4, 0x004e_4942, true);
  out.set(bin, binStart + 8);
  return out;
}
