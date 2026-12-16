import { ClientSession, ObjectId } from 'mongodb';
import { IUser } from '#root/shared/interfaces/models.js';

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
  findActiveCallAgents(session?: ClientSession): Promise<IUser[]>;
  findCallCentreManagers(session?: ClientSession): Promise<IUser[]>;
  findAllAdmins(session?: ClientSession): Promise<IUser[]>;
  findAndMarkAvailableAgent(callUuid: string, phoneNumber?: string, session?: ClientSession): Promise<IUser | null>;
  findByCurrentCallUuid(callUuid: string, session?: ClientSession): Promise<IUser | null>;
  findAllUsers(page?: number, limit?: number, search?: string, session?: ClientSession): Promise<{ users: IUser[]; total: number }>;
}
