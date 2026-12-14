/**
 * Draw the plugin's icon, so the package has a real picture and no borrowed one.
 *
 * Run with `node plugins/vrchat-character-importer/scripts/make-icon.mjs`. It writes
 * `plugins/vrchat-character-importer/package/icons/icon.png`: a 256 × 256 avatar head in Penteract's own orange,
 * drawn from pixels here and encoded with zlib, because a plugin icon is a picture and not a download.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = 256;
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "package", "icons", "icon.png");

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

const pixels = new Uint8Array(SIZE * SIZE * 4);
const background = [24, 27, 32];
const ring = [216, 148, 39];
const skin = [242, 196, 150];
const eye = [24, 27, 32];

const mix = (a, b, t) => a.map((value, index) => Math.round(value + (b[index] - value) * t));

for (let y = 0; y < SIZE; y += 1) {
  for (let x = 0; x < SIZE; x += 1) {
    const index = (y * SIZE + x) * 4;
    // A soft vertical wash behind the head, so the tile reads as a picture rather than a swatch.
    const wash = mix(background, [38, 43, 52], 1 - y / SIZE);
    let colour = wash;
    const dx = (x - SIZE / 2) / (SIZE * 0.30);
    const dy = (y - SIZE * 0.44) / (SIZE * 0.34);
    const head = dx * dx + dy * dy;
    if (head <= 1) {
      // The ring is the avatar's own outline; the inside is skin, lit from above.
      if (head > 0.86) colour = ring;
      else colour = mix(skin, [255, 226, 198], Math.max(0, 1 - y / (SIZE * 0.7)));
    }
    // Two eyes on the avatar's eye line, which is the number this plugin reads first.
    const eyeY = SIZE * 0.44;
    for (const eyeX of [SIZE * 0.42, SIZE * 0.58]) {
      const ex = (x - eyeX) / (SIZE * 0.035);
      const ey = (y - eyeY) / (SIZE * 0.035);
      if (ex * ex + ey * ey <= 1) colour = eye;
    }
    // A mouth line, so the tile is a face and not a mask.
    if (Math.abs(y - SIZE * 0.57) < SIZE * 0.012 && Math.abs(x - SIZE / 2) < SIZE * 0.075) colour = eye;
    pixels[index] = colour[0];
    pixels[index + 1] = colour[1];
    pixels[index + 2] = colour[2];
    pixels[index + 3] = 255;
  }
}

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y += 1) {
  raw[y * (SIZE * 4 + 1)] = 0;
  Buffer.from(pixels.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.log(`wrote ${out} (${png.length} bytes, ${SIZE}×${SIZE})`);
