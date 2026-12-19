// Generates the favicon / touch icons / resized avatar variants into the
// Eleventy output directory from the one committed source image,
// assets/avatar.png (1254x1254, ~1.9 MB — far too heavy to serve as-is for
// an 82px avatar or a favicon). Run automatically via the eleventy.after
// hook in .eleventy.js, so `npm run build` and `npm run dev` both emit them
// and no generated binaries need to be committed.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const SOURCE = "assets/avatar.png";

// Wrap PNG buffers in an .ico container (PNG-in-ICO is supported by all
// modern browsers and by Google's favicon crawler).
function pngsToIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(pngs.length, 4);

  const entries = [];
  let offset = 6 + pngs.length * 16;
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 = 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1); // height
    entry.writeUInt8(0, 2); // palette colors
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

export async function generateImages(outputDir) {
  const assetsDir = path.join(outputDir, "assets");
  await mkdir(assetsDir, { recursive: true });

  const png = (size) => sharp(SOURCE).resize(size, size).png().toBuffer();

  const icoPngs = await Promise.all(
    [16, 32, 48].map(async (size) => ({ size, data: await png(size) }))
  );
  await writeFile(path.join(outputDir, "favicon.ico"), pngsToIco(icoPngs));

  await writeFile(path.join(assetsDir, "icon-192.png"), await png(192));
  await writeFile(path.join(assetsDir, "apple-touch-icon.png"), await png(180));

  // Avatar is displayed at 82 CSS px; 164/246 cover 2x/3x displays.
  for (const size of [164, 246]) {
    await sharp(SOURCE)
      .resize(size, size)
      .webp({ quality: 82 })
      .toFile(path.join(assetsDir, `avatar-${size}.webp`));
  }
  await sharp(SOURCE)
    .resize(246, 246)
    .jpeg({ quality: 85 })
    .toFile(path.join(assetsDir, "avatar-246.jpg"));
}
