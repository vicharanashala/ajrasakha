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
  IProctoringPhoto,
  IProctoringSession,
} from '../interfaces/IProctoring.js';

@injectable()
export class ProctoringRepository {
  private sessions: Collection<IProctoringSession>;
  private checks: Collection<IProctoringCheck>;
  private breaks: Collection<IProctoringBreak>;
  private flags: Collection<IProctoringFlag>;
  private photos: Collection<IProctoringPhoto>;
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
    this.photos = await this.db.getCollection<IProctoringPhoto>('proctoring_photos');
    try {
      await Promise.all([
        this.sessions.createIndex({userId: 1, status: 1}),
        this.checks.createIndex({sessionId: 1, createdAt: -1}),
        this.checks.createIndex({expiresAt: 1}, {expireAfterSeconds: 0}),
        this.breaks.createIndex({userId: 1, startedAt: -1}),
        this.flags.createIndex({userId: 1, type: 1, createdAt: -1}),
        this.photos.createIndex({flagId: 1}),
        this.photos.createIndex({expiresAt: 1}, {expireAfterSeconds: 0}),
      ]);
    } catch (error) {
      // Without the TTL indexes, old checks and photos are not deleted, so make this visible.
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
      .sort({createdAt: -1, _id: -1})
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

  /** The incident that is still going on. Older incidents have no endedAt at all and do not match. */
  async findOpenIncident(userId: ObjectId): Promise<IProctoringFlag | null> {
    await this.init();
    return this.flags.findOne({userId, type: 'absent', endedAt: {$type: 'null'}});
  }

  /** Creates the incident unless one is already open, for example from another tab. */
  async openIncident(incident: IProctoringFlag): Promise<{id: ObjectId; isNew: boolean}> {
    await this.init();
    const {userId, type, endedAt, lastAwayAt, ...details} = incident;
    const open = {userId, type, endedAt: {$type: 'null' as const}};
    const {upsertedId} = await this.flags.updateOne(
      open,
      {$set: {lastAwayAt}, $setOnInsert: {...details, endedAt}},
      {upsert: true},
    );
    if (upsertedId) return {id: upsertedId, isNew: true};
    return {id: (await this.flags.findOne(open))._id, isNew: false};
  }

  async countPhotos(flagId: ObjectId): Promise<number> {
    await this.init();
    return this.photos.countDocuments({flagId});
  }

  /** Whether an incident email was sent, or is being sent, since the given time. */
  async hasEmailSince(userId: ObjectId, since: Date): Promise<boolean> {
    await this.init();
    return Boolean(
      await this.flags.findOne({
        userId,
        type: 'absent',
        createdAt: {$gte: since},
        email: {$in: ['pending', 'sent']},
      }),
    );
  }

  async createFlag(flag: IProctoringFlag): Promise<ObjectId> {
    await this.init();
    return (await this.flags.insertOne(flag)).insertedId;
  }

  async updateFlag(flagId: ObjectId, update: Partial<IProctoringFlag>): Promise<void> {
    await this.init();
    await this.flags.updateOne({_id: flagId}, {$set: update});
  }

  async addPhoto(photo: IProctoringPhoto): Promise<void> {
    await this.init();
    await this.photos.insertOne(photo);
  }
}
