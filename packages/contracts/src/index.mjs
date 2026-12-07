import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA_VERSION = 1;
export class ContractError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function requireValue(condition, message, status = 400) {
  if (!condition) throw new ContractError(message, status);
}
export function safePath(root, relative) {
  requireValue(typeof relative === 'string' && relative.length > 0 && !relative.includes('\\') &&
    !relative.includes(':') && !relative.startsWith('/') &&
    relative.split('/').every(s => s !== '..' && s !== '.' && s.length > 0), 'Invalid relative path');
  const base = path.resolve(root);
  const target = path.resolve(base, relative);
  requireValue(target.startsWith(base + path.sep), 'Path escapes project');
  // Reject links/junctions on every existing component, including the root.
  for (let current = target; ; current = path.dirname(current)) {
    if (fs.existsSync(current)) requireValue(!fs.lstatSync(current).isSymbolicLink(), 'Symlinks are not allowed');
    if (path.dirname(current) === current) break;
  }
  return target;
}
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/;
export function validateConfig(config) {
  requireValue(config.schemaVersion === SCHEMA_VERSION, 'Unsupported configuration schema');
  requireValue(idPattern.test(config.examId), 'Invalid examId');
  requireValue(typeof config.title === 'string' && config.title.trim(), 'Missing title');
  requireValue(config.bankSchemaVersion === SCHEMA_VERSION, 'Unsupported bank schema');
  for (const key of ['bank', 'materials', 'database']) safePath('.', config.paths?.[key]);
  requireValue(config.paths.database.endsWith('.db'), 'Database must use a .db file');
  requireValue(Number.isInteger(config.port) && config.port >= 1024 && config.port <= 65535, 'Invalid port');
  requireValue(config.scoring?.adapter === 'reference' || typeof config.scoring?.adapter === 'string', 'Missing scoring adapter');
  if (config.scoring.adapter !== 'reference') {
    safePath('.', config.scoring.adapter);
    requireValue(/^adapters\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.mjs$/.test(config.scoring.adapter) && !config.scoring.adapter.startsWith('adapters/reference/'), 'Custom adapter must be a self-contained exam-owned .mjs file');
  }
  requireValue(Array.isArray(config.chapters) && config.chapters.every(c => idPattern.test(c.id) && typeof c.title === 'string'), 'Invalid chapters');
  requireValue(new Set(config.chapters.map(c => c.id)).size === config.chapters.length, 'Duplicate chapters');
  return config;
}
export function validateCodeBlocks(blocks = []) {
  requireValue(Array.isArray(blocks), 'Invalid code blocks');
  for (const block of blocks) {
    requireValue(block && ['stem', 'solution'].includes(block.role), 'Every code block needs an explicit role');
    requireValue(typeof block.content === 'string' && block.content.trim(), 'Missing code content');
    requireValue(block.language === undefined || typeof block.language === 'string', 'Invalid code language');
  }
  return blocks;
}
export const projectCodeBlocks = (blocks = [], role) => blocks.filter(b => !role || b.role === role)
  .map(b => ({ role: b.role, content: b.content, ...(b.language === undefined ? {} : { language: b.language }) }));
export const projectAsset = (a, withHash = false) => ({ role: a.role, path: a.path,
  ...(a.owner === undefined ? {} : { owner: a.owner }), ...(withHash ? { sha256: a.sha256 } : {}) });
export function validateQuestion(q) {
  requireValue(q && idPattern.test(q.id), 'Invalid question ID');
  requireValue(q.type === 'objective' || q.type === 'case', `Unsupported question type: ${q.id}`);
  requireValue(typeof q.stem === 'string' && q.stem.trim(), `Missing stem: ${q.id}`);
  requireValue(Number.isFinite(q.points) && q.points > 0, `Invalid points: ${q.id}`);
  requireValue(typeof q.analysis === 'string' && q.analysis.trim(), `Missing analysis: ${q.id}`);
  if (q.type === 'objective') {
    requireValue(Array.isArray(q.options) && q.options.length >= 2, `Missing options: ${q.id}`);
    requireValue(q.options.every(o => /^[A-Z]$/.test(o.key) && typeof o.text === 'string'), `Invalid options: ${q.id}`);
    requireValue(new Set(q.options.map(o => o.key)).size === q.options.length, `Duplicate options: ${q.id}`);
    requireValue(q.options.some(o => o.key === q.answer), `Invalid answer: ${q.id}`);
  } else {
    requireValue(typeof q.answer === 'string' && q.answer.trim(), `Missing reference answer: ${q.id}`);
    requireValue(Array.isArray(q.parts) && q.parts.length > 0 && q.parts.every(p => idPattern.test(p.id) && typeof p.stem === 'string'), `Invalid case parts: ${q.id}`);
    requireValue(new Set(q.parts.map(p => p.id)).size === q.parts.length, `Duplicate case parts: ${q.id}`);
  }
  validateCodeBlocks(q.codeBlocks);
  for (const part of q.parts || []) validateCodeBlocks(part.codeBlocks);
  requireValue(Array.isArray(q.assets || []), `Invalid assets: ${q.id}`);
  for (const asset of q.assets || []) {
    requireValue(['stem', 'solution'].includes(asset.role), 'Every asset needs an explicit role');
    if (asset.owner !== undefined) {
      const owner = asset.owner;
      const validOwner = asset.role === 'solution' ? owner === 'analysis' :
        owner === 'stem' || (q.type === 'case' && q.parts.some(p => owner === `part:${p.id}`)) ||
        (q.type === 'objective' && q.options.some(o => owner === `option:${o.key}`));
      requireValue(validOwner, `Invalid asset owner: ${q.id}`);
    }
    safePath('.', asset.path);
    requireValue(asset.path.startsWith('assets/') && /\.(png|jpg|jpeg|webp|gif)$/.test(asset.path), 'Unsupported asset path');
    requireValue(/^[a-f0-9]{64}$/.test(asset.sha256), 'Asset hash required');
  }
  return q;
}
export function publicQuestion(q) {
  const safe = { id: q.id, type: q.type, chapter: q.chapter, stem: q.stem, points: q.points,
    assets: (q.assets || []).filter(a => a.role === 'stem').map(a => projectAsset(a)) };
  if (q.type === 'objective') safe.options = q.options.map(o => ({ key: o.key, text: o.text }));
  if (q.codeBlocks) safe.codeBlocks = projectCodeBlocks(q.codeBlocks, 'stem');
  if (q.type === 'case') safe.parts = q.parts.map(p => ({ id: p.id, stem: p.stem,
    ...(p.codeBlocks ? { codeBlocks: projectCodeBlocks(p.codeBlocks, 'stem') } : {}) }));
  assertAnswerIsolation(safe);
  return safe;
}
export function assertAnswerIsolation(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    requireValue(!/^(answers?|analysis|solution|rubric|effective_answer|platform_answer|curated_answer|solution_and_analysis)$/i.test(key), `Answer leak: ${key}`);
    requireValue(!(key === 'role' && item === 'solution'), 'Solution asset leak');
    assertAnswerIsolation(item);
  }
}
export function gradeObjective(q, answer) {
  const normalized = typeof answer === 'string' ? answer.trim().toUpperCase() : '';
  return { questionId: q.id, score: normalized === q.answer ? q.points : 0, maxScore: q.points,
    correct: normalized ? normalized === q.answer : null, needsHumanReview: false };
}

export function assertNoSourceIdentifiers(text, sourceMarkers = [], label = 'content') {
  requireValue(typeof text === 'string', 'Text content required');
  requireValue(Array.isArray(sourceMarkers) && sourceMarkers.every(m => typeof m === 'string' && m.trim()), 'Invalid source marker policy');
  const normalized = text.normalize('NFKC').toLowerCase();
  requireValue(!/(?:https?:\/\/|www\.|\b[a-z0-9][a-z0-9.-]*\.(?:com|cn|org|net|io|edu|gov|xyz|top|app|dev)(?:\b|\/))/i.test(normalized), `Identifiable website or URL in ${label}`);
  for (const marker of sourceMarkers) requireValue(!normalized.includes(marker.normalize('NFKC').trim().toLowerCase()), `Identifiable source marker in ${label}`);
  return text;
}
