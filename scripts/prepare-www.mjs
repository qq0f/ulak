// Copies only runtime web assets into www/ for Capacitor Android packaging.
// Keeps heavy global cell tiles (data/cells/) and dev files out of the APK.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'www');

const copyList = [
  'index.html',
  'favicon.svg',
  'styles.css',
  'src',
  'data/tr-pois.json',
  'data/tr-cells.json',
  'samples/likya-ovacik-kabak.gpx',
];

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const rel of copyList) {
  const src = path.join(root, rel);
  const dst = path.join(outDir, rel);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required asset: ${rel}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

const totalBytes = getDirSize(outDir);
console.log(`Prepared www/ (${(totalBytes / (1024 * 1024)).toFixed(2)} MB uncompressed)`);

function getDirSize(dir) {
  let sum = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sum += getDirSize(full);
    else sum += fs.statSync(full).size;
  }
  return sum;
}
