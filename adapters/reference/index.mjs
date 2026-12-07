import { gradeObjective } from '../../packages/contracts/src/index.mjs';

// Synthetic adapter. Real exam elective rules belong in that exam's adapter.
export function gradeQuestion(question, answer) {
  if (question.type === 'objective') return gradeObjective(question, answer);
  return { questionId: question.id, score: null, maxScore: question.points,
    correct: null, needsHumanReview: true, feedback: '主观题请对照参考答案人工核验。' };
}
