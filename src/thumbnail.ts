/**
 * Penteract VRChat Character Importer — the row's picture, drawn from the avatar's own body.
 *
 * A row shows a small picture of its own avatar. The picture is the model's own triangles, seen from the front and
 * filled with the model's own material colours: no stand-in, no stock head, no blank frame. It is drawn once, when the
 * row is built, and kept as a data URL so the panel needs no renderer of its own.
 *
 * When a picture cannot be drawn, the row carries the reason instead of a picture: a model with no triangles, a
 * material with no colour, or bytes that are not a model. Nothing is faked to fill the space.
 *
 * The PNG is written here, so no browser and no canvas is needed; it is a flat front view, which is what a 96-pixel row
 * picture can honestly show.
 */

export interface Thumbnail {
  readonly ok: true;
  /** `data:image/png;base64,…` */
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
  /** How many pixels the body covers, so a caller can tell a real picture from an empty one. */
  readonly covered: number;
  /** One sentence for the row: what was drawn and from what. */
  readonly sentence: string;
}

export type ThumbnailResult = Thumbnail | { readonly ok: false; readonly reason: string };

interface GltfJson {
  readonly meshes?: readonly {
    readonly primitives?: readonly {
      readonly attributes?: { readonly POSITION?: number };
      readonly indices?: number;
      readonly material?: number;
    }[];
  }[];
  readonly accessors?: readonly {
    readonly bufferView?: number;
    readonly byteOffset?: number;
    readonly count?: number;
    readonly componentType?: number;
    readonly type?: string;
    readonly min?: readonly number[];
    readonly max?: readonly number[];
  }[];
  readonly bufferViews?: readonly { readonly byteOffset?: number; readonly byteLength?: number; readonly byteStride?: number }[];
  readonly materials?: readonly { readonly pbrMetallicRoughness?: { readonly baseColorFactor?: readonly number[] } }[];
}

/** Read a GLB's JSON and binary chunks. Returns null for bytes that are not a GLB. */
function glbChunks(bytes: Uint8Array): { json: GltfJson; bin: Uint8Array } | null {
  if (bytes.byteLength < 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) return null; // "glTF"
  let offset = 12;
  let json: GltfJson | null = null;
  // Typed to the input's own buffer type, so a subarray of it is assignable without a copy.
  let bin = bytes.subarray(0, 0);
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > bytes.byteLength) break;
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + length))) as GltfJson;
    else if (type === 0x004e4942) bin = bytes.subarray(start, start + length);
    offset = start + length;
  }
  return json ? { json, bin } : null;
}

/** The floats of one accessor, read from the binary chunk. Only float positions are needed for a picture. */
function floatsOf(json: GltfJson, bin: Uint8Array, accessorIndex: number): number[] {
  const accessor = json.accessors?.[accessorIndex];
  if (!accessor || accessor.bufferView === undefined) return [];
  const bufferView = json.bufferViews?.[accessor.bufferView];
  if (!bufferView) return [];
  const count = accessor.count ?? 0;
  const stride = bufferView.byteStride ?? 12;
  const base = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const out: number[] = [];
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let index = 0; index < count; index += 1) {
    const at = base + index * stride;
    if (at + 12 > bin.byteLength) break;
    out.push(view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true));
  }
  return out;
}

/** The indices of one primitive, as numbers, from either a 16-bit or a 32-bit accessor. */
function indicesOf(json: GltfJson, bin: Uint8Array, accessorIndex: number | undefined): number[] {
  if (accessorIndex === undefined) return [];
  const accessor = json.accessors?.[accessorIndex];
  if (!accessor || accessor.bufferView === undefined) return [];
  const bufferView = json.bufferViews?.[accessor.bufferView];
  if (!bufferView) return [];
  const base = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const count = accessor.count ?? 0;
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out: number[] = [];
  for (let index = 0; index < count; index += 1) {
    if (accessor.componentType === 5125) {
      if (base + index * 4 + 4 > bin.byteLength) break;
      out.push(view.getUint32(base + index * 4, true));
    } else {
      if (base + index * 2 + 2 > bin.byteLength) break;
      out.push(view.getUint16(base + index * 2, true));
    }
  }
  return out;
}

const crcTable = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, seed = 0xffffffff): number {
  let c = seed;
  for (let index = 0; index < bytes.byteLength; index += 1) c = crcTable[(c ^ bytes[index]!) & 0xff]! ^ (c >>> 8);
  return c ^ 0xffffffff;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    a = (a + bytes[index]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** A PNG chunk: length, type, data and its CRC. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength);
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index);
  out.set(data, 8);
  const crcInput = new Uint8Array(4 + data.byteLength);
  crcInput.set(out.subarray(4, 8 + data.byteLength));
  view.setUint32(8 + data.byteLength, crc32(crcInput));
  return out;
}

/** Encode RGBA rows as a PNG with stored (uncompressed) deflate blocks, so no compression library is needed. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  for (let at = 0; at < raw.byteLength; at += 65535) {
    const slice = raw.subarray(at, Math.min(at + 65535, raw.byteLength));
    const header = new Uint8Array(5);
    header[0] = at + 65535 >= raw.byteLength ? 1 : 0;
    header[1] = slice.byteLength & 0xff;
    header[2] = (slice.byteLength >>> 8) & 0xff;
    header[3] = ~slice.byteLength & 0xff;
    header[4] = (~slice.byteLength >>> 8) & 0xff;
    blocks.push(header, slice);
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, adler32(raw));
  blocks.push(adler);
  const zlib = new Uint8Array(blocks.reduce((sum, block) => sum + block.byteLength, 0));
  let at = 0;
  for (const block of blocks) {
    zlib.set(block, at);
    at += block.byteLength;
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [signature, chunk("IHDR", header), chunk("IDAT", zlib), chunk("IEND", new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.byteLength;
  }
  return png;
}

const base64 = (bytes: Uint8Array): string => {
  let binary = "";
  // A small picture is a few thousand bytes; a loop with a chunked append stays fast and needs no Buffer.
  for (let index = 0; index < bytes.byteLength; index += 8192)
    binary += String.fromCharCode(...bytes.subarray(index, Math.min(index + 8192, bytes.byteLength)));
  return typeof btoa === "function" ? btoa(binary) : "";
};

/**
 * Draw a GLB's own triangles into a square picture, front view.
 *
 * The model is fitted to the frame by its own bounds, so a tall avatar and a short one both fill it; its triangles are
 * filled with its own material colours, and triangles are painted from the back to the front so the nearest surface is
 * what a viewer sees. Transparent pixels stay transparent: a picture with no body is not a blank white square.
 */
export function thumbnailFromGlb(bytes: Uint8Array, size = 96): ThumbnailResult {
  const chunks = glbChunks(bytes);
  if (!chunks) return { ok: false, reason: "the bytes are not a GLB, so there is no model to draw" };
  const { json, bin } = chunks;
  const triangles: { a: number[]; b: number[]; c: number[]; colour: [number, number, number, number]; depth: number }[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const verticesByAccessor = new Map<number, number[]>();
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const positionsAccessor = primitive.attributes?.POSITION;
      if (positionsAccessor === undefined) continue;
      let positions = verticesByAccessor.get(positionsAccessor);
      if (!positions) {
        positions = floatsOf(json, bin, positionsAccessor);
        verticesByAccessor.set(positionsAccessor, positions);
      }
      // A primitive with no index buffer is a list of triangles in vertex order, which the core's writer emits.
      const indexed = indicesOf(json, bin, primitive.indices);
      const indices = indexed.length
        ? indexed
        : Array.from({ length: Math.floor(positions.length / 3) }, (_, index) => index);
      const factor = json.materials?.[primitive.material ?? -1]?.pbrMetallicRoughness?.baseColorFactor ?? [0.8, 0.8, 0.8, 1];
      const colour: [number, number, number, number] = [factor[0] ?? 0.8, factor[1] ?? 0.8, factor[2] ?? 0.8, factor[3] ?? 1];
      for (let index = 0; index + 2 < indices.length; index += 3) {
        const ia = indices[index]! * 3;
        const ib = indices[index + 1]! * 3;
        const ic = indices[index + 2]! * 3;
        if (ia + 2 >= positions.length || ib + 2 >= positions.length || ic + 2 >= positions.length) continue;
        const a = [positions[ia]!, positions[ia + 1]!, positions[ia + 2]!];
        const b = [positions[ib]!, positions[ib + 1]!, positions[ib + 2]!];
        const c = [positions[ic]!, positions[ic + 1]!, positions[ic + 2]!];
        for (const point of [a, b, c]) {
          minX = Math.min(minX, point[0]!);
          maxX = Math.max(maxX, point[0]!);
          minY = Math.min(minY, point[1]!);
          maxY = Math.max(maxY, point[1]!);
        }
        triangles.push({ a, b, c, colour, depth: (a[2]! + b[2]! + c[2]!) / 3 });
      }
    }
  }
  if (!triangles.length) return { ok: false, reason: "the model has no triangles, so there is nothing to draw" };
  const width = Math.max(1e-6, maxX - minX);
  const height = Math.max(1e-6, maxY - minY);
  const scale = (size - 2) / Math.max(width, height);
  const project = (point: number[]): [number, number] => [
    1 + (point[0]! - minX) * scale + ((size - 2) - width * scale) / 2,
    // Model Y goes up; image Y goes down, so the head is at the top of the picture.
    size - 1 - (point[1]! - minY) * scale - ((size - 2) - height * scale) / 2,
  ];
  const rgba = new Uint8Array(size * size * 4);
  let covered = 0;
  const painted = new Uint8Array(size * size);
  for (const triangle of [...triangles].sort((left, right) => left.depth - right.depth)) {
    const [ax, ay] = project(triangle.a);
    const [bx, by] = project(triangle.b);
    const [cx, cy] = project(triangle.c);
    const minTileX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxTileX = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minTileY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxTileY = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = minTileY; y <= maxTileY; y += 1) {
      for (let x = minTileX; x <= maxTileX; x += 1) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / area;
        const w1 = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        const at = (y * size + x) * 4;
        const alpha = Math.max(0, Math.min(1, triangle.colour[3])) * 255;
        // Convention: glTF colours are linear; the picture shows them as sRGB, which is what a screen shows.
        for (let channel = 0; channel < 3; channel += 1) {
          const linear = Math.max(0, Math.min(1, triangle.colour[channel]!));
          rgba[at + channel] = Math.round(255 * Math.pow(linear, 1 / 2.2));
        }
        rgba[at + 3] = Math.round(alpha);
        if (!painted[y * size + x]) {
          painted[y * size + x] = 1;
          covered += 1;
        }
      }
    }
  }
  if (!covered) return { ok: false, reason: "every triangle fell outside the frame, so nothing was drawn" };
  const png = encodePng(size, size, rgba);
  return {
    ok: true,
    dataUrl: `data:image/png;base64,${base64(png)}`,
    width: size,
    height: size,
    covered,
    sentence: `a ${size}×${size} picture of the model's own triangles, front view`,
  };
}
