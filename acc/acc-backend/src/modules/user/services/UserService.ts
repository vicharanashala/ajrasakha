import { injectable, inject } from 'inversify';
import { ClientSession } from 'mongodb';
import { BadRequestError, ForbiddenError, InternalServerError, NotFoundError, getFromContainer } from 'routing-controllers';
import { GLOBAL_TYPES } from '#root/types.js';
import type { IUserRepository } from '#shared/database/interfaces/IUserRepository.js';
import { MongoDatabase } from '#shared/database/providers/mongo/MongoDatabase.js';
import { BaseService } from '#shared/classes/BaseService.js';
import type { IUser } from '#shared/interfaces/models.js';
import { getDefaultDailyTarget, isVoiceHandlerRole } from '#shared/interfaces/models.js';
import { FirebaseAuthService } from '#root/modules/auth/services/FirebaseAuthService.js';
import { broadcastToSupervisors, getDateKeyIST } from '#root/utils/supervisorEvents.js';
import { sendSseAlertToAgent } from '#root/utils/agentEvents.js';

@injectable()
export class UserService extends BaseService {
  constructor(
    @inject(GLOBAL_TYPES.UserRepository)
    private readonly userRepo: IUserRepository,
    @inject(GLOBAL_TYPES.Database)
    private readonly database: MongoDatabase,
  ) {
    super(database);
  }

  async getCallAgents(): Promise<IUser[]> {
    return await this._withTransaction(async (session: ClientSession) => {
      const agents = await this.userRepo.findCallAgents(session);
      // Cleanup: reset agent field for any inactive call agents retaining legacy agent_x numbers
      for (const agent of agents) {
        if (!agent.isCallAgentActive && agent.agent && agent.agent !== 'not_available') {
          await this.userRepo.edit(agent._id.toString(), {
            agent: 'not_available',
            isBusy: false,
            currentCallUuid: null,
          }, session);
          agent.agent = 'not_available';
          agent.isBusy = false;
          agent.currentCallUuid = null;
        }
      }
      return agents;
    });
  }

  async getSupervisors(): Promise<IUser[]> {
    return await this._withTransaction(async (session: ClientSession) => {
      const supervisors = await this.userRepo.findSupervisors(session);
      for (const sup of supervisors) {
        if (!sup.isCallAgentActive && sup.agent && sup.agent !== 'not_available') {
          await this.userRepo.edit(sup._id.toString(), {
            agent: 'not_available',
            isBusy: false,
            currentCallUuid: null,
          }, session);
          sup.agent = 'not_available';
          sup.isBusy = false;
          sup.currentCallUuid = null;
        }
      }
      return supervisors;
    });
  }

  async getTeamMembers(): Promise<IUser[]> {
    return await this._withTransaction(async (session: ClientSession) => {
      return await this.userRepo.findCallAgentsAndSupervisors(session);
    });
  }

  async getCallCentreManagers(): Promise<IUser[]> {
    return await this._withTransaction(async (session: ClientSession) => {
      return await this.userRepo.findCallCentreManagers(session);
    });
  }

  async getAllAdminsList(): Promise<IUser[]> {
    return await this._withTransaction(async (session: ClientSession) => {
      return await this.userRepo.findAllAdmins(session);
    });
  }

  private async _transitionAgentOnline(
    userId: string,
    reason: 'manual_toggle' | 'admin_toggle',
    session: ClientSession,
    extraFields: Partial<IUser> = {},
  ): Promise<IUser> {
    const user = await this.userRepo.findById(userId, session);
    if (!user) {
      throw new NotFoundError(`User with ID ${userId} not found`);
    }

    const effectiveRole = (extraFields.role || user.role) as IUser['role'];
    if (!isVoiceHandlerRole(effectiveRole)) {
      throw new BadRequestError('User is not a call agent or supervisor');
    }

    const alreadyOnline = Boolean(user.isCallAgentActive) && Boolean(user.agent) && user.agent !== 'not_available';
    const now = new Date();
    const todayKey = getDateKeyIST(now);

    let assignedAgent = user.agent;
    if (!alreadyOnline) {
      const allVoiceUsers = await this.userRepo.findCallAgentsAndSupervisors(session);
      const assignedNumbers = new Set<string>();
      for (const agent of allVoiceUsers) {
        if (agent._id?.toString() !== userId && agent.agent && agent.agent !== 'not_available' && agent.isCallAgentActive) {
          assignedNumbers.add(agent.agent);
        }
      }

      let agentNumber = 1;
      while (assignedNumbers.has(`agent_${agentNumber}`)) {
        agentNumber++;
      }
      assignedAgent = `agent_${agentNumber}`;
    }

    const updateFields: Partial<IUser> = {
      ...extraFields,
      agent: assignedAgent,
      isCallAgentActive: true,
      lastAgentActiveAt: now,
      ...(alreadyOnline ? {} : {
        isBusy: false,
        currentCallUuid: null,
        currentCallPhoneNumber: null,
        lastOnlineAt: now,
      }),
    };

    const savedUser = await this.userRepo.edit(userId, updateFields, session);

    if (!user.isCallAgentActive) {
      await this.userRepo.logAgentActivity(
        {
          userId,
          role: effectiveRole,
          event: 'online',
          timestamp: now,
          dateKey: todayKey,
          reason,
        },
        session,
      );
    }

    return savedUser;
  }

  private async _transitionAgentOffline(
    userId: string,
    reason: 'manual_toggle' | 'heartbeat_timeout' | 'admin_toggle' | 'role_changed',
    session: ClientSession,
    extraFields: Partial<IUser> = {},
  ): Promise<IUser> {
    const user = await this.userRepo.findById(userId, session);
    if (!user) {
      throw new NotFoundError(`User with ID ${userId} not found`);
    }

    const now = new Date();
    const todayKey = getDateKeyIST(now);
    const wasOnline = Boolean(user.isCallAgentActive);

    const savedUser = await this.userRepo.edit(
      userId,
      {
        ...extraFields,
        agent: 'not_available',
        isCallAgentActive: false,
        isBusy: false,
        currentCallUuid: null,
        currentCallPhoneNumber: null,
      },
      session,
    );

    if (wasOnline) {
      await this.userRepo.logAgentActivity(
        {
          userId,
          role: user.role,
          event: reason === 'heartbeat_timeout' ? 'auto_offline' : 'offline',
          timestamp: now,
          dateKey: todayKey,
          reason,
        },
        session,
      );
    }

    return savedUser;
  }

  async setCallAgentStatus(
    userId: string,
    isCallAgent: boolean,
    isCallAgentActive: boolean,
    requestingUser: IUser,
  ): Promise<IUser> {
    const updatedUser = await this._withTransaction(async (session: ClientSession) => {
      if (requestingUser.role !== 'admin' || !requestingUser.Call_centre_manager) {
        throw new ForbiddenError('Only an Admin who is a Call Centre Manager can manage call agents');
      }
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }

      if (isCallAgent && isCallAgentActive) {
        throw new BadRequestError('Admin cannot set an agent online. Agents must go online from their own dashboard.');
      }

      const newRole = isCallAgent ? 'call_agent' : 'expert';
      const targetFields: Partial<IUser> = {
        role: newRole,
        ...(isCallAgent && !user.dailyCallTarget ? { dailyCallTarget: getDefaultDailyTarget('call_agent') } : {}),
      };

      if (!isCallAgent) {
        return await this._transitionAgentOffline(
          userId,
          'role_changed',
          session,
          {
            ...targetFields,
            activeSessionId: null,
            activeSessionCreatedAt: null,
          },
        );
      }

      if (user.isCallAgentActive) {
        return await this._transitionAgentOffline(
          userId,
          'admin_toggle',
          session,
          targetFields,
        );
      }

      return await this.userRepo.edit(userId, targetFields, session);
    });
    broadcastToSupervisors('agent_status_changed', { userId });
    return updatedUser;
  }

  async setSupervisorStatus(
    userId: string,
    isSupervisor: boolean,
    isCallAgentActive: boolean,
    requestingUser: IUser,
  ): Promise<IUser> {
    const updatedUser = await this._withTransaction(async (session: ClientSession) => {
      if (requestingUser.role !== 'admin' || !requestingUser.Call_centre_manager) {
        throw new ForbiddenError('Only an Admin who is a Call Centre Manager can manage supervisors');
      }
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }

      if (isSupervisor && isCallAgentActive) {
        throw new BadRequestError('Admin cannot set a supervisor online. Supervisors must go online from their own dashboard.');
      }

      const newRole = isSupervisor ? 'supervisor' : 'expert';
      const targetFields: Partial<IUser> = {
        role: newRole,
        ...(isSupervisor ? { dailyCallTarget: user.dailyCallTarget && user.role === 'supervisor' ? user.dailyCallTarget : getDefaultDailyTarget('supervisor') } : {}),
      };

      if (!isSupervisor) {
        return await this._transitionAgentOffline(
          userId,
          'role_changed',
          session,
          {
            ...targetFields,
            activeSessionId: null,
            activeSessionCreatedAt: null,
          },
        );
      }

      if (user.isCallAgentActive) {
        return await this._transitionAgentOffline(
          userId,
          'admin_toggle',
          session,
          targetFields,
        );
      }

      return await this.userRepo.edit(userId, targetFields, session);
    });
    broadcastToSupervisors('agent_status_changed', { userId });
    return updatedUser;
  }

  async updateDailyCallTarget(
    userId: string,
    dailyCallTarget: number,
    requestingUser: IUser,
  ): Promise<IUser> {
    if (requestingUser.role !== 'admin' || !requestingUser.Call_centre_manager) {
      throw new ForbiddenError('Only an Admin who is a Call Centre Manager can update daily call targets');
    }
    const targetNum = Math.round(Number(dailyCallTarget));
    if (!Number.isFinite(targetNum) || targetNum < 1 || targetNum > 500) {
      throw new BadRequestError('dailyCallTarget must be between 1 and 500');
    }

    return await this._withTransaction(async (session: ClientSession) => {
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }
      if (!isVoiceHandlerRole(user.role)) {
        throw new BadRequestError('Daily call targets can only be set for call agents or supervisors');
      }
      const updated = await this.userRepo.edit(userId, { dailyCallTarget: targetNum }, session);
      broadcastToSupervisors('agent_status_changed', { userId });
      return updated;
    });
  }

  async toggleCallAgentActive(userId: string, requestingUser: IUser): Promise<IUser> {
    const updatedUser = await this._withTransaction(async (session: ClientSession) => {
      if (requestingUser.role !== 'admin' || !requestingUser.Call_centre_manager) {
        throw new ForbiddenError('Only an Admin who is a Call Centre Manager can make call agents or supervisors offline');
      }
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }

      if (!user.isCallAgentActive) {
        throw new BadRequestError('Offline users cannot be set online by Admin. They must go online from their own dashboard.');
      }

      if (user.isBusy) {
        throw new BadRequestError('Cannot set user offline while they are handling an active call. Please wait until the call ends.');
      }

      if (isVoiceHandlerRole(user.role)) {
        return await this._transitionAgentOffline(userId, 'admin_toggle', session);
      }

      return await this.userRepo.edit(
        userId,
        {
          isCallAgentActive: false,
          agent: 'not_available',
          isBusy: false,
          currentCallUuid: null,
          currentCallPhoneNumber: null,
        },
        session,
      );
    });

    sendSseAlertToAgent(userId, {
      type: 'agent_forced_offline',
      reason: 'admin_toggle',
      timestamp: new Date().toISOString(),
    });
    broadcastToSupervisors('agent_status_changed', {
      userId,
      status: 'offline',
      reason: 'admin_toggle',
    });
    return updatedUser;
  }

  async unlockUserSession(userId: string, requestingUser: IUser): Promise<IUser> {
    const updatedUser = await this._withTransaction(async (session: ClientSession) => {
      if (requestingUser.role !== 'admin' || !requestingUser.Call_centre_manager) {
        throw new ForbiddenError('Only an Admin who is a Call Centre Manager can unlock user sessions');
      }
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }

      if (isVoiceHandlerRole(user.role) && user.isCallAgentActive && !user.isBusy) {
        return await this._transitionAgentOffline(userId, 'admin_toggle', session, {
          activeSessionId: null,
          activeSessionCreatedAt: null,
        });
      }

      return await this.userRepo.edit(
        userId,
        {
          activeSessionId: null,
          activeSessionCreatedAt: null,
        },
        session,
      );
    });

    sendSseAlertToAgent(userId, {
      type: 'session_unlocked',
      reason: 'admin_unlock',
      timestamp: new Date().toISOString(),
    });
    broadcastToSupervisors('agent_status_changed', {
      userId,
      status: updatedUser.isCallAgentActive ? 'online' : 'offline',
      reason: 'session_unlocked',
    });
    return updatedUser;
  }

  async setCallCentreManagerStatus(
    targetUserId: string,
    isManager: boolean,
    requestingUser: IUser,
  ): Promise<IUser> {
    return await this._withTransaction(async (session: ClientSession) => {
      if (requestingUser.role !== 'admin' || !requestingUser.Call_centre_manager) {
        throw new ForbiddenError('Only an Admin who is a Call Centre Manager can manage Call Centre Managers');
      }

      const targetUser = await this.userRepo.findById(targetUserId, session);
      if (!targetUser) {
        throw new NotFoundError(`User with ID ${targetUserId} not found`);
      }

      if (targetUser.role !== 'admin') {
        throw new BadRequestError('Only users with admin role can be assigned as Call Centre Manager');
      }

      if (!isManager) {
        if (targetUser._id?.toString() === requestingUser._id?.toString()) {
          throw new BadRequestError('You cannot remove yourself as a Call Centre Manager');
        }

        const allManagers = await this.userRepo.findCallCentreManagers(session);
        if (allManagers.length <= 1) {
          throw new BadRequestError('Cannot remove the sole remaining Call Centre Manager');
        }
      }

      const updatedUser = await this.userRepo.edit(
        targetUserId,
        { Call_centre_manager: isManager },
        session,
      );

      return updatedUser;
    });
  }

  async setAgentOnline(userId: string): Promise<IUser> {
    const updatedUser = await this._withTransaction(async (session: ClientSession) => {
      return await this._transitionAgentOnline(userId, 'manual_toggle', session);
    });

    broadcastToSupervisors('agent_status_changed', {
      userId,
      status: 'online',
      agent: updatedUser.agent,
    });
    return updatedUser;
  }

  async setAgentOffline(
    userId: string,
    reason: 'manual_toggle' | 'heartbeat_timeout' = 'manual_toggle',
  ): Promise<IUser> {
    const updatedUser = await this._withTransaction(async (session: ClientSession) => {
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }

      if (!isVoiceHandlerRole(user.role)) {
        throw new BadRequestError('User is not a call agent or supervisor');
      }

      return await this._transitionAgentOffline(userId, reason, session);
    });

    broadcastToSupervisors('agent_status_changed', {
      userId,
      status: 'offline',
      reason,
    });
    return updatedUser;
  }

  async updateAgentHeartbeat(
    userId: string,
    networkQuality?: 'healthy' | 'weak',
    networkRtt?: number
  ): Promise<{ isCallAgentActive: boolean }> {
    return await this._withTransaction(async (session: ClientSession) => {
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }

      if (!isVoiceHandlerRole(user.role)) {
        throw new BadRequestError('User is not a call agent or supervisor');
      }

      const updateData: any = {
        lastAgentActiveAt: new Date(),
      };
      if (networkQuality !== undefined) {
        updateData.networkQuality = networkQuality;
      }
      if (networkRtt !== undefined) {
        updateData.networkRtt = networkRtt;
      }

      await this.userRepo.edit(userId, updateData, session);
      return { isCallAgentActive: Boolean(user.isCallAgentActive) };
    });
  }

  async cleanupInactiveAgents(): Promise<void> {
    const activeAgents = await this.userRepo.findActiveVoiceUsers();
    if (activeAgents.length === 0) {
      return;
    }

    const oneMinuteAgo = new Date(Date.now() - 75 * 1000); // 75 seconds ago
    const inactiveAgents = activeAgents.filter(
      agent =>
        !agent.lastAgentActiveAt || new Date(agent.lastAgentActiveAt) < oneMinuteAgo
    );

    if (inactiveAgents.length > 0) {
      for (const agent of inactiveAgents) {
        try {
          const userId = agent._id.toString();
          console.log(`♻️ [AGENT-CLEANUP] Marking inactive ${agent.role} ${agent.agent} (ID: ${userId}) offline due to missing heartbeat`);
          await this.setAgentOffline(userId, 'heartbeat_timeout');
        } catch (error) {
          console.error(`[AGENT-CLEANUP] Failed to mark agent ${agent._id} offline:`, error);
        }
      }
    }
  }

  async setAgentBusy(userId: string, callUuid: string, phoneNumber?: string): Promise<IUser> {
    return await this._withTransaction(async (session: ClientSession) => {
      const user = await this.userRepo.findById(userId, session);
      if (!user) {
        throw new NotFoundError(`User with ID ${userId} not found`);
      }

      const updatedUser = await this.userRepo.edit(userId, {
        isBusy: true,
        currentCallUuid: callUuid,
        currentCallPhoneNumber: phoneNumber || null
      }, session);

      return updatedUser;
    });
  }

  async markAgentAsAvailable(
    userId: string,
    callUuid?: string | null,
    updateLastCallEnded: boolean = false,
  ): Promise<IUser> {
    const existing = await this.userRepo.findById(userId);
    if (!existing) {
      throw new NotFoundError(`User with ID ${userId} not found`);
    }

    const updated = await this.userRepo.markAgentAsAvailableIfOnCall(
      userId,
      callUuid || null,
      updateLastCallEnded,
    );

    if (updated) {
      broadcastToSupervisors('agent_status_changed', { userId, status: 'available' });
      return updated;
    }

    return existing;
  }

  async findAvailableAgent(): Promise<IUser | null> {
    return await this._withTransaction(async (session: ClientSession) => {
      const activeAgents = await this.userRepo.findCallAgents(session);
      const availableAgents = activeAgents.filter(
        agent => 
          agent.isCallAgentActive === true && 
          agent.isBusy === false && 
          agent.agent && 
          agent.agent !== 'not_available'
      );

      if (availableAgents.length === 0) {
        return null;
      }

      availableAgents.sort((a, b) => {
        const numA = parseInt(a.agent?.replace('agent_', '') || '999');
        const numB = parseInt(b.agent?.replace('agent_', '') || '999');
        return numA - numB;
      });

      return availableAgents[0];
    });
  }

  async findAndMarkAvailableAgent(callUuid: string, phoneNumber?: string): Promise<IUser | null> {
    return await this.userRepo.findAndMarkAvailableAgent(callUuid, phoneNumber);
  }

  async getUserById(userId: string): Promise<IUser | null> {
    return await this._withTransaction(async (session: ClientSession) => {
      return await this.userRepo.findById(userId, session);
    });
  }

  async getUserByEmail(email: string): Promise<IUser | null> {
    return await this._withTransaction(async (session: ClientSession) => {
      return await this.userRepo.findByEmail(email, session);
    });
  }

  async updateUser(userId: string, data: Partial<IUser>): Promise<IUser> {
    try {
      if (!userId) throw new NotFoundError('User ID is required');

      const editableFields = [
        'firstName',
        'lastName',
        'mobile',
        'university',
        'preference',
        'avatar',
      ] as const;
      const sanitizedData: Partial<IUser> = {};

      for (const field of editableFields) {
        if (Object.prototype.hasOwnProperty.call(data, field)) {
          (sanitizedData as any)[field] = (data as any)[field];
        }
      }

      if (
        Object.keys(sanitizedData).length === 0 &&
        Object.keys(data).length > 0
      ) {
        throw new BadRequestError('No editable profile fields provided');
      }

      if (sanitizedData.firstName !== undefined && !sanitizedData.firstName.trim())
        throw new BadRequestError('Firstname cannot be empty or blank space');

      const authService = getFromContainer(FirebaseAuthService);

      return this._withTransaction(async (session: ClientSession) => {
        const updatedUser = await this.userRepo.edit(userId, sanitizedData, session);
        if (!updatedUser)
          throw new NotFoundError(`User with ID ${userId} not found`);
        if (sanitizedData.firstName || sanitizedData.lastName) {
          await authService.updateFirebaseUser(updatedUser.firebaseUID, {
            firstName: sanitizedData.firstName ?? updatedUser.firstName,
            lastName: sanitizedData.lastName ?? updatedUser.lastName,
          });
        }
        return updatedUser;
      });
    } catch (error) {
      throw new InternalServerError(
        `Failed to update user with ID ${userId}: ${error}`,
      );
    }
  }

  async getAllExpertsList(
    page: number = 1,
    limit: number = 100,
    search: string = '',
  ): Promise<{ experts: IUser[]; totalExperts: number; totalPages: number }> {
    return await this._withTransaction(async (session: ClientSession) => {
      const { users, total } = await this.userRepo.findAllUsers(page, limit, search, session);
      const totalPages = Math.ceil(total / limit) || 1;
      return { experts: users, totalExperts: total, totalPages };
    });
  }
}
