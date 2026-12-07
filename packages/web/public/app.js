'use strict';
const content = document.querySelector('#content');
const message = document.querySelector('#message');
let session = null; let generation = 0; let saveTail = Promise.resolve(); let failedSaves = new Map();
function element(tag, text, className) { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; }
async function api(path, method = 'GET', data) {
  const response = await fetch(path, { method, ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
  const payload = await response.json(); if (!response.ok) throw new Error(payload.error); return payload.data;
}
function action(text, callback, primary = false) {
  const button = element('button', text, primary ? 'primary' : '');
  button.onclick = async () => { button.disabled = true; message.textContent = ''; try { await callback(); } catch (error) { message.textContent = error.message; } finally { button.disabled = false; } };
  return button;
}
function queueSave(id, questionId, answer) {
  const key = `${id}/${questionId}`; failedSaves.set(key, { id, questionId, answer });
  saveTail = saveTail.then(async () => {
    try { await api(`/api/sessions/${id}/draft`, 'PUT', { questionId, answer });
      if (failedSaves.get(key)?.answer === answer) failedSaves.delete(key);
      message.textContent = failedSaves.size ? '部分作答尚未保存。请在交卷前重试。' : '已自动保存';
    } catch { message.textContent = '保存失败。请保持页面打开，交卷时会重试。'; }
  });
}
async function flushSaves() {
  await saveTail;
  for (const [key, draft] of failedSaves) { await api(`/api/sessions/${draft.id}/draft`, 'PUT', draft); failedSaves.delete(key); }
}
async function home() {
  await flushSaves(); const current = ++generation;
  const [catalog, history] = await Promise.all([api('/api/catalog'), api('/api/sessions')]);
  if (current !== generation) return;
  document.querySelector('#title').textContent = catalog.title; document.title = catalog.title; content.replaceChildren(); session = null;
  content.append(element('h2', '试卷'));
  for (const paper of catalog.papers) {
    const card = element('article', undefined, 'card'); card.append(element('h2', paper.title), element('p', `${paper.count} 道题`, 'meta'));
    card.append(action('开始答题', async () => showSession(await api('/api/sessions', 'POST', { paperId: paper.id })), true)); content.append(card);
  }
  content.append(element('h2', '答题历史'));
  if (!history.length) content.append(element('p', '还没有答题记录。'));
  for (const row of history) {
    const card = element('article', undefined, 'card'); card.append(element('h2', row.title), element('p', row.status === 'submitted' ? '已交卷' : '待继续', 'meta'));
    card.append(action(row.status === 'submitted' ? '查看报告' : '继续答题', async () => showSession(await api(`/api/sessions/${row.id}`)))); content.append(card);
  }
}
function addAssets(card, assets, id) {
  for (const asset of assets) { const img = element('img'); img.src = `/api/sessions/${id}/assets/${encodeURIComponent(asset.path.slice(7))}`; img.alt = asset.role === 'stem' ? '题干附图' : '解答附图'; card.append(img); }
}
function addCodeBlocks(card, blocks = []) {
  for (const block of blocks) { const pre = element('pre', undefined, 'code'); pre.append(element('code', block.content)); card.append(pre); }
}
function assetsFor(assets, owner) { return assets.filter(a => (a.owner || 'stem') === owner); }
async function showSession(next, refreshedReport) {
  const current = ++generation; session = next; content.replaceChildren(element('h2', next.title));
  const report = next.status === 'submitted' ? (refreshedReport ?? await api(`/api/sessions/${next.id}/report`)) : null;
  if (current !== generation) return;
  if (report) content.append(element('p', report.needsHumanReview ? `总分待人工核验 · 已确定 ${report.confirmedScore} / ${report.confirmedMaxScore} 分 · 全卷满分 ${report.maxScore}` : `得分 ${report.score} / ${report.maxScore}`));
  if (report?.canRegrade) content.append(action('重新评分', async () => {
    const updated = await api(`/api/sessions/${next.id}/regrade`, 'POST', {});
    if (current !== generation) return;
    await showSession(next, updated);
    if (updated.canRegrade) message.textContent = '部分案例仍待评分，可以稍后重试。';
  }));
  for (const [index, q] of next.questions.entries()) {
    const card = element('article', undefined, 'card'); card.append(element('h2', `${index + 1}. ${q.type === 'objective' ? '选择题' : '案例题'} · ${q.points} 分`), element('p', q.stem, 'stem')); addAssets(card, assetsFor(q.assets, 'stem'), next.id); addCodeBlocks(card, q.codeBlocks);
    if (q.type === 'objective') for (const option of q.options) {
      const label = element('label', undefined, 'option'); const radio = element('input'); radio.type = 'radio'; radio.name = q.id; radio.value = option.key;
      radio.checked = next.drafts[q.id] === option.key; radio.disabled = Boolean(report);
      radio.onchange = () => { next.drafts[q.id] = option.key; queueSave(next.id, q.id, option.key); };
      label.append(radio, document.createTextNode(` ${option.key}. ${option.text}`)); addAssets(label, assetsFor(q.assets, `option:${option.key}`), next.id); card.append(label);
    } else for (const part of q.parts) {
      card.append(element('p', part.stem, 'stem')); addAssets(card, assetsFor(q.assets, `part:${part.id}`), next.id); addCodeBlocks(card, part.codeBlocks); const input = element('textarea'); input.setAttribute('aria-label', part.stem); input.maxLength = 20000;
      input.value = next.drafts[q.id]?.[part.id] || ''; input.disabled = Boolean(report);
      input.oninput = () => { const answer = { ...(next.drafts[q.id] || {}), [part.id]: input.value }; next.drafts[q.id] = answer; queueSave(next.id, q.id, answer); }; card.append(input);
    }
    if (report) {
      const result = report.results.find(r => r.questionId === q.id);
      if (result) { card.append(element('p', `参考答案：${result.answer}\n${result.analysis}\n${result.feedback}`, 'reference')); addAssets(card, result.solutionAssets, next.id); addCodeBlocks(card, result.solutionCodeBlocks); }
      else card.append(element('p', '此题未纳入本次计分。', 'meta'));
    }
    content.append(card);
  }
  if (!report) content.append(action('交卷并查看答案', async () => {
    content.querySelectorAll('input,textarea').forEach(el => el.disabled = true);
    try { await flushSaves(); await api(`/api/sessions/${next.id}/submit`, 'POST', {}); await showSession(await api(`/api/sessions/${next.id}`)); }
    catch (error) { content.querySelectorAll('input,textarea').forEach(el => el.disabled = false); throw error; }
  }, true));
}
async function wrong() {
  await flushSaves(); const current = ++generation; const rows = await api('/api/wrong'); if (current !== generation) return;
  content.replaceChildren(element('h2', '错题记录'));
  if (!rows.length) content.append(element('p', '暂无已判定错题。主观题待人工核验时不自动加入。'));
  for (const row of rows) { const card = element('article', undefined, 'card'); card.append(element('p', `${row.questionId} · 失分 ${row.wrongCount} 次`), action('查看最近报告', async () => showSession(await api(`/api/sessions/${row.lastSessionId}`)))); content.append(card); }
}
document.querySelector('#home').onclick = () => home().catch(e => message.textContent = e.message);
document.querySelector('#wrong').onclick = () => wrong().catch(e => message.textContent = e.message);
window.addEventListener('beforeunload', event => { if (failedSaves.size) { event.preventDefault(); event.returnValue = ''; } });
home().catch(e => message.textContent = e.message);
