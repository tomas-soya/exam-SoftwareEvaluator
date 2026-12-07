import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { requireValue, safePath, validateConfig, validateQuestion, SCHEMA_VERSION, assertNoSourceIdentifiers, projectCodeBlocks, projectAsset } from '../../contracts/src/index.mjs';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
// Sort object keys without changing array order; review binds the entire question/provenance.
const objectSha256 = value => sha256(JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item));
export const questionSha256 = question => objectSha256(question);
export const provenanceSha256 = provenance => objectSha256(provenance);

// Validate recorded review, never manufacture an approval or infer content correctness.
export function validateCandidateAdmission(candidate, projectRoot) {
  requireValue(candidate?.approved === true, 'Candidate approval required');
  requireValue(Number.isInteger(candidate.year) && typeof candidate.source === 'string' && candidate.source.trim(), 'Candidate source and year required');
  requireValue(
    candidate.quarantined !== true &&
    (candidate.unsupported === undefined || (Array.isArray(candidate.unsupported) && candidate.unsupported.length === 0)) &&
    (candidate.question?.unsupported === undefined || (Array.isArray(candidate.question.unsupported) && candidate.question.unsupported.length === 0)),
    'Unsupported or quarantined candidate content'
  );
  validateQuestion(candidate.question);
  requireValue(!(candidate.question.assets || []).some(a => a.unverified === true || a.rawSrc || a.rawContent), 'Unverified candidate asset');
  requireValue(typeof projectRoot === 'string' && projectRoot.length > 0, 'Evidence projectRoot required');
  const provenance = candidate.provenance;
  requireValue(provenance?.schemaVersion === 1, 'Evidence provenance schema required');
  for (const field of ['question', 'answer', 'analysis']) {
    const ref = provenance[field];
    requireValue(ref && typeof ref.file === 'string' && /^(?:acquisition\/evidence|evidence)\/.+\.(?:html|txt|md|json|pdf|png|jpg|jpeg|webp|gif)$/i.test(ref.file), `Evidence reference required: ${field}`);
    requireValue(!ref.file.split('/').some(part => part.startsWith('.')), `Invalid evidence reference: ${field}`);
    requireValue(/^[a-f0-9]{64}$/.test(ref.sha256) && typeof ref.locator === 'string' && ref.locator.trim(), `Evidence hash and locator required: ${field}`);
    const file = safePath(projectRoot, ref.file);
    requireValue(fs.existsSync(file) && fs.statSync(file).isFile() && sha256(fs.readFileSync(file)) === ref.sha256, `Missing or changed evidence: ${field}`);
  }
  const review = candidate.review;
  requireValue(review?.verified === true && typeof review.reviewer === 'string' && review.reviewer.trim() &&
    typeof review.reviewedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(review.reviewedAt) && Number.isFinite(Date.parse(review.reviewedAt)) &&
    typeof review.notes === 'string' && review.notes.trim(), 'Explicit content review record required');
  requireValue(review.questionSha256 === questionSha256(candidate.question), 'Question review is stale');
  requireValue(review.provenanceSha256 === provenanceSha256(provenance), 'Evidence review is stale');
  requireValue(review.source === candidate.source && review.year === candidate.year, 'Candidate source/year review is stale');
  return candidate;
}
export function validateBank(bank, root) {
  requireValue(bank.schemaVersion === SCHEMA_VERSION, 'Unsupported bank schema');
  requireValue(typeof bank.revision === 'string' && bank.revision.length > 0, 'Missing bank revision');
  requireValue(Array.isArray(bank.questions) && Array.isArray(bank.papers), 'Invalid bank collections');
  const ids = new Set();
  for (const q of bank.questions) {
    validateQuestion(q);
    requireValue(!ids.has(q.id), `Duplicate question: ${q.id}`); ids.add(q.id);
    for (const a of q.assets || []) if (root) {
      const file = safePath(root, a.path);
      requireValue(fs.existsSync(file) && sha256(fs.readFileSync(file)) === a.sha256, `Missing or changed asset: ${a.path}`);
    }
  }
  const paperIds = new Set();
  for (const p of bank.papers) {
    requireValue(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(p.id) && !paperIds.has(p.id), 'Invalid or duplicate paper'); paperIds.add(p.id);
    requireValue(typeof p.title === 'string' && p.title.trim(), 'Missing paper title');
    requireValue(Array.isArray(p.questionIds) && p.questionIds.length > 0 && p.questionIds.every(id => ids.has(id)), `Broken paper: ${p.id}`);
    requireValue(new Set(p.questionIds).size === p.questionIds.length, `Repeated question in paper: ${p.id}`);
  }
  return bank;
}
export function loadBank(projectRoot, config) {
  const directory = safePath(projectRoot, config.paths.bank);
  return validateBank(JSON.parse(fs.readFileSync(safePath(directory, 'bank.json'), 'utf8')), directory);
}
// Read-only admission planning: no inferred years, answer overrides or deletion.
// An exam's approved source list is private project policy, never inherited from the kit.
export function planImport(baseline, candidates, policy, { projectRoot } = {}) {
  validateBank(baseline);
  requireValue(Array.isArray(candidates), 'Invalid candidates');
  requireValue(policy && Array.isArray(policy.approvedSources) && policy.approvedSources.length > 0 &&
    policy.approvedSources.every(s => typeof s === 'string' && s.trim()) && Number.isInteger(policy.minYear) &&
    Array.isArray(policy.sourceMarkers) && policy.sourceMarkers.every(s => typeof s === 'string' && s.trim()), 'Explicit admission policy required');
  const existing = new Map(baseline.questions.map(q => [q.id, q]));
  const seen = new Set();
  const result = { additions: [], duplicates: [], conflicts: [], quarantined: [], abandoned: [] };
  for (const c of candidates) {
    const entry = { id: c?.question?.id ?? null };
    const old = existing.get(entry.id);
    if (old) {
      if (JSON.stringify(old) === JSON.stringify(c.question)) result.duplicates.push(entry);
      else result.conflicts.push({ ...entry, reason: 'existing_record_is_immutable' });
      continue;
    }
    if (!Number.isInteger(c?.year)) { result.quarantined.push({ ...entry, reason: 'unknown_year' }); continue; }
    if (c.year < policy.minYear) { result.abandoned.push({ ...entry, reason: `abandoned_before_${policy.minYear}` }); continue; }
    if (!policy.approvedSources.includes(c.source) || c.approved !== true) { result.quarantined.push({ ...entry, reason: 'unapproved_source_or_candidate' }); continue; }
    try { validateCandidateAdmission(c, projectRoot); } catch (error) { result.quarantined.push({ ...entry, reason: error.message }); continue; }
    if (seen.has(entry.id)) { result.conflicts.push({ ...entry, reason: 'duplicate_candidate_id' }); continue; }
    seen.add(entry.id); result.additions.push(c.question);
  }
  return result;
}

// Mandatory pre-write gate. Missing image-review files are empty records, not an exemption.
export function validateAdmissionBank(bank, projectRoot, config, { sourceMarkers = [] } = {}) {
  validateConfig(config);
  validateBank(bank, safePath(projectRoot, config.paths.bank));
  validateCleanBank(bank, sourceMarkers);
  requireValue(bank.questions.every(q => config.chapters.some(c => c.id === q.chapter)), 'Unknown question chapter');
  const file = safePath(projectRoot, 'release/image-review.json');
  validateImageReviews(bank, fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
  return bank;
}

// Single synchronous writer; project adapters extract candidates and register existing reviews.
export function admitImport(projectRoot, candidates, policy, { paper } = {}) {
  const config = validateConfig(JSON.parse(fs.readFileSync(safePath(projectRoot, 'exam.config.json'), 'utf8')));
  const bankFile = safePath(projectRoot, `${config.paths.bank}/bank.json`);
  const original = fs.readFileSync(bankFile);
  const baseline = validateBank(JSON.parse(original), safePath(projectRoot, config.paths.bank));
  const plan = planImport(baseline, candidates, policy, { projectRoot });
  requireValue(plan.conflicts.length === 0, 'Admission conflicts: no files changed');
  if (plan.additions.length === 0) return { admitted: 0, plan };
  requireValue(paper && typeof paper.id === 'string' && typeof paper.title === 'string' && paper.title.trim(), 'Explicit admission paper required');
  let destination = baseline.papers.find(p => p.id === paper.id);
  if (destination) requireValue(destination.title === paper.title, 'Existing paper title is immutable');
  else { destination = { id: paper.id, title: paper.title, questionIds: [] }; baseline.papers.push(destination); }
  destination.questionIds.push(...plan.additions.map(q => q.id));
  baseline.questions.push(...plan.additions);
  baseline.revision = `${baseline.revision}-admit-${randomUUID()}`;
  validateAdmissionBank(baseline, projectRoot, config, policy);
  const bytes = JSON.stringify(baseline, null, 2) + '\n';
  const temporary = safePath(projectRoot, `${config.paths.bank}/bank.json.tmp-${randomUUID()}`);
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx' });
    requireValue(fs.readFileSync(bankFile).equals(original), 'Bank changed during admission: no files replaced');
    fs.renameSync(temporary, bankFile);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  return { admitted: plan.additions.length, newTotal: baseline.questions.length, papersTotal: baseline.papers.length, plan };
}
export function publicBank(bank) {
  // Explicit field projection keeps private evidence and admission metadata out.
  return { schemaVersion: bank.schemaVersion, revision: bank.revision,
    papers: bank.papers.map(p => ({ id: p.id, title: p.title, questionIds: [...p.questionIds] })),
    questions: bank.questions.map(q => ({ id: q.id, type: q.type, chapter: q.chapter,
      stem: q.stem, points: q.points, answer: q.answer, analysis: q.analysis,
      ...(q.type === 'objective' ? { options: q.options.map(o => ({ key: o.key, text: o.text })) } : { parts: q.parts.map(p => ({ id: p.id, stem: p.stem, ...(p.codeBlocks ? { codeBlocks: projectCodeBlocks(p.codeBlocks) } : {}) })) }),
      ...(q.codeBlocks ? { codeBlocks: projectCodeBlocks(q.codeBlocks) } : {}),
      assets: (q.assets || []).map(a => projectAsset(a, true)) })) };
}

export function validateCleanBank(bank, sourceMarkers = []) {
  assertNoSourceIdentifiers(bank.revision, sourceMarkers, 'bank revision');
  for (const p of bank.papers) for (const text of [p.id, p.title]) assertNoSourceIdentifiers(text, sourceMarkers, 'paper');
  for (const q of bank.questions) {
    const texts = [q.id, q.chapter, q.stem, q.answer, q.analysis, ...(q.options || []).map(o => o.text), ...(q.codeBlocks || []).map(b => b.content), ...(q.parts || []).flatMap(p => [p.id, p.stem, ...(p.codeBlocks || []).map(b => b.content)]), ...(q.assets || []).map(a => a.path)];
    for (const text of texts) assertNoSourceIdentifiers(text, sourceMarkers, `question ${q.id}`);
  }
}
export function validateImageReviews(bank, reviews = {}) {
  for (const q of bank.questions) for (const asset of q.assets || []) {
    const review = reviews[asset.path];
    requireValue(review?.sha256 === asset.sha256 && review.watermarkFree === true && review.highResolution === true && review.sourceIdentifiersRemoved === true, `Image quality review required: ${asset.path}`);
    requireValue(typeof review.originalHasWatermark === 'boolean' && typeof review.originalIsBlurryPhoto === 'boolean', `Original image quality must be recorded: ${asset.path}`);
    if (review.originalHasWatermark || review.originalIsBlurryPhoto) requireValue(review.redrawn === true && review.contentVerified === true, `Watermarked or blurry image must be redrawn and verified: ${asset.path}`);
    if (review.authored === true) {
      requireValue(review.originalFilename === undefined, `Self-authored image must not declare captured originalFilename: ${asset.path}`);
    } else {
      requireValue(typeof review.originalFilename === 'string' && review.originalFilename.trim().length > 0, `Asset must be renamed from original captured filename: ${asset.path}`);
      const assetBase = path.posix.basename(asset.path).toLowerCase();
      const origBase = path.posix.basename(String(review.originalFilename).replace(/\\/g, '/')).toLowerCase();
      const assetStem = assetBase.replace(/\.[^.]+$/, '');
      const origStem = origBase.replace(/\.[^.]+$/, '');
      requireValue(Boolean(origBase) && assetBase !== origBase && assetStem !== origStem, `Asset must be renamed from original captured filename: ${asset.path}`);
    }
  }
}
