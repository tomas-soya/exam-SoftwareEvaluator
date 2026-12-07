import fs from 'node:fs';
import path from 'node:path';
import { syncMaterials } from '../packages/material-tools/src/index.mjs';
import { validateConfig, safePath } from '../packages/contracts/src/index.mjs';
const root = path.resolve(process.argv[2] || '.');
const config = validateConfig(JSON.parse(fs.readFileSync(safePath(root, 'exam.config.json'), 'utf8')));
const result = syncMaterials(root, config, { check: process.argv.includes('--check') });
console.log(`Materials: ${result.inputs.size} chapters, ${result.outputs.size} aggregates`);
