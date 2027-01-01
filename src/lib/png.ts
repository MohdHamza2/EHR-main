// Server only: a minimal PNG writer for 8-bit greyscale or colour, so a DICOM slice can be handed to the image model as a picture.
import { crc32, deflateSync } from "node:zlib";

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
};

/** `channels` 1: one grey byte for each pixel. 3: red, green, blue for each pixel. */
export function greyPng(grey: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: 1 | 3 = 1): Buffer {
  if (grey.length !== width * height * channels) throw new Error("greyPng: size does not match the pixel count");
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, channels === 3 ? 2 : 0, 0, 0, 0], 8); // 8 bits, greyscale or truecolour, deflate, no filter, no interlace
  const line = width * channels, rows = Buffer.alloc((line + 1) * height); // each row starts with filter type 0
  for (let y = 0; y < height; y++) rows.set(grey.subarray(y * line, (y + 1) * line), y * (line + 1) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
