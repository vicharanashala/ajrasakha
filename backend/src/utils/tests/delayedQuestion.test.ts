import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, Db, Collection, ObjectId } from 'mongodb';
import { buildQuestionFilter } from '#root/utils/buildQuestionFilter.js';
import { delayedStatusClause, displayStatusExpr, DELAYED_TIMER_MS } from '#root/utils/delayedQuestion.js';

// "Delayed" means: stored delayed, or open with its 2-hour timer (createdAt + 2h +
// accumulatedHoldMs) already run out, unless the question is under PAE review.
// These tests run the real queries against an in-memory MongoDB.

const HOUR = 60 * 60 * 1000;

let server: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let questions: Collection;

const baseQuery = (status: string) =>
  ({
    status,
    source: 'all',
    searchEmbedding: null,
    is_dynamic: 'false',
    is_non_agri: 'false',
    autoAllocateFilter: 'all',
    autoAllocateModeratorFilter: 'all',
    consecutiveApprovals: 'all',
    feedbackFilter: 'all',
  }) as any;

const titles = async (status: string) => {
  const { filter } = await buildQuestionFilter(baseQuery(status), null as any, null as any);
  const docs = await questions.find(filter).project({ title: 1 }).toArray();
  return docs.map((d) => d.title).sort();
};

const insert = async (title: string, doc: Record<string, unknown>) => {
  await questions.insertOne({
    _id: new ObjectId(),
    title,
    source: 'AJRASAKHA',
    tag: 'normal',
    isTesting: false,
    ...doc,
  });
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = new MongoClient(server.getUri());
  await client.connect();
  db = client.db('delayed_question_test');
  questions = db.collection('questions');
}, 120_000);

afterAll(async () => {
  await client?.close();
  await server?.stop();
});

beforeEach(async () => {
  await questions.deleteMany({});
  const now = Date.now();
  await insert('stored-delayed', { status: 'delayed', createdAt: new Date(now - 30 * 60 * 1000) });
  await insert('open-overdue', { status: 'open', createdAt: new Date(now - 3 * HOUR) });
  await insert('open-fresh', { status: 'open', createdAt: new Date(now - 1 * HOUR) });
  await insert('open-held', {
    status: 'open',
    createdAt: new Date(now - 3 * HOUR),
    accumulatedHoldMs: 2 * HOUR,
  });
  await insert('open-pae', { status: 'open', createdAt: new Date(now - 3 * HOUR), pae_review: true });
  await insert('closed-old', { status: 'closed', createdAt: new Date(now - 5 * HOUR) });
});

describe('delayed timer constant', () => {
  it('is two hours', () => {
    expect(DELAYED_TIMER_MS).toBe(2 * HOUR);
  });
});

describe('status=delayed filter', () => {
  it('includes stored delayed questions and open questions past their deadline', async () => {
    expect(await titles('delayed')).toEqual(['open-overdue', 'stored-delayed']);
  });

  it('excludes open questions still inside the 2-hour window', async () => {
    expect(await titles('delayed')).not.toContain('open-fresh');
  });

  it('counts hold time toward the deadline', async () => {
    expect(await titles('delayed')).not.toContain('open-held');
  });

  it('excludes overdue open questions under PAE review', async () => {
    expect(await titles('delayed')).not.toContain('open-pae');
  });

  it('excludes closed questions even when they are old', async () => {
    expect(await titles('delayed')).not.toContain('closed-old');
  });

  it('matches the stored status case-insensitively', async () => {
    await insert('stored-delayed-upper', { status: 'DELAYED', createdAt: new Date() });
    expect(await titles('delayed')).toContain('stored-delayed-upper');
  });
});

describe('other status filters are unchanged', () => {
  it('status=open still returns only stored open questions, including overdue ones', async () => {
    expect(await titles('open')).toEqual(['open-fresh', 'open-held', 'open-overdue', 'open-pae']);
  });

  it('status=closed still returns only stored closed questions', async () => {
    expect(await titles('closed')).toEqual(['closed-old']);
  });
});

describe('status summary grouping (TOTAL pill)', () => {
  it('groups overdue open questions under delayed and leaves the rest as stored', async () => {
    const rows = await questions
      .aggregate([
        { $addFields: { displayStatus: displayStatusExpr() } },
        { $group: { _id: '$displayStatus', count: { $sum: 1 } } },
      ])
      .toArray();
    const counts = Object.fromEntries(rows.map((r) => [r._id, r.count]));
    // delayed: stored-delayed + open-overdue.
    // open: open-fresh (inside window) + open-held (hold extends deadline) + open-pae (PAE review keeps stored status).
    // closed: closed-old.
    expect(counts).toEqual({ delayed: 2, open: 3, closed: 1 });
  });

  it('the same clause drives the filter and the grouping', async () => {
    const matched = await questions.countDocuments(delayedStatusClause());
    expect(matched).toBe(2);
  });
});
