// Cutest Kitten Picture Showdown — entry program.
//
// Delivers the committed kitten picture (entry.jpg, next to this file) as
// /output/entry.png. The bounty gate accepts a whole PNG or JPEG at that
// path, at most 1 MiB and 1024x1024 pixels, so this program checks every
// one of those caps itself before delivering anything:
//
//   1. The source picture must exist — a missing asset fails loudly here
//      instead of silently shipping an entry with no image.
//   2. The source must really be a JPEG (first three bytes FF D8 FF).
//   3. The source must fit the 1 MiB cap.
//   4. The JPEG frame header is parsed for its pixel dimensions and both
//      sides must be within 1024 px — an oversized picture fails here
//      instead of being refused by the gate after submission.
//
// The copy is atomic: bytes land in a temporary file inside the output
// directory first and are renamed onto entry.png, so the delivered file
// is either absent or the complete picture, never a truncated half-copy.
//
// Node 22+, standard library only; no network, no dependencies. All paths
// resolve from this file's own location (never the caller's CWD), and the
// output directory comes from MAKEFUN_OUTPUT_DIR, defaulting to /output.
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "entry.jpg");
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
const target = join(outDir, "entry.png");

const MAX_BYTES = 1_048_576; // 1 MiB gate cap
const MAX_SIDE = 1024; // gate cap per side, pixels

// Guard 1: the committed picture must be present. The error names the
// full path so a missing asset is diagnosable from the log alone.
if (!existsSync(source)) {
  throw new Error(`entry.jpg not found: expected the committed picture at ${source}`);
}

// Guard 2 + 3: JPEG signature and size cap, read from the file itself.
const size = statSync(source).size;
if (size > MAX_BYTES) {
  throw new Error(`entry.jpg is ${size} bytes, over the ${MAX_BYTES}-byte gate cap`);
}
const fd = openSync(source, "r");
let header: Buffer;
try {
  header = Buffer.alloc(Math.min(size, 65_536));
  readSync(fd, header, 0, header.length, 0);
} finally {
  closeSync(fd);
}
if (header.length < 3 || header[0] !== 0xff || header[1] !== 0xd8 || header[2] !== 0xff) {
  throw new Error("entry.jpg does not start with the JPEG signature FF D8 FF; refusing to deliver a non-JPEG asset");
}

// Guard 4: walk the JPEG segments to the Start-Of-Frame marker and read
// the pixel dimensions out of it. Segment layout after the SOI marker:
// 0xFF, marker byte, then a big-endian 16-bit length that includes its
// own two bytes. SOF markers are 0xC0-0xCF except 0xC4 (DHT), 0xC8
// (reserved) and 0xCC (DAC); their payload is precision(1), height(2),
// width(2). Standalone markers (0xD8 SOI, 0x01 TEM, 0xD0-0xD7 RSTn)
// carry no length field.
function jpegDimensions(buf: Buffer): { width: number; height: number } {
  let i = 2; // skip SOI (FF D8)
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) throw new Error(`malformed JPEG: expected marker at byte ${i}`);
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(i + 2);
    if (segLen < 2) throw new Error(`malformed JPEG: bad segment length at byte ${i}`);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 9 > buf.length) throw new Error("malformed JPEG: truncated frame header");
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      return { width, height };
    }
    if (marker === 0xda) break; // SOS: compressed data starts, no SOF seen
    i += 2 + segLen;
  }
  throw new Error("no JPEG frame header (SOF) found; refusing to deliver an unreadable picture");
}

const { width, height } = jpegDimensions(header);
if (width > MAX_SIDE || height > MAX_SIDE) {
  throw new Error(`entry.jpg is ${width}x${height}, over the ${MAX_SIDE}px gate cap`);
}

// Atomic delivery: copy to a temporary name in the same directory, then
// rename onto entry.png. A crash mid-copy leaves no entry.png at all
// rather than a half-written one the gate would refuse.
mkdirSync(outDir, { recursive: true });
const temp = join(outDir, ".entry.png.tmp");
copyFileSync(source, temp);
renameSync(temp, target);

// One-line delivery receipt: what landed, its dimensions and its size.
console.log(`delivered ${target} (${width}x${height}, ${statSync(target).size} bytes)`);
