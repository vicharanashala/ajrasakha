import { ClientSession, ObjectId } from 'mongodb';
import { IAgentActivityLog, IUser } from '#root/shared/interfaces/models.js';

export interface IUserRepository {
  findById(id: string | ObjectId, session?: ClientSession): Promise<IUser | null>;
  findByIdWithCredentials(id: string | ObjectId, session?: ClientSession): Promise<IUser | null>;
  findByEmail(email: string, session?: ClientSession): Promise<IUser | null>;
  findByEmailWithCredentials(email: string, session?: ClientSession): Promise<IUser | null>;
  findByFirebaseUID(firebaseUID: string, session?: ClientSession): Promise<IUser | null>;
  edit(userId: string, userData: Partial<IUser>, session?: ClientSession): Promise<IUser>;
  addRefreshToken(userId: string, tokenHash: string, session?: ClientSession): Promise<void>;
  removeRefreshToken(userId: string, tokenHash: string, session?: ClientSession): Promise<void>;
  clearRefreshTokens(userId: string, session?: ClientSession): Promise<void>;
  findCallAgents(session?: ClientSession): Promise<IUser[]>;
  findSupervisors(session?: ClientSession): Promise<IUser[]>;
  findOnlineSupervisors(session?: ClientSession): Promise<IUser[]>;
  findCallAgentsAndSupervisors(session?: ClientSession): Promise<IUser[]>;
  findActiveCallAgents(session?: ClientSession): Promise<IUser[]>;
  findActiveVoiceUsers(session?: ClientSession): Promise<IUser[]>;
  findCallCentreManagers(session?: ClientSession): Promise<IUser[]>;
  findAllAdmins(session?: ClientSession): Promise<IUser[]>;
  findAndMarkAvailableAgent(callUuid: string, phoneNumber?: string, session?: ClientSession): Promise<IUser | null>;
  findAndMarkSpecificAgentBusy(
    targetUserId: string,
    callUuid: string,
    phoneNumber?: string,
    session?: ClientSession
  ): Promise<IUser | null>;
  markAgentAsAvailableIfOnCall(
    userId: string,
    callUuid?: string | null,
    updateLastCallEnded?: boolean,
    session?: ClientSession
  ): Promise<IUser | null>;
  findByCurrentCallUuid(callUuid: string, session?: ClientSession): Promise<IUser | null>;
  claimActiveSession(
    userId: string,
    sessionId: string,
    session?: ClientSession,
    forceTakeover?: boolean,
  ): Promise<{ claimed: boolean; user: IUser | null }>;
  releaseActiveSession(
    userId: string,
    sessionId?: string | null,
    extraFields?: Partial<IUser>,
    session?: ClientSession,
  ): Promise<IUser | null>;
  findAllUsers(page?: number, limit?: number, search?: string, session?: ClientSession): Promise<{ users: IUser[]; total: number }>;
  logAgentActivity(entry: Omit<IAgentActivityLog, '_id'>, session?: ClientSession): Promise<void>;
  getAgentActivityLogs(
    params: { userIds?: (string | ObjectId)[]; startDate?: Date; endDate?: Date },
    session?: ClientSession
  ): Promise<IAgentActivityLog[]>;
  getLatestAgentActivityBefore(
    userIds: (string | ObjectId)[],
    beforeDate: Date,
    session?: ClientSession
  ): Promise<Map<string, IAgentActivityLog>>;
}
