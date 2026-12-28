import { describe, expect, it } from 'vitest';
import { QUESTION_LIST_SORT_INDEX, questionListIndexHint } from './questionListIndexHint.js';

const newestFirst = { createdAt: -1, _id: -1 };
const defaultFilter = {
  isTesting: { $ne: true },
  isTrainingQuestion: { $ne: true },
  pae_review: { $ne: true },
  status: { $nin: ['non_agri'] },
  totalAnswersCount: { $gte: 0, $lte: 100 },
};
const agriExpert = { $in: ['AGRI_EXPERT', 'agri_expert', 'Agri_expert'] };
const hinted = { hint: QUESTION_LIST_SORT_INDEX };

describe('questionListIndexHint', () => {
  it.each([
    ['the default list', defaultFilter],
    ['the AGRI_EXPERT list', { ...defaultFilter, source: agriExpert }],
    ['a date range', { ...defaultFilter, createdAt: { $gte: new Date(0) } }],
  ])('pins %s to the sort index', (_name, filter) => {
    expect(questionListIndexHint(filter, newestFirst)).toEqual(hinted);
    expect(questionListIndexHint(filter, { createdAt: 1, _id: 1 })).toEqual(hinted);
  });

  it.each([
    ['a less common source', { source: { $in: ['WHATSAPP', 'whatsapp', 'Whatsapp'] } }],
    ['a selected status', { status: { $in: ['open', 'OPEN', 'Open'] } }],
    ['the non-agri tab', { status: 'non_agri' }],
    ['the PAE tab', { pae_review: { $eq: true } }],
    ['the testing tab', { isTesting: true }],
    ['a minimum answer count', { totalAnswersCount: { $gte: 3 } }],
    ['a crop filter', { 'details.crop': { $regex: '^rice$' } }],
    ['my assignments', { $and: [{ moderatorId: 'x' }] }],
    ['a text search', { _id: { $in: [] } }],
  ])('leaves the index choice to MongoDB for %s', (_name, extra) => {
    expect(questionListIndexHint({ ...defaultFilter, ...extra }, newestFirst)).toEqual({});
  });

  it('leaves other column sorts alone', () => {
    expect(questionListIndexHint(defaultFilter, { 'details.crop': 1, _id: 1 })).toEqual({});
  });
});
