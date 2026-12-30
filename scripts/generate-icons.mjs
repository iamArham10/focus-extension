import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = join(__dirname, '..', 'icons');

/** Precomputed CRC32 lookup table for PNG chunk checksums. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const crc = crc32(Buffer.concat([typeBuf, data]));
  crcBuf.writeUInt32BE(crc, 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

/** Sample normalized icon design at (u, v) in [0, 1] x [0, 1]: a white timer on green, with a quarter gone. */
function sampleIcon(u, v) {
  const radius = 0.22;
  const cornerX = Math.max(radius - u, u - (1 - radius), 0);
  const cornerY = Math.max(radius - v, v - (1 - radius), 0);
  if (Math.hypot(cornerX, cornerY) > radius) return [0, 0, 0, 0];

  const dx = u - 0.5;
  const dy = v - 0.5;
  const isSpentQuarter = dx > 0 && dy < 0;
  if (Math.hypot(dx, dy) < 0.34 && !isSpentQuarter) return [255, 255, 255, 1];
  return [31, 107, 79, 1];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = size <= 24 ? 6 : 4;
  const invTotal = 1 / (samples * samples);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;
          const [r, g, b, a] = sampleIcon(u, v);
          rAcc += r * a;
          gAcc += g * a;
          bAcc += b * a;
          aAcc += a;
        }
      }

      const alpha = aAcc * invTotal;
      const idx = (y * size + x) * 4;
      if (alpha > 0) {
        rgba[idx] = Math.round(Math.min(255, (rAcc * invTotal) / alpha));
        rgba[idx + 1] = Math.round(Math.min(255, (gAcc * invTotal) / alpha));
        rgba[idx + 2] = Math.round(Math.min(255, (bAcc * invTotal) / alpha));
        rgba[idx + 3] = Math.round(Math.min(255, alpha * 255));
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      }
    }
  }

  return encodePng(size, size, rgba);
}

mkdirSync(ICONS_DIR, { recursive: true });
for (const size of [16, 48, 128]) {
  const outPath = join(ICONS_DIR, `icon-${size}.png`);
  writeFileSync(outPath, renderIcon(size));
  console.log(`Generated ${outPath} (${size}x${size})`);
}
