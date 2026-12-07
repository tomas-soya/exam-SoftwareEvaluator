import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { validateConfig, requireValue, safePath, publicQuestion, projectCodeBlocks } from '../../contracts/src/index.mjs';
import { loadBank } from '../../bank-tools/src/index.mjs';
import * as reference from '../../../adapters/reference/index.mjs';

const unavailableFeedback = '评分适配器未能给出有效结果，请人工核验。';

function canRetry(result) {
  return result.question.type === 'case' && result.score === null && result.needsHumanReview &&
    (result.retryable ?? (result.feedback === unavailableFeedback)) &&
    Object.values(result.userAnswer ?? {}).some(text => text.trim().length > 0);
}

function summarizeReport(report, results) {
  const needsHumanReview = results.some(result => result.needsHumanReview);
  const confirmed = results.filter(result => !result.needsHumanReview && result.score !== null);
  const confirmedScore = confirmed.reduce((sum, result) => sum + result.score, 0);
  return { ...report, results, score: needsHumanReview ? null : confirmedScore,
    confirmedScore, confirmedMaxScore: confirmed.reduce((sum, result) => sum + result.maxScore, 0),
    maxScore: results.reduce((sum, result) => sum + result.maxScore, 0), needsHumanReview,
    canRegrade: results.some(canRetry) };
}

export async function createService(projectRoot, { databasePath, adapter: injectedAdapter } = {}) {
  const root = path.resolve(projectRoot);
  const config = validateConfig(JSON.parse(fs.readFileSync(safePath(root, 'exam.config.json'), 'utf8')));
  const bank = loadBank(root, config);
  const chapters = new Set(config.chapters.map(c => c.id));
  requireValue(bank.questions.every(q => chapters.has(q.chapter)), 'Question chapter not in configuration');
  const adapter = injectedAdapter || (config.scoring.adapter === 'reference' ? reference :
    await import(pathToFileURL(safePath(root, config.scoring.adapter)).href));
  requireValue(typeof adapter.gradeQuestion === 'function', 'Adapter must implement gradeQuestion');
  const dbFile = databasePath || safePath(root, config.paths.database);
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    if (dbFile !== ':memory:') db.exec('PRAGMA journal_mode=WAL;');
    // Refuse a different exam or newer schema before changing its database.
    const hasMeta = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='kit_meta'").get();
    if (hasMeta) {
      const identity = db.prepare('SELECT exam_id, schema_version FROM kit_meta').get();
      requireValue(identity?.exam_id === config.examId && identity?.schema_version === 1, 'Database belongs to another exam or unsupported schema');
    } else {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      requireValue(tables.length === 0, 'Non-kit database must be migrated explicitly');
      db.exec(`BEGIN;
        CREATE TABLE kit_meta(exam_id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL);
        CREATE TABLE sessions(id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, title TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('active','submitted')), snapshot TEXT NOT NULL,
          drafts TEXT NOT NULL DEFAULT '{}', report TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE wrong_questions(question_id TEXT PRIMARY KEY, wrong_count INTEGER NOT NULL,
          last_session_id TEXT NOT NULL REFERENCES sessions(id), updated_at TEXT NOT NULL);
        COMMIT;`);
      db.prepare('INSERT INTO kit_meta VALUES(?,1)').run(config.examId);
    }
  } catch (error) { db.close(); throw error; }
  const pending = new Map();
  const recordWrong = db.prepare(`INSERT INTO wrong_questions VALUES(?,1,?,?) ON CONFLICT(question_id) DO UPDATE SET
    wrong_count=wrong_count+1,last_session_id=excluded.last_session_id,updated_at=excluded.updated_at`);
  const readReport = row => {
    const report = JSON.parse(row.report);
    if (typeof report.canRegrade === 'boolean') return report;
    return { ...report, canRegrade: report.results.some(canRetry) };
  };
  async function grade(question, answer) {
    try {
      const result = await adapter.gradeQuestion(structuredClone(question), structuredClone(answer ?? null), config);
      requireValue(result && result.maxScore === question.points && (result.score === null ||
        (Number.isFinite(result.score) && result.score >= 0 && result.score <= question.points)), 'Invalid adapter score');
      requireValue(typeof result.needsHumanReview === 'boolean' && (result.score !== null || result.needsHumanReview), 'Invalid review flag');
      return { score: result.score, maxScore: result.maxScore, needsHumanReview: result.needsHumanReview,
        feedback: typeof result.feedback === 'string' ? result.feedback : '', retryable: false };
    } catch {
      return { score: null, maxScore: question.points, needsHumanReview: true, retryable: true, feedback: unavailableFeedback };
    }
  }
  const findSession = id => {
    const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
    requireValue(row, 'Session not found', 404); return row;
  };
  const view = row => ({ id: row.id, paperId: row.paper_id, title: row.title, status: row.status,
    drafts: JSON.parse(row.drafts), questions: JSON.parse(row.snapshot).map(publicQuestion),
    createdAt: row.created_at, updatedAt: row.updated_at });
  const service = {
    config, bank,
    catalog() { return { examId: config.examId, title: config.title, chapters: config.chapters,
      papers: bank.papers.map(p => ({ id: p.id, title: p.title, count: p.questionIds.length })) }; },
    listSessions() { return db.prepare('SELECT id,paper_id AS paperId,title,status,updated_at AS updatedAt FROM sessions ORDER BY updated_at DESC').all(); },
    createSession(paperId) {
      const paper = bank.papers.find(p => p.id === paperId); requireValue(paper, 'Paper not found', 404);
      const questions = paper.questionIds.map(id => bank.questions.find(q => q.id === id));
      const now = new Date().toISOString(); const id = randomUUID();
      db.prepare("INSERT INTO sessions(id,paper_id,title,status,snapshot,created_at,updated_at) VALUES(?,?,?,'active',?,?,?)")
        .run(id, paper.id, paper.title, JSON.stringify(questions), now, now);
      return view(findSession(id));
    },
    resumeSession(id) { return view(findSession(id)); },
    saveDraft(id, questionId, answer) {
      const row = findSession(id);
      requireValue(row.status === 'active' && !pending.has(id), 'Session is submitted or scoring', 409);
      const question = JSON.parse(row.snapshot).find(q => q.id === questionId); requireValue(question, 'Question not in session');
      if (question.type === 'objective') requireValue(typeof answer === 'string' && (answer === '' || question.options.some(o => o.key === answer)), 'Invalid objective answer');
      else {
        requireValue(answer && typeof answer === 'object' && !Array.isArray(answer), 'Case answer must be an object');
        requireValue(Object.entries(answer).every(([key, text]) => question.parts.some(p => p.id === key) && typeof text === 'string' && text.length <= 20000), 'Invalid case answer');
      }
      const drafts = JSON.parse(row.drafts); drafts[questionId] = answer;
      db.prepare('UPDATE sessions SET drafts=?,updated_at=? WHERE id=?').run(JSON.stringify(drafts), new Date().toISOString(), id);
      return { saved: true };
    },
    submitSession(id) {
      const row = findSession(id);
      if (row.status === 'submitted') return Promise.resolve(readReport(row));
      if (pending.has(id)) return pending.get(id);
      // Defer work until after the pending guard is installed, including sync adapters.
      const promise = Promise.resolve().then(async () => {
        const questions = JSON.parse(row.snapshot); const drafts = JSON.parse(row.drafts);
        let selected = questions;
        if (adapter.selectQuestions) {
          const selectedIds = adapter.selectQuestions({ questions: structuredClone(questions), answers: structuredClone(drafts), config });
          requireValue(Array.isArray(selectedIds) && selectedIds.length > 0 && new Set(selectedIds).size === selectedIds.length && selectedIds.every(qid => questions.some(q => q.id === qid)), 'Invalid scoring selection');
          selected = selectedIds.map(qid => questions.find(q => q.id === qid));
        }
        const results = [];
        for (const question of selected) {
          const result = await grade(question, drafts[question.id]);
          results.push({ questionId: question.id, ...result,
            question: publicQuestion(question), userAnswer: drafts[question.id] ?? null,
            answer: question.answer, analysis: question.analysis,
            solutionCodeBlocks: [...projectCodeBlocks(question.codeBlocks, 'solution'),
              ...(question.parts || []).flatMap(p => projectCodeBlocks(p.codeBlocks, 'solution').map(b => ({ ...b, partId: p.id })))],
            solutionAssets: (question.assets || []).filter(a => a.role === 'solution').map(a => ({ role: a.role, path: a.path })) });
        }
        const report = summarizeReport({ sessionId: id }, results);
        db.exec('BEGIN IMMEDIATE;');
        try {
          const current = findSession(id);
          if (current.status === 'submitted') { db.exec('ROLLBACK;'); return readReport(current); }
          const now = new Date().toISOString();
          db.prepare("UPDATE sessions SET status='submitted',report=?,updated_at=? WHERE id=?").run(JSON.stringify(report), now, id);
          for (const r of results) if (r.score !== null && r.score < r.maxScore) {
            recordWrong.run(r.questionId, id, now);
          }
          db.exec('COMMIT;'); return report;
        } catch (error) { db.exec('ROLLBACK;'); throw error; }
      }).finally(() => pending.delete(id));
      pending.set(id, promise); return promise;
    },
    getReport(id) { const row = findSession(id); requireValue(row.status === 'submitted', 'Submit before reading answers', 409); return readReport(row); },
    regradeSession(id) {
      const row = findSession(id);
      requireValue(row.status === 'submitted', 'Submit before regrading', 409);
      if (pending.has(id)) return pending.get(id);
      const report = readReport(row);
      if (!report.canRegrade) return Promise.resolve(report);
      const promise = Promise.resolve().then(async () => {
        const questions = JSON.parse(row.snapshot);
        const recovered = new Map();
        for (const previous of report.results) {
          if (!canRetry(previous)) continue;
          const question = questions.find(item => item.id === previous.questionId);
          const result = await grade(question, previous.userAnswer);
          if (!result.retryable) recovered.set(previous.questionId, result);
        }
        if (recovered.size === 0) return readReport(findSession(id));
        db.exec('BEGIN IMMEDIATE;');
        try {
          const current = readReport(findSession(id));
          const regraded = [];
          const results = current.results.map(previous => {
            const recoveredResult = recovered.get(previous.questionId);
            if (!recoveredResult || !canRetry(previous)) return previous;
            const result = { ...previous, ...recoveredResult };
            regraded.push(result);
            return result;
          });
          if (regraded.length === 0) { db.exec('ROLLBACK;'); return current; }
          const updated = summarizeReport(current, results);
          const now = new Date().toISOString();
          db.prepare('UPDATE sessions SET report=?,updated_at=? WHERE id=?').run(JSON.stringify(updated), now, id);
          for (const result of regraded) if (!result.needsHumanReview && result.score !== null && result.score < result.maxScore) {
            recordWrong.run(result.questionId, id, now);
          }
          db.exec('COMMIT;');
          return updated;
        } catch (error) { db.exec('ROLLBACK;'); throw error; }
      }).finally(() => pending.delete(id));
      pending.set(id, promise);
      return promise;
    },
    wrongQuestions() { return db.prepare('SELECT question_id AS questionId,wrong_count AS wrongCount,last_session_id AS lastSessionId,updated_at AS updatedAt FROM wrong_questions ORDER BY wrong_count DESC').all(); },
    assetPath(sessionId, assetRelative) {
      const row = findSession(sessionId);
      const allowed = JSON.parse(row.snapshot).flatMap(q => q.assets || []).some(a => a.path === assetRelative && (a.role === 'stem' || row.status === 'submitted'));
      requireValue(allowed, 'Asset not available', 404);
      return safePath(safePath(root, config.paths.bank), assetRelative);
    },
    async close() { await Promise.allSettled([...pending.values()]); db.close(); }
  };
  return service;
}
