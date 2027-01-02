import {inject, injectable} from 'inversify';
import {Collection, ObjectId} from 'mongodb';
import {MongoDatabase} from '#root/shared/index.js';
import {GLOBAL_TYPES} from '#root/types.js';
import {
  CheckResult,
  FlagType,
  IProctoringBreak,
  IProctoringCheck,
  IProctoringFlag,
  IProctoringSession,
} from '../interfaces/IProctoring.js';

@injectable()
export class ProctoringRepository {
  private sessions: Collection<IProctoringSession>;
  private checks: Collection<IProctoringCheck>;
  private breaks: Collection<IProctoringBreak>;
  private flags: Collection<IProctoringFlag>;
  private ready: Promise<void> | null = null;

  constructor(
    @inject(GLOBAL_TYPES.Database)
    private readonly db: MongoDatabase,
  ) {}

  private init(): Promise<void> {
    this.ready ??= this.setup().catch(error => {
      this.ready = null; // try again on the next request
      throw error;
    });
    return this.ready;
  }

  private async setup(): Promise<void> {
    this.sessions = await this.db.getCollection<IProctoringSession>('proctoring_sessions');
    this.checks = await this.db.getCollection<IProctoringCheck>('proctoring_checks');
    this.breaks = await this.db.getCollection<IProctoringBreak>('proctoring_breaks');
    this.flags = await this.db.getCollection<IProctoringFlag>('proctoring_flags');
    try {
      await Promise.all([
        this.sessions.createIndex({userId: 1, status: 1}),
        this.checks.createIndex({sessionId: 1, createdAt: -1}),
        this.checks.createIndex({expiresAt: 1}, {expireAfterSeconds: 0}),
        this.breaks.createIndex({userId: 1, startedAt: -1}),
        this.flags.createIndex({userId: 1, type: 1, createdAt: -1}),
      ]);
    } catch (error) {
      // Without the TTL index, old checks are not deleted, so make this visible.
      console.error('[proctoring] Failed to create indexes:', error);
    }
  }

  async findActiveSession(userId: ObjectId): Promise<IProctoringSession | null> {
    await this.init();
    return this.sessions.findOne({userId, status: 'active'}, {sort: {startedAt: -1}});
  }

  async createSession(session: IProctoringSession): Promise<void> {
    await this.init();
    await this.sessions.insertOne(session);
  }

  async updateSession(
    sessionId: ObjectId,
    update: Partial<IProctoringSession>,
  ): Promise<void> {
    await this.init();
    await this.sessions.updateOne({_id: sessionId}, {$set: update});
  }

  async endActiveSessions(userId: ObjectId, endedAt: Date): Promise<void> {
    await this.init();
    await this.sessions.updateMany(
      {userId, status: 'active'},
      {$set: {status: 'ended', endedAt}},
    );
  }

  async addCheck(check: IProctoringCheck): Promise<void> {
    await this.init();
    await this.checks.insertOne(check);
  }

  /** The newest checks since the given time, returned oldest first. */
  async getRecentChecks(
    sessionId: ObjectId,
    since: Date,
    limit: number,
  ): Promise<{result: CheckResult; createdAt: Date}[]> {
    await this.init();
    const newestFirst = await this.checks
      .find({sessionId, createdAt: {$gte: since}})
      .sort({createdAt: -1})
      .limit(limit)
      .toArray();
    return newestFirst.reverse();
  }

  async findActiveBreak(userId: ObjectId): Promise<IProctoringBreak | null> {
    await this.init();
    return this.breaks.findOne({userId, endedAt: null}, {sort: {startedAt: -1}});
  }

  async createBreak(entry: IProctoringBreak): Promise<void> {
    await this.init();
    await this.breaks.insertOne(entry);
  }

  async updateBreak(breakId: ObjectId, update: Partial<IProctoringBreak>): Promise<void> {
    await this.init();
    await this.breaks.updateOne({_id: breakId}, {$set: update});
  }

  async getBreaksSince(userId: ObjectId, since: Date): Promise<IProctoringBreak[]> {
    await this.init();
    return this.breaks.find({userId, startedAt: {$gte: since}}).toArray();
  }

  async hasFlagSince(userId: ObjectId, type: FlagType, since: Date): Promise<boolean> {
    await this.init();
    return Boolean(await this.flags.findOne({userId, type, createdAt: {$gte: since}}));
  }

  async createFlag(flag: IProctoringFlag): Promise<void> {
    await this.init();
    await this.flags.insertOne(flag);
  }
}
