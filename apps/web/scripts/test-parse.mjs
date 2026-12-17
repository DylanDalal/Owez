// Run the real receipt parser on local images, no sign-in needed.
// Sends the images to Gemini using GEMINI_API_KEY from .env.local.
//
//   cd apps/web && node --env-file=.env.local scripts/test-parse.mjs photo.jpg
//
// Needs Node 22.18+ (runs the TypeScript parser directly) and a built
// @owez/shared (pnpm build:shared).
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { parseReceiptImage } from "../src/lib/server/receiptParser.ts";

const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const files = process.argv.slice(2);
const key = process.env.GEMINI_API_KEY;
if (!key || files.length === 0) {
  console.error(!key ? "GEMINI_API_KEY is not set." : "Pass at least one image path.");
  process.exit(1);
}
for (const file of files) {
  const mimeType = MIME[extname(file).toLowerCase()];
  if (!mimeType) {
    console.error(`${file}: use a JPEG, PNG or WEBP.`);
    process.exitCode = 1;
    continue;
  }
  const started = Date.now();
  const base64 = (await readFile(file)).toString("base64");
  const parsed = await parseReceiptImage({ base64, mimeType }, key, process.env.GEMINI_MODEL || undefined);
  console.log(`${file} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log(JSON.stringify(parsed, null, 2));
}
