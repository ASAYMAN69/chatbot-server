import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'dist', 'standalone');
const migrationsSrc = path.join(rootDir, 'apps', 'server', 'src', 'db', 'migrations');
const migrationsOut = path.join(outDir, 'migrations');
const webDistSrc = path.join(rootDir, 'apps', 'web', 'dist');
const publicOut = path.join(outDir, 'public');

function countFiles(dir) {
  let total = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countFiles(full);
      total += sub.total;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      total += 1;
      bytes += fs.statSync(full).size;
    }
  }
  return { total, bytes };
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(migrationsOut, { recursive: true });
fs.mkdirSync(publicOut, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(rootDir, 'apps', 'server', 'src', 'index.ts')],
  outfile: path.join(outDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  sourcemap: false,
  external: ['pg-native', 'cloudflare:sockets'],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

for (const file of fs.readdirSync(migrationsSrc)) {
  if (file.endsWith('.sql')) {
    fs.copyFileSync(path.join(migrationsSrc, file), path.join(migrationsOut, file));
  }
}

fs.cpSync(webDistSrc, publicOut, { recursive: true });

const stats = countFiles(outDir);
console.log(
  `[bundle] Created standalone bundle at dist/standalone (${stats.total} files, ${(stats.bytes / 1024).toFixed(1)} KB total)`,
);
