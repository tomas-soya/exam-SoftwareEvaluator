import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig, safePath, requireValue, assertNoSourceIdentifiers } from '../packages/contracts/src/index.mjs';
import { loadBank, validateCleanBank } from '../packages/bank-tools/src/index.mjs';
import { syncMaterials, compileMaterials } from '../packages/material-tools/src/index.mjs';

export function checkProject(root) {
  const config = validateConfig(JSON.parse(fs.readFileSync(safePath(root, 'exam.config.json'), 'utf8')));
  const bank = loadBank(root, config);
  const policyFile = safePath(root, 'acquisition/content-policy.json');
  const policy = fs.existsSync(policyFile) ? JSON.parse(fs.readFileSync(policyFile, 'utf8')) : { sourceMarkers: [] };
  for (const text of [config.examId, config.title, ...config.chapters.flatMap(c => [c.id, c.title])]) assertNoSourceIdentifiers(text, policy.sourceMarkers, 'exam configuration');
  validateCleanBank(bank, policy.sourceMarkers);
  compileMaterials(root, config, policy);
  requireValue(bank.questions.every(q => config.chapters.some(c => c.id === q.chapter)), 'Unknown question chapter');
  syncMaterials(root, config, { check: true });
  return { examId: config.examId, questions: bank.questions.length, papers: bank.papers.length };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(checkProject(path.resolve(process.argv[2] || '.')), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
