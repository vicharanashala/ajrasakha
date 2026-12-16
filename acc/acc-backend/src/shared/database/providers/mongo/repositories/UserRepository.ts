import { injectable, inject } from 'inversify';
import { Collection, Db, ObjectId, ClientSession } from 'mongodb';
import { GLOBAL_TYPES } from '#root/types.js';
import { MongoDatabase } from '../MongoDatabase.js';
import { IUserRepository } from '#shared/database/interfaces/IUserRepository.js';
import { IUser } from '#shared/interfaces/models.js';

@injectable()
export class UserRepository implements IUserRepository {
  private usersCollection: Collection<any>;

  constructor(
    @inject(GLOBAL_TYPES.Database)
    private readonly database: MongoDatabase,
  ) { }

  private async init() {
    if (!this.usersCollection) {
      const db = await this.database.init();
      this.usersCollection = db.collection('users');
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

  async findAndMarkAvailableAgent(
    callUuid: string,
    phoneNumber?: string,
    session?: ClientSession,
  ): Promise<IUser | null> {
    await this.init();
    const now = new Date();
    const cutoffTime = new Date(Date.now() - 90 * 1000); // 90 seconds heartbeat threshold

    // Prioritize agents that are genuinely online (have sent a heartbeat within 90 seconds)
    let result = await this.usersCollection.findOneAndUpdate(
      {
        role: 'call_agent',
        isCallAgentActive: true,
        isBusy: false,
        agent: { $exists: true, $ne: 'not_available' },
        lastAgentActiveAt: { $gte: cutoffTime },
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
        sort: { lastCallAssignedAt: 1, agent: 1 },
      },
    );

    // Fallback to any active agent if no heartbeat record exists yet
    if (!result) {
      result = await this.usersCollection.findOneAndUpdate(
        {
          role: 'call_agent',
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
          sort: { lastCallAssignedAt: 1, agent: 1 },
        },
      );
    }

    if (!result) {
      return null;
    }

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
}
