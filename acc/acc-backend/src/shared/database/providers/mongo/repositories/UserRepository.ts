import { injectable, inject } from 'inversify';
import { Collection, ObjectId, ClientSession } from 'mongodb';
import { GLOBAL_TYPES } from '#root/types.js';
import { MongoDatabase } from '../MongoDatabase.js';
import { IUserRepository } from '#shared/database/interfaces/IUserRepository.js';
import { IAgentActivityLog, IUser, VOICE_HANDLER_ROLES, getDefaultDailyTarget } from '#shared/interfaces/models.js';
import { getDateKeyIST, getStartOfDayIST } from '#root/utils/supervisorEvents.js';

@injectable()
export class UserRepository implements IUserRepository {
  private usersCollection: Collection<any>;
  private activityLogsCollection: Collection<any>;
  private callDetailsCollection: Collection<any>;
  private indexesEnsured = false;

  constructor(
    @inject(GLOBAL_TYPES.Database)
    private readonly database: MongoDatabase,
  ) { }

  private async init() {
    if (!this.usersCollection || !this.activityLogsCollection || !this.callDetailsCollection) {
      const db = await this.database.init();
      this.usersCollection = db.collection('users');
      this.activityLogsCollection = db.collection('agent_activity_logs');
      this.callDetailsCollection = db.collection('call_details');
      if (!this.indexesEnsured) {
        this.indexesEnsured = true;
        this.usersCollection
          .createIndex({ role: 1, isCallAgentActive: 1, isBusy: 1 })
          .catch(() => {});
        this.activityLogsCollection
          .createIndex({ userId: 1, dateKey: 1, timestamp: 1 })
          .catch(() => {});
        this.activityLogsCollection
          .createIndex({ userId: 1, timestamp: -1 })
          .catch(() => {});
      }
    }
  }

  private sanitizeUser(user: any): IUser {
    const { password: _password, refreshTokens: _refreshTokens, ...rest } = user;
    return {
      ...rest,
      _id: user._id.toString(),
    } as IUser;
  }

  async findById(
    id: string | ObjectId,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const user = await this.usersCollection.findOne(
      { _id: new ObjectId(id) },
      { session, projection: { password: 0, refreshTokens: 0 } },
    );
    if (!user) return null;
    return this.sanitizeUser(user);
  }

  async findByIdWithCredentials(
    id: string | ObjectId,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const user = await this.usersCollection.findOne(
      { _id: new ObjectId(id) },
      { session },
    );
    if (!user) return null;
    return {
      ...user,
      _id: user._id.toString(),
    } as IUser;
  }

  async findByEmail(
    email: string,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const user = await this.usersCollection.findOne(
      { email },
      { session, projection: { password: 0, refreshTokens: 0 } },
    );
    if (!user) return null;
    return this.sanitizeUser(user);
  }

  async findByEmailWithCredentials(
    email: string,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const user = await this.usersCollection.findOne({ email }, { session });
    if (!user) return null;
    return {
      ...user,
      _id: user._id.toString(),
    } as IUser;
  }

  async findByFirebaseUID(
    firebaseUID: string,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const user = await this.usersCollection.findOne(
      { firebaseUID },
      { session, projection: { password: 0, refreshTokens: 0 } },
    );
    if (!user) return null;
    return this.sanitizeUser(user);
  }

  async edit(
    userId: string,
    userData: Partial<IUser>,
    session?: ClientSession,
  ): Promise<IUser> {
    await this.init();
    const { _id, ...sanitizedData } = userData;
    const updatedAt = new Date();
    await this.usersCollection.updateOne(
      { _id: new ObjectId(userId) },
      {
        $set: {
          ...sanitizedData,
          updatedAt,
        },
      },
      { session },
    );

    const updatedUser = await this.usersCollection.findOne(
      { _id: new ObjectId(userId) },
      { session, projection: { password: 0, refreshTokens: 0 } },
    );
    return this.sanitizeUser(updatedUser);
  }

  async addRefreshToken(
    userId: string,
    tokenHash: string,
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    await this.usersCollection.updateOne(
      { _id: new ObjectId(userId) },
      {
        $push: { refreshTokens: { $each: [tokenHash], $slice: -10 } } as any,
        $set: { updatedAt: new Date() },
      },
      { session },
    );
  }

  async removeRefreshToken(
    userId: string,
    tokenHash: string,
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    await this.usersCollection.updateOne(
      { _id: new ObjectId(userId) },
      {
        $pull: { refreshTokens: tokenHash } as any,
        $set: { updatedAt: new Date() },
      },
      { session },
    );
  }

  async clearRefreshTokens(
    userId: string,
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    await this.usersCollection.updateOne(
      { _id: new ObjectId(userId) },
      {
        $set: { refreshTokens: [], updatedAt: new Date() },
      },
      { session },
    );
  }

  async findCallAgents(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const agents = await this.usersCollection
      .find(
        {
          role: 'call_agent',
        },
        { session },
      )
      .toArray();

    return agents.map((agent) => ({
      ...agent,
      _id: agent._id.toString(),
    })) as IUser[];
  }

  async findSupervisors(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const supervisors = await this.usersCollection
      .find({ role: 'supervisor' }, { session })
      .toArray();

    return supervisors.map((s) => ({
      ...s,
      _id: s._id.toString(),
    })) as IUser[];
  }

  async findOnlineSupervisors(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const supervisors = await this.usersCollection
      .find(
        {
          role: 'supervisor',
          isCallAgentActive: true,
        },
        { session },
      )
      .toArray();

    return supervisors.map((s) => ({
      ...s,
      _id: s._id.toString(),
    })) as IUser[];
  }

  async findCallAgentsAndSupervisors(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const users = await this.usersCollection
      .find({ role: { $in: VOICE_HANDLER_ROLES } }, { session })
      .toArray();

    return users.map((u) => ({
      ...u,
      _id: u._id.toString(),
    })) as IUser[];
  }

  async findActiveCallAgents(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const agents = await this.usersCollection
      .find(
        {
          role: 'call_agent',
          isCallAgentActive: true,
        },
        { session },
      )
      .toArray();

    return agents.map((agent) => ({
      ...agent,
      _id: agent._id.toString(),
    })) as IUser[];
  }

  async findActiveVoiceUsers(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const users = await this.usersCollection
      .find(
        {
          role: { $in: VOICE_HANDLER_ROLES },
          isCallAgentActive: true,
        },
        { session },
      )
      .toArray();

    return users.map((u) => ({
      ...u,
      _id: u._id.toString(),
    })) as IUser[];
  }

  async findCallCentreManagers(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const managers = await this.usersCollection
      .find(
        {
          role: { $regex: /^admin$/i },
          $or: [
            { Call_centre_manager: true },
            { Call_centre_manager: "true" },
          ],
        },
        { session },
      )
      .toArray();

    return managers.map((manager) => ({
      ...manager,
      _id: manager._id.toString(),
    })) as IUser[];
  }

  async findAllAdmins(session?: ClientSession): Promise<IUser[]> {
    await this.init();
    const admins = await this.usersCollection
      .find(
        {
          role: { $regex: /^admin$/i },
        },
        { session },
      )
      .toArray();

    return admins.map((admin) => ({
      ...admin,
      _id: admin._id.toString(),
    })) as IUser[];
  }

  private async getTodayAttendedCallCountsByUserIds(
    userIds: string[],
    now: Date,
    session?: ClientSession,
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (userIds.length === 0) return counts;

    const todayStart = getStartOfDayIST(now);
    const objIds = userIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    const docs = await this.callDetailsCollection
      .find(
        {
          callUuid: { $not: /^testing_/ },
          createdAt: { $gte: todayStart },
          status: { $in: ['completed', 'connected', 'in-progress', 'held'] },
          $or: [
            { 'agent.userid': { $in: [...userIds, ...objIds] } },
            { 'currentAgent.userid': { $in: [...userIds, ...objIds] } },
            { 'participants.userId': { $in: userIds } },
          ],
        },
        {
          projection: {
            'agent.userid': 1,
            'currentAgent.userid': 1,
            'participants.userId': 1,
          },
          session,
        },
      )
      .toArray();

    const targetSet = new Set(userIds);
    for (const call of docs) {
      const callUserIds = new Set<string>();
      if (call.agent?.userid) callUserIds.add(String(call.agent.userid));
      if (call.currentAgent?.userid) callUserIds.add(String(call.currentAgent.userid));
      if (Array.isArray(call.participants)) {
        for (const p of call.participants) {
          if (p?.userId) callUserIds.add(String(p.userId));
        }
      }
      for (const uid of callUserIds) {
        if (targetSet.has(uid)) {
          counts.set(uid, (counts.get(uid) || 0) + 1);
        }
      }
    }

    return counts;
  }

  private computeQueueAnchorMs(user: any): number {
    const endMs = user?.lastCallEndedAt ? new Date(user.lastCallEndedAt).getTime() : 0;
    const onlineMs = user?.lastOnlineAt ? new Date(user.lastOnlineAt).getTime() : 0;
    const assignedMs = user?.lastCallAssignedAt ? new Date(user.lastCallAssignedAt).getTime() : 0;
    return Math.max(
      Number.isFinite(endMs) ? endMs : 0,
      Number.isFinite(onlineMs) ? onlineMs : 0,
      Number.isFinite(assignedMs) ? assignedMs : 0,
    );
  }

  private sortCandidatesLongestIdle(candidates: any[]): any[] {
    return [...candidates].sort((a, b) => {
      const anchorDiff = this.computeQueueAnchorMs(a) - this.computeQueueAnchorMs(b);
      if (anchorDiff !== 0) return anchorDiff;
      const slotA = parseInt(String(a?.agent || '').replace('agent_', ''), 10);
      const slotB = parseInt(String(b?.agent || '').replace('agent_', ''), 10);
      if (Number.isFinite(slotA) && Number.isFinite(slotB) && slotA !== slotB) {
        return slotA - slotB;
      }
      return String(a?.agent || '').localeCompare(String(b?.agent || ''));
    });
  }

  private async claimSortedCandidate(
    candidates: any[],
    filter: Record<string, any>,
    claimUpdate: Record<string, any>,
    session?: ClientSession,
  ): Promise<any | null> {
    const ordered = this.sortCandidatesLongestIdle(candidates);
    for (const candidate of ordered) {
      const claimed = await this.usersCollection.findOneAndUpdate(
        {
          ...filter,
          _id: candidate._id,
        },
        claimUpdate,
        {
          returnDocument: 'after',
          session,
        },
      );
      if (claimed) return claimed;
    }
    return null;
  }

  private async claimNextEligibleAgent(
    filter: Record<string, any>,
    claimUpdate: Record<string, any>,
    session?: ClientSession,
  ): Promise<any | null> {
    const candidates = await this.usersCollection
      .find(filter, {
        projection: {
          _id: 1,
          agent: 1,
          lastCallEndedAt: 1,
          lastOnlineAt: 1,
          lastCallAssignedAt: 1,
        },
        session,
      })
      .toArray();
    if (candidates.length === 0) return null;
    return this.claimSortedCandidate(candidates, filter, claimUpdate, session);
  }

  async findAndMarkAvailableAgent(
    callUuid: string,
    phoneNumber?: string,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const now = new Date();
    const cutoffTime = new Date(Date.now() - 90 * 1000); // 90 seconds heartbeat threshold

    const claimUpdate = {
      $set: {
        isBusy: true,
        currentCallUuid: callUuid,
        currentCallPhoneNumber: phoneNumber || null,
        lastCallAssignedAt: now,
        updatedAt: now,
      },
    };

    // Tier 1a: Online call_agent with healthy recent heartbeat (longest idle first)
    const tier1BaseFilter = {
      role: 'call_agent',
      isCallAgentActive: true,
      isBusy: false,
      agent: { $exists: true, $ne: 'not_available' },
    };
    let result = await this.claimNextEligibleAgent(
      { ...tier1BaseFilter, lastAgentActiveAt: { $gte: cutoffTime } },
      claimUpdate,
      session,
    );

    // Tier 1b: Fallback to any active non-busy call_agent (longest idle first)
    if (!result) {
      result = await this.claimNextEligibleAgent(tier1BaseFilter, claimUpdate, session);
    }

    // Tier 2: Fallback to online non-busy supervisors using real today attended counts from call_details
    if (!result) {
      const tier2BaseFilter = {
        role: 'supervisor',
        isCallAgentActive: true,
        isBusy: false,
        agent: { $exists: true, $ne: 'not_available' },
      };
      const candidateSupervisors = await this.usersCollection
        .find(tier2BaseFilter, {
          projection: {
            _id: 1,
            agent: 1,
            dailyCallTarget: 1,
            lastAgentActiveAt: 1,
            lastCallEndedAt: 1,
            lastOnlineAt: 1,
            lastCallAssignedAt: 1,
          },
          session,
        })
        .toArray();

      if (candidateSupervisors.length > 0) {
        const supIds = candidateSupervisors.map((s: any) => s._id.toString());
        const attendedMap = await this.getTodayAttendedCallCountsByUserIds(supIds, now, session);
        const underCapSupervisors = candidateSupervisors.filter((s: any) => {
          const cap = s.dailyCallTarget || getDefaultDailyTarget('supervisor');
          const attended = attendedMap.get(s._id.toString()) || 0;
          return attended < cap;
        });

        // Tier 2a: Healthy-heartbeat supervisor below daily attended target (longest idle first)
        if (underCapSupervisors.length > 0) {
          const healthyUnderCap = underCapSupervisors.filter(
            (s: any) => s.lastAgentActiveAt && new Date(s.lastAgentActiveAt).getTime() >= cutoffTime.getTime(),
          );
          if (healthyUnderCap.length > 0) {
            result = await this.claimSortedCandidate(
              healthyUnderCap,
              { ...tier2BaseFilter, lastAgentActiveAt: { $gte: cutoffTime } },
              claimUpdate,
              session,
            );
          }

          if (!result) {
            result = await this.claimSortedCandidate(
              underCapSupervisors,
              tier2BaseFilter,
              claimUpdate,
              session,
            );
          }
        }

        // Tier 2b: Emergency fallback to any online non-busy supervisor so incoming calls aren't dropped
        if (!result) {
          result = await this.claimSortedCandidate(
            candidateSupervisors,
            tier2BaseFilter,
            claimUpdate,
            session,
          );
        }
      }
    }

    if (!result) {
      return null;
    }

    return {
      ...result,
      _id: result._id.toString(),
    } as IUser;
  }

  async findAndMarkSpecificAgentBusy(
    targetUserId: string,
    callUuid: string,
    phoneNumber?: string,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    if (!ObjectId.isValid(targetUserId)) return null;

    const now = new Date();
    const result = await this.usersCollection.findOneAndUpdate(
      {
        _id: new ObjectId(targetUserId),
        role: { $in: VOICE_HANDLER_ROLES },
        isCallAgentActive: true,
        isBusy: false,
        agent: { $exists: true, $ne: 'not_available' },
      },
      {
        $set: {
          isBusy: true,
          currentCallUuid: callUuid,
          currentCallPhoneNumber: phoneNumber || null,
          lastCallAssignedAt: now,
          updatedAt: now,
        },
      },
      {
        returnDocument: 'after',
        session,
      },
    );

    if (!result) return null;
    return {
      ...result,
      _id: result._id.toString(),
    } as IUser;
  }

  async markAgentAsAvailableIfOnCall(
    userId: string,
    callUuid?: string | null,
    updateLastCallEnded: boolean = true,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    if (!ObjectId.isValid(userId)) return null;

    const now = new Date();
    const filter: any = { _id: new ObjectId(userId) };
    if (callUuid) {
      filter.currentCallUuid = callUuid;
    }

    const setFields: any = {
      isBusy: false,
      currentCallUuid: null,
      currentCallPhoneNumber: null,
      updatedAt: now,
    };
    if (updateLastCallEnded) {
      setFields.lastCallEndedAt = now;
    }

    const result = await this.usersCollection.findOneAndUpdate(
      filter,
      { $set: setFields },
      { returnDocument: 'after', session },
    );

    if (!result) return null;
    return {
      ...result,
      _id: result._id.toString(),
    } as IUser;
  }

  async findByCurrentCallUuid(callUuid: string, session?: ClientSession): Promise<IUser | null> {
    await this.init();
    const user = await this.usersCollection.findOne(
      { currentCallUuid: callUuid },
      { session }
    );
    if (!user) {
      return null;
    }
    return {
      ...user,
      _id: user._id.toString(),
    } as IUser;
  }

  async claimActiveSession(
    userId: string,
    sessionId: string,
    session?: ClientSession,
    forceTakeover: boolean = false,
  ): Promise<{ claimed: boolean; user: IUser | null }> {
    await this.init();
    const now = new Date();
    const filter: any = { _id: new ObjectId(userId) };
    if (!forceTakeover) {
      filter.$or = [
        { activeSessionId: null },
        { activeSessionId: { $exists: false } },
        { activeSessionId: '' },
        { activeSessionId: sessionId },
      ];
    }
    const result = await this.usersCollection.findOneAndUpdate(
      filter,
      {
        $set: {
          activeSessionId: sessionId,
          activeSessionCreatedAt: now,
          updatedAt: now,
        },
      },
      { returnDocument: 'after', session },
    );

    if (result) {
      return {
        claimed: true,
        user: { ...result, _id: result._id.toString() } as IUser,
      };
    }

    const existing = await this.findById(userId, session);
    return { claimed: false, user: existing };
  }

  async releaseActiveSession(
    userId: string,
    sessionId?: string | null,
    extraFields: Partial<IUser> = {},
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const now = new Date();
    const filter: any = { _id: new ObjectId(userId) };
    if (sessionId) {
      filter.activeSessionId = sessionId;
    }

    const { _id, ...sanitizedExtra } = extraFields;
    const result = await this.usersCollection.findOneAndUpdate(
      filter,
      {
        $set: {
          ...sanitizedExtra,
          activeSessionId: null,
          activeSessionCreatedAt: null,
          updatedAt: now,
        },
      },
      { returnDocument: 'after', session },
    );

    if (!result) return null;
    return {
      ...result,
      _id: result._id.toString(),
    } as IUser;
  }

  async findAllUsers(
    page: number = 1,
    limit: number = 100,
    search: string = '',
    session?: ClientSession,
  ): Promise<{ users: IUser[]; total: number }> {
    await this.init();
    const matchCriteria: any = {};
    if (search && search.trim()) {
      const sanitizedSearch = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(sanitizedSearch, 'i');
      matchCriteria.$or = [
        { firstName: searchRegex },
        { lastName: searchRegex },
        { email: searchRegex },
      ];
    }
    const total = await this.usersCollection.countDocuments(matchCriteria, { session });
    const skip = (page - 1) * limit;
    const rawUsers = await this.usersCollection
      .find(matchCriteria, { session, projection: { password: 0, refreshTokens: 0 } })
      .skip(skip)
      .limit(limit)
      .toArray();

    const users = rawUsers.map((u: any) => this.sanitizeUser(u));
    return { users, total };
  }

  async logAgentActivity(
    entry: Omit<IAgentActivityLog, '_id'>,
    session?: ClientSession,
  ): Promise<void> {
    await this.init();
    const userObjId = typeof entry.userId === 'string' && ObjectId.isValid(entry.userId)
      ? new ObjectId(entry.userId)
      : entry.userId;

    await this.activityLogsCollection.insertOne(
      {
        ...entry,
        userId: userObjId,
        timestamp: entry.timestamp || new Date(),
        dateKey: entry.dateKey || getDateKeyIST(entry.timestamp || new Date()),
      },
      { session },
    );
  }

  async getAgentActivityLogs(
    params: { userIds?: (string | ObjectId)[]; startDate?: Date; endDate?: Date },
    session?: ClientSession,
  ): Promise<IAgentActivityLog[]> {
    await this.init();
    const filter: any = {};

    if (params.userIds && params.userIds.length > 0) {
      const objIds: ObjectId[] = [];
      const strIds: string[] = [];
      for (const id of params.userIds) {
        const s = typeof id === 'string' ? id : id.toString();
        strIds.push(s);
        if (ObjectId.isValid(s)) objIds.push(new ObjectId(s));
      }
      filter.$or = [{ userId: { $in: objIds } }, { userId: { $in: strIds } }];
    }

    if (params.startDate || params.endDate) {
      filter.timestamp = {};
      if (params.startDate) filter.timestamp.$gte = params.startDate;
      if (params.endDate) filter.timestamp.$lte = params.endDate;
    }

    const docs = await this.activityLogsCollection
      .find(filter, { session })
      .sort({ timestamp: 1 })
      .toArray();

    return docs.map((d: any) => ({
      ...d,
      _id: d._id?.toString(),
      userId: d.userId?.toString(),
    })) as IAgentActivityLog[];
  }

  async getLatestAgentActivityBefore(
    userIds: (string | ObjectId)[],
    beforeDate: Date,
    session?: ClientSession,
  ): Promise<Map<string, IAgentActivityLog>> {
    await this.init();
    const result = new Map<string, IAgentActivityLog>();
    if (!userIds || userIds.length === 0) return result;

    const objIds: ObjectId[] = [];
    const strIds: string[] = [];
    for (const id of userIds) {
      const s = typeof id === 'string' ? id : id.toString();
      strIds.push(s);
      if (ObjectId.isValid(s)) objIds.push(new ObjectId(s));
    }

    const grouped = await this.activityLogsCollection
      .aggregate(
        [
          {
            $match: {
              $or: [{ userId: { $in: objIds } }, { userId: { $in: strIds } }],
              timestamp: { $lt: beforeDate },
            },
          },
          { $sort: { timestamp: -1 } },
          {
            $group: {
              _id: '$userId',
              latest: { $first: '$$ROOT' },
            },
          },
        ],
        { session },
      )
      .toArray();

    for (const row of grouped) {
      const doc = row?.latest;
      if (!doc) continue;
      const uid = doc.userId?.toString();
      if (!uid) continue;
      const existing = result.get(uid);
      if (!existing || new Date(doc.timestamp).getTime() > new Date(existing.timestamp).getTime()) {
        result.set(uid, {
          ...doc,
          _id: doc._id?.toString(),
          userId: uid,
        } as IAgentActivityLog);
      }
    }

    return result;
  }
}
