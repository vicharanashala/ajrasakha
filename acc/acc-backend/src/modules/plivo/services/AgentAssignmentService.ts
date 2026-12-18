import { inject, injectable } from 'inversify';
import { GLOBAL_TYPES } from '#root/types.js';
import type { IUserRepository } from '#shared/database/interfaces/IUserRepository.js';
import type { IPlivoCredentialsRepository } from '#shared/database/interfaces/IPlivoCredentialsRepository.js';
import type { IUser } from '#shared/interfaces/models.js';
import { getDateKeyIST } from '#root/utils/supervisorEvents.js';
import { ClientSession } from 'mongodb';

@injectable()
export class AgentAssignmentService {
  constructor(
    @inject(GLOBAL_TYPES.UserRepository) private userRepository: IUserRepository,
    @inject(GLOBAL_TYPES.PlivoCredentialsRepository) private plivoCredentialsRepository: IPlivoCredentialsRepository
  ) {}

  async assignAgentNumber(userId: string, session?: ClientSession): Promise<string> {
    const existing = await this.userRepository.findById(userId, session);
    const activeAgents = await this.userRepository.findCallAgentsAndSupervisors(session);
    
    const assignedNumbers = new Set<string>();
    for (const agent of activeAgents) {
      if (agent._id?.toString() !== userId && agent.agent && agent.agent !== 'not_available' && agent.isCallAgentActive) {
        assignedNumbers.add(agent.agent);
      }
    }

    let agentNumber = 1;
    while (assignedNumbers.has(`agent_${agentNumber}`)) {
      agentNumber++;
    }

    const assignedAgent = `agent_${agentNumber}`;
    const now = new Date();
    const wasOnline = Boolean(existing?.isCallAgentActive);

    await this.userRepository.edit(userId, { 
      agent: assignedAgent,
      isCallAgentActive: true,
      isBusy: false,
      currentCallUuid: null,
      currentCallPhoneNumber: null,
      lastAgentActiveAt: now,
      ...(wasOnline ? {} : { lastOnlineAt: now }),
    }, session);

    if (existing && !wasOnline) {
      await this.userRepository.logAgentActivity({
        userId,
        role: existing.role,
        event: 'online',
        timestamp: now,
        dateKey: getDateKeyIST(now),
        reason: 'sip_assigned',
      }, session);
    }

    return assignedAgent;
  }

  async releaseAgentNumber(userId: string, session?: ClientSession): Promise<void> {
    const existing = await this.userRepository.findById(userId, session);
    await this.userRepository.edit(userId, { 
      agent: 'not_available',
      isCallAgentActive: false,
      isBusy: false,
      currentCallUuid: null,
      currentCallPhoneNumber: null
    }, session);

    if (existing?.isCallAgentActive) {
      const now = new Date();
      await this.userRepository.logAgentActivity({
        userId,
        role: existing.role,
        event: 'offline',
        timestamp: now,
        dateKey: getDateKeyIST(now),
        reason: 'sip_released',
      }, session);
    }
  }

  async findAvailableAgent(session?: ClientSession): Promise<IUser | null> {
    const activeAgents = await this.userRepository.findCallAgents(session);
    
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
  }

  async markAgentAsBusy(userId: string, callUuid: string, phoneNumber?: string, session?: ClientSession): Promise<void> {
    const now = new Date();
    await this.userRepository.edit(userId, { 
      isBusy: true,
      currentCallUuid: callUuid,
      currentCallPhoneNumber: phoneNumber || null,
      lastCallAssignedAt: now,
    }, session);
  }

  async markAgentAsAvailable(
    userId: string,
    callUuid?: string | null,
    updateLastCallEnded: boolean = true,
    session?: ClientSession,
  ): Promise<void> {
    await this.userRepository.markAgentAsAvailableIfOnCall(
      userId,
      callUuid || null,
      updateLastCallEnded,
      session,
    );
  }

  async findAndMarkAvailableAgent(callUuid: string, phoneNumber?: string, session?: ClientSession): Promise<IUser | null> {
    return await this.userRepository.findAndMarkAvailableAgent(callUuid, phoneNumber, session);
  }

  async findAndMarkSpecificAgentBusy(targetUserId: string, callUuid: string, phoneNumber?: string, session?: ClientSession): Promise<IUser | null> {
    return await this.userRepository.findAndMarkSpecificAgentBusy(targetUserId, callUuid, phoneNumber, session);
  }

  async getAgentCredentials(agentNumber: string): Promise<{ username: string }> {
    const cred = await this.plivoCredentialsRepository.findByAgentNumber(agentNumber);
    if (cred) {
      const sipUsername = cred.sipUri || (cred.username.startsWith('sip:') ? cred.username : `sip:${cred.username}@phone.plivo.com`);
      return { username: sipUsername };
    }

    const env = process.env;
    const username = env[`PLIVO_ENDPOINT_USERNAME_${agentNumber.toUpperCase()}`];

    if (!username) {
      throw new Error(`Credentials not found for ${agentNumber} in database or environment variables.`);
    }

    return { username };
  }
}
