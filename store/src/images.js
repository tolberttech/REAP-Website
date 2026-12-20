import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { randomId } from "./security.js";
import { UserError } from "./errors.js";

export const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
export const UPLOAD_PATH_RE = /^\/uploads\/[a-f0-9]{32}\.jpg$/;

function detectType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") return "webp";
  return null;
}

/** Validates, resizes (max 1200px), removes EXIF/location data and saves as JPEG. Returns "/uploads/<name>.jpg". */
export async function saveImage(dataDir, buffer) {
  if (!buffer || !buffer.length) throw new UserError("No photo was received.");
  if (buffer.length > MAX_UPLOAD_BYTES) throw new UserError("That photo is too large. Please use one under 6 MB.");
  if (!detectType(buffer)) throw new UserError("Please upload a JPG, PNG or WebP photo.");
  let out;
  try {
    out = await sharp(buffer, { limitInputPixels: 50_000_000 })
      .rotate() // apply camera orientation, then metadata (including GPS) is dropped
      .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer();
  } catch { throw new UserError("That photo could not be read. Try another one."); }
  const name = `${randomId(16)}.jpg`;
  fs.writeFileSync(path.join(dataDir, "uploads", name), out);
  return `/uploads/${name}`;
}

export function uploadExists(dataDir, publicPath) {
  return UPLOAD_PATH_RE.test(publicPath || "") && fs.existsSync(path.join(dataDir, publicPath));
}
export function deleteUpload(dataDir, publicPath) {
  if (!UPLOAD_PATH_RE.test(publicPath || "")) return;
  try { fs.unlinkSync(path.join(dataDir, publicPath)); } catch { /* already gone */ }
}
export function readUploadBase64(dataDir, publicPath) {
  if (!uploadExists(dataDir, publicPath)) return null;
  return fs.readFileSync(path.join(dataDir, publicPath)).toString("base64");
}

/**
 * Prepares a photo for counting: upright, no location data, at most 1400px, and small enough that the whole
 * request stays under the API's 2 MB limit. Returns { dataUrl, width, height } (box positions come back in these pixels).
 */
export async function prepareForCount(buffer) {
  if (!buffer || !buffer.length) throw new UserError("No photo was received.");
  if (buffer.length > MAX_UPLOAD_BYTES) throw new UserError("That photo is too large. Please use one under 6 MB.");
  if (!detectType(buffer)) throw new UserError("Please upload a JPG, PNG or WebP photo.");
  try {
    for (const [size, quality] of [[1400, 78], [1200, 70], [1000, 65], [800, 60]]) {
      const { data, info } = await sharp(buffer, { limitInputPixels: 50_000_000 }).rotate()
        .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true }).toBuffer({ resolveWithObject: true });
      const dataUrl = `data:image/jpeg;base64,${data.toString("base64")}`;
      if (dataUrl.length < 1_700_000) return { dataUrl, width: info.width, height: info.height };
    }
  } catch { throw new UserError("That photo could not be read. Try another one."); }
  throw new UserError("That photo is too detailed to send. Try a smaller photo.");
}
