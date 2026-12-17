import { ObjectId } from 'mongodb';

export type UserRole =
  | 'admin'
  | 'moderator'
  | 'expert'
  | 'pae_expert'
  | 'tester'
  | 'district_coordinator'
  | 'block_coordinator'
  | 'village_volunteer'
  | 'call_agent'
  | 'supervisor';

export const VOICE_HANDLER_ROLES: UserRole[] = ['call_agent', 'supervisor'];

export function isVoiceHandlerRole(role?: string): boolean {
  return role === 'call_agent' || role === 'supervisor';
}

export function getDefaultDailyTarget(role?: string): number {
  return role === 'supervisor' ? 25 : 45;
}

export interface IPreference {
  state: string;
  crop: string;
  domain: string | string[];
}

export type NotificationRetentionType = '3d' | '1w' | '2w' | '1m' | 'never';
export type UserStatus = 'active' | 'in-active';

export interface IUser {
  _id?: string | ObjectId;
  firebaseUID?: string;
  email: string;
  password?: string;
  isEmailVerified?: boolean;
  refreshTokens?: string[];
  passwordChangedAt?: Date;
  firstName: string;
  lastName?: string;
  preference?: IPreference | null;
  role: UserRole;
  isBlocked?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
  status?: UserStatus;
  avatar?: string;
  mobile?: string;
  isCallAgentActive?: boolean;
  Call_centre_manager?: boolean;
  agent?: string; // "not_available" or "agent_1", "agent_2", etc.
  isBusy?: boolean; // true if agent is currently in a call
  currentCallUuid?: string | null; // UUID of the current call being handled
  currentCallPhoneNumber?: string | null; // Phone number of caller/destination being handled
  lastAgentActiveAt?: Date;
  lastCallAssignedAt?: Date;
  networkQuality?: 'healthy' | 'weak';
  networkRtt?: number;
  dailyCallTarget?: number;
  lastOnlineAt?: Date;
  lastCallEndedAt?: Date;
  activeSessionId?: string | null;
  activeSessionCreatedAt?: Date | null;
}

export type AgentActivityEventType = 'online' | 'offline' | 'auto_offline';

export interface IAgentActivityLog {
  _id?: string | ObjectId;
  userId: string | ObjectId;
  role: UserRole;
  event: AgentActivityEventType;
  timestamp: Date;
  dateKey: string;
  reason?: string;
}
