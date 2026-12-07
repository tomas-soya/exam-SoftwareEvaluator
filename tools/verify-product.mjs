import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkProject } from './check-project.mjs';
import { safePath, requireValue } from '../packages/contracts/src/index.mjs';
import { sha256 } from '../packages/bank-tools/src/index.mjs';

export function verifyProduct(root) {
  const result = checkProject(root);
  const manifest = JSON.parse(fs.readFileSync(safePath(root, 'release-manifest.json'), 'utf8'));
  requireValue(manifest.schemaVersion === 1 && manifest.files && typeof manifest.files === 'object', 'Invalid release manifest');
  const allowed = new Set([...Object.keys(manifest.files), 'release-manifest.json']);
  const prohibited = /(^|\/)(?:\.env(?:\..*)?|\.browser-profile|acquisition|evidence|tasks|workflow|release|sources|quarantine|backups)(\/|$)|\.(?:db|sqlite)(?:-.*)?$|\.(?:key|pem|pfx|p12)$/i;
  for (const [file, hash] of Object.entries(manifest.files)) {
    requireValue(!prohibited.test(file), `Prohibited release file: ${file}`);
    requireValue(sha256(fs.readFileSync(safePath(root, file))) === hash, `Release hash mismatch: ${file}`);
  }
  function walk(relative = '') {
    const dir = relative ? safePath(root, relative) : root;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = relative ? `${relative}/${entry.name}` : entry.name;
      // A running product may have local data, Git metadata, or development links.
      if (!relative && ['.git', 'data', 'node_modules'].includes(entry.name)) continue;
      requireValue(!entry.isSymbolicLink(), 'Symlink in product');
      if (entry.isDirectory()) walk(file); else requireValue(allowed.has(file), `Unexpected release file: ${file}`);
    }
  }
  walk(); return { ...result, files: allowed.size };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(verifyProduct(path.resolve(process.argv[2] || '.')), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
