import fs from 'node:fs';
import path from 'node:path';
import { safePath, requireValue, assertNoSourceIdentifiers } from '../../contracts/src/index.mjs';

export function assertCleanMaterial(text, label = 'material', sourceMarkers = []) {
  assertNoSourceIdentifiers(text, sourceMarkers, label);
  requireValue(!/MathJax|KaTeX|<script|\\\(|\\\[|\\(?:frac|begin|end|sqrt|sum)\b|\$\$|\$[^\n$]+\$/i.test(text), `External formula rendering: ${label}`);
  requireValue(!/爬虫日志|对账日志|采集批次|采集时间|做题统计|答题统计|Cookie\s*:|Bearer\s+/i.test(text), `Process evidence in material: ${label}`);
  requireValue(!/!\[[^\]]*\]\(https?:/i.test(text), `Remote image in material: ${label}`);
  return text;
}
export function compileMaterials(projectRoot, config, { sourceMarkers = [] } = {}) {
  const root = safePath(projectRoot, config.paths.materials);
  const spec = JSON.parse(fs.readFileSync(safePath(root, 'manifest.json'), 'utf8'));
  requireValue(spec.schemaVersion === 1 && Array.isArray(spec.groups), 'Invalid material manifest');
  const outputs = new Map(); const inputs = new Set(); const assets = new Map();
  function inspectImages(text, documentPath) {
    for (const match of text.matchAll(/!\[[^\]]*\]\(([^\s)]+)\)/g)) {
      const relative = path.posix.normalize(path.posix.join(path.posix.dirname(documentPath), match[1]));
      const file = safePath(root, relative);
      requireValue(/\.(png|jpg|jpeg|webp|gif)$/.test(relative) && fs.existsSync(file), `Invalid or missing material image: ${relative}`);
      assets.set(relative, file);
    }
  }
  for (const group of spec.groups) {
    requireValue(typeof group.title === 'string' && Array.isArray(group.chapters) && group.chapters.length > 0, 'Invalid material group');
    safePath(root, group.output);
    requireValue(group.output.endsWith('.md') && !outputs.has(group.output), 'Invalid aggregate output');
    const chapters = group.chapters.map(relative => {
      requireValue(relative.endsWith('.md') && !inputs.has(relative), 'Duplicate or invalid chapter');
      inputs.add(relative);
      const text = assertCleanMaterial(fs.readFileSync(safePath(root, relative), 'utf8'), relative, sourceMarkers);
      inspectImages(text, relative); inspectImages(text, group.output);
      return text;
    });
    // No trim/normalization: the chapter bytes are preserved in the aggregate.
    outputs.set(group.output, `# ${group.title}\n\n` + chapters.join('\n\n---\n\n'));
  }
  for (const output of outputs.keys()) requireValue(!inputs.has(output), 'Aggregate cannot also be a chapter');
  return { root, spec, inputs, outputs, assets };
}
export function syncMaterials(projectRoot, config, { check = false } = {}) {
  const compiled = compileMaterials(projectRoot, config);
  for (const [relative, text] of compiled.outputs) {
    const file = safePath(compiled.root, relative);
    if (check) requireValue(fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text, `Aggregate drift: ${relative}`);
    else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
  }
  return compiled;
}
