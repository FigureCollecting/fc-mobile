import { crc32, deflateSync } from 'node:zlib';

/** A made-up picture of any size, as a PNG: 16 upright stripes, one colour and its lighter twin. Kept, as large ones take a moment. */
export function madeUpPicture(width: number, height: number, [r, g, b]: readonly [number, number, number] = [40, 90, 160]): Buffer {
  const key = `${width}x${height}:${r},${g},${b}`;
  let picture = made.get(key);
  if (picture === undefined) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const lift = Math.floor((x * 16) / width) % 2 === 0 ? 0 : 60;
      row.set([r + lift, g + lift, b + lift], 1 + x * 3);
    }
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0);
    head.writeUInt32BE(height, 4);
    head.set([8, 2], 8);
    picture = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', head),
      chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)), { level: 1 })),
      chunk('IEND', Buffer.alloc(0)),
    ]);
    made.set(key, picture);
  }
  return picture;
}

const made = new Map<string, Buffer>();

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}

/** The size `long` of a photo, its long edge that many px (or the photo's own, when it has no more). */
export function scaled(photo: { width: number; height: number }, long: number): { width: number; height: number } {
  const by = Math.min(1, long / Math.max(photo.width, photo.height));
  return { width: Math.max(1, Math.round(photo.width * by)), height: Math.max(1, Math.round(photo.height * by)) };
}
