import {inject, injectable} from 'inversify';
import {Collection, ObjectId} from 'mongodb';
import {MongoDatabase} from '#root/shared/index.js';
import {GLOBAL_TYPES} from '#root/types.js';
import {
  IProctoringBreak,
  IProctoringIncident,
  IProctoringSession,
} from '../interfaces/IProctoring.js';

@injectable()
export class ProctoringRepository {
  private sessions: Collection<IProctoringSession>;
  private breaks: Collection<IProctoringBreak>;
  private incidents: Collection<IProctoringIncident>;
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
    this.breaks = await this.db.getCollection<IProctoringBreak>('proctoring_breaks');
    this.incidents = await this.db.getCollection<IProctoringIncident>('proctoring_incidents');
    try {
      await Promise.all([
        this.sessions.createIndex({userId: 1, status: 1}),
        this.breaks.createIndex({userId: 1, startedAt: -1}),
        this.incidents.createIndex({userId: 1, startedAt: -1}),
        // One open incident per person, even when two tabs report at the same moment.
        this.incidents.createIndex(
          {userId: 1, endedAt: 1},
          {unique: true, partialFilterExpression: {endedAt: {$type: 'null'}}},
        ),
      ]);
    } catch (error) {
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

  async endActiveSessions(userId: ObjectId, endedAt: Date): Promise<void> {
    await this.init();
    await this.sessions.updateMany(
      {userId, status: 'active'},
      {$set: {status: 'ended', endedAt}},
    );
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

  async findOpenIncident(userId: ObjectId): Promise<IProctoringIncident | null> {
    await this.init();
    return this.incidents.findOne({userId, endedAt: null});
  }

  /** Starts an incident, or confirms the open one. Returns whether it is new. */
  async saveOpenIncident(incident: Omit<IProctoringIncident, '_id' | 'endedAt'>): Promise<boolean> {
    await this.init();
    const {userId, lastAwayAt, ...start} = incident;
    const {upsertedCount} = await this.incidents.updateOne(
      {userId, endedAt: null},
      {$set: {lastAwayAt}, $setOnInsert: start},
      {upsert: true},
    );
    return upsertedCount > 0;
  }

  /** Returns false when it had already ended, for example through another tab. */
  async endIncident(incidentId: ObjectId, endedAt: Date): Promise<boolean> {
    await this.init();
    const {modifiedCount} = await this.incidents.updateOne(
      {_id: incidentId, endedAt: null},
      {$set: {endedAt}},
    );
    return modifiedCount > 0;
  }
}
