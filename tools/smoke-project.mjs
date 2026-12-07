import path from 'node:path';
import assert from 'node:assert/strict';
import { createService } from '../packages/service/src/index.mjs';
import { assertAnswerIsolation } from '../packages/contracts/src/index.mjs';
const service = await createService(path.resolve(process.argv[2] || '.'), { databasePath: ':memory:' });
try {
  const paper = service.catalog().papers[0]; assert(paper, 'A paper is required for smoke verification');
  const session = service.createSession(paper.id); assertAnswerIsolation(session);
  const question = session.questions.find(q => q.type === 'objective');
  if (question) { service.saveDraft(session.id, question.id, question.options[0].key); assert.equal(service.resumeSession(session.id).drafts[question.id], question.options[0].key); }
  const report = await service.submitSession(session.id); assert.deepEqual(await service.submitSession(session.id), report);
  assert.equal(service.resumeSession(session.id).status, 'submitted');
  console.log('Isolated session, draft, submit, report and idempotency: OK');
} finally { await service.close(); }
