import 'reflect-metadata';
import {
  JsonController,
  Get,
  Post,
  Put,
  Body,
  HttpCode,
  Param,
  Authorized,
  CurrentUser,
  NotFoundError,
  Patch,
  QueryParams,
  BadRequestError,
} from 'routing-controllers';
import { OpenAPI } from 'routing-controllers-openapi';
import { inject, injectable } from 'inversify';
import { GLOBAL_TYPES } from '#root/types.js';
import { PLIVO_TYPES } from '#root/modules/plivo/types.js';
import type { PlivoService } from '#root/modules/plivo/services/PlivoService.js';
import { UserService } from '../services/UserService.js';
import type { IUser } from '#shared/interfaces/models.js';

@OpenAPI({
  tags: ['users'],
  description: 'Operations for managing call agent users',
})
@injectable()
@JsonController('/users')
export class UserController {
  constructor(
    @inject(GLOBAL_TYPES.UserService) private readonly userService: UserService,
    @inject(PLIVO_TYPES.PlivoService) private readonly plivoService: PlivoService,
  ) {}

  @Get('/me')
  @HttpCode(200)
  @Authorized()
  async getMe(@CurrentUser() currentUser: IUser): Promise<IUser> {
    const userId = currentUser._id.toString();
    const user = await this.userService.getUserById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    return user;
  }

  @Get('/call-agents')
  @HttpCode(200)
  @Authorized(['admin', 'supervisor'])
  async getCallAgents(): Promise<IUser[]> {
    return await this.userService.getCallAgents();
  }

  @Get('/supervisors')
  @HttpCode(200)
  @Authorized(['admin', 'supervisor'])
  async getSupervisors(): Promise<IUser[]> {
    return await this.userService.getSupervisors();
  }

  @Get('/team-members')
  @HttpCode(200)
  @Authorized(['admin', 'supervisor'])
  async getTeamMembers(): Promise<IUser[]> {
    return await this.userService.getTeamMembers();
  }

  @Get('/online-supervisors')
  @HttpCode(200)
  @Authorized(['call_agent', 'supervisor', 'admin'])
  async getOnlineSupervisors(
    @CurrentUser() currentUser: IUser,
  ): Promise<Array<{ _id: string; firstName: string; lastName?: string; email: string; isBusy?: boolean; agent?: string }>> {
    const callerId = currentUser?._id?.toString();
    const supervisors = await this.userService.getSupervisors();
    return supervisors
      .filter(
        (s) =>
          Boolean(s.isCallAgentActive) &&
          !s.isBusy &&
          s.agent &&
          s.agent !== 'not_available' &&
          String(s._id) !== callerId
      )
      .map((s) => ({
        _id: String(s._id),
        firstName: s.firstName,
        lastName: s.lastName,
        email: s.email,
        isBusy: s.isBusy,
        agent: s.agent,
      }));
  }

  @Get('/online-agents')
  @HttpCode(200)
  @Authorized(['supervisor', 'admin'])
  async getOnlineAgents(
    @CurrentUser() currentUser: IUser,
  ): Promise<Array<{ _id: string; firstName: string; lastName?: string; email: string; isBusy?: boolean; agent?: string }>> {
    const callerId = currentUser?._id?.toString();
    const agents = await this.userService.getCallAgents();
    return agents
      .filter(
        (a) =>
          Boolean(a.isCallAgentActive) &&
          !a.isBusy &&
          a.agent &&
          a.agent !== 'not_available' &&
          String(a._id) !== callerId
      )
      .map((a) => ({
        _id: String(a._id),
        firstName: a.firstName,
        lastName: a.lastName,
        email: a.email,
        isBusy: a.isBusy,
        agent: a.agent,
      }));
  }

  @Get('/call-centre-managers')
  @HttpCode(200)
  @Authorized(['admin'])
  async getCallCentreManagers(): Promise<IUser[]> {
    return await this.userService.getCallCentreManagers();
  }

  @Get('/admins')
  @HttpCode(200)
  @Authorized(['admin'])
  async getAllAdmins(): Promise<IUser[]> {
    return await this.userService.getAllAdminsList();
  }

  @Post('/set-call-agents')
  @HttpCode(200)
  @Authorized(['admin'])
  async setCallAgentStatus(
    @Body() body: { userId: string; isCallAgent: boolean; isCallAgentActive: boolean },
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    const { userId, isCallAgent, isCallAgentActive } = body;
    return await this.userService.setCallAgentStatus(userId, isCallAgent, isCallAgentActive, currentUser);
  }

  @Post('/set-supervisor')
  @HttpCode(200)
  @Authorized(['admin'])
  async setSupervisorStatus(
    @Body() body: { userId: string; isSupervisor: boolean; isCallAgentActive: boolean },
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    const { userId, isSupervisor, isCallAgentActive } = body;
    return await this.userService.setSupervisorStatus(userId, isSupervisor, isCallAgentActive, currentUser);
  }

  @Patch('/:id/daily-target')
  @HttpCode(200)
  @Authorized(['admin'])
  async updateDailyCallTarget(
    @Param('id') userId: string,
    @Body() body: { dailyCallTarget: number },
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    return await this.userService.updateDailyCallTarget(userId, body.dailyCallTarget, currentUser);
  }

  @Post('/set-call-centre-manager')
  @HttpCode(200)
  @Authorized(['admin'])
  async setCallCentreManagerStatus(
    @Body() body: { userId: string; isManager: boolean },
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    const { userId, isManager } = body;
    return await this.userService.setCallCentreManagerStatus(userId, isManager, currentUser);
  }

  @Patch('/call-agents/:id/toggle-active')
  @HttpCode(200)
  @Authorized(['admin'])
  async toggleCallAgentActive(
    @Param('id') userId: string,
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    return await this.userService.toggleCallAgentActive(userId, currentUser);
  }

  @Post('/:id/unlock-session')
  @HttpCode(200)
  @Authorized(['admin'])
  @OpenAPI({ summary: 'Unlock a locked single-session login for a call agent or supervisor' })
  async unlockUserSession(
    @Param('id') userId: string,
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    return await this.userService.unlockUserSession(userId, currentUser);
  }

  @Post('/call-agents/toggle-status')
  @HttpCode(200)
  @Authorized(['call_agent', 'supervisor'])
  async toggleAgentStatus(
    @Body() body: { online: boolean },
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    const userId = currentUser._id.toString();
    if (body.online) {
      return await this.userService.setAgentOnline(userId);
    } else {
      return await this.userService.setAgentOffline(userId);
    }
  }

  @Post('/call-agents/available')
  @HttpCode(200)
  @Authorized(['call_agent', 'supervisor'])
  async markAvailable(
    @CurrentUser() currentUser: IUser,
    @Body() body?: { callUuid?: string; callConnected?: boolean },
  ): Promise<IUser> {
    const userId = currentUser._id.toString();
    const user = await this.userService.getUserById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }
    if (user.isCallAgentActive && user.isBusy) {
      return await this.userService.markAgentAsAvailable(
        userId,
        body?.callUuid || null,
        Boolean(body?.callConnected),
      );
    }
    return user;
  }

  @Post('/call-agents/heartbeat')
  @HttpCode(200)
  @Authorized(['call_agent', 'supervisor'])
  @OpenAPI({ summary: 'Update call agent / supervisor heartbeat status' })
  async updateHeartbeat(
    @CurrentUser() currentUser: IUser,
    @Body() body?: { networkQuality?: 'healthy' | 'weak'; networkRtt?: number },
  ): Promise<{ success: boolean; isCallAgentActive: boolean; alerts?: any[] }> {
    const userId = currentUser._id.toString();
    const statusRes = await this.userService.updateAgentHeartbeat(userId, body?.networkQuality, body?.networkRtt);
    const alerts = this.plivoService.getAndClearAgentAlerts(userId);
    return { success: true, isCallAgentActive: statusRes.isCallAgentActive, alerts };
  }

  @Put('/')
  @HttpCode(200)
  @Authorized()
  async updateUser(
    @Body() body: any,
    @CurrentUser() currentUser: IUser,
  ): Promise<IUser> {
    const userId = currentUser._id.toString();
    const updatedUser = await this.userService.updateUser(userId, body);
    if (!updatedUser) {
      throw new NotFoundError('User not found');
    }
    return updatedUser;
  }

  @Get('/list')
  @HttpCode(200)
  @Authorized(['admin'])
  @OpenAPI({ summary: 'List all experts / users for agent assignment' })
  async getAllExperts(
    @QueryParams() query: { page?: number; limit?: number; search?: string; sort?: string; filter?: string },
  ): Promise<{ experts: IUser[]; totalExperts: number; totalPages: number }> {
    const page = Number(query.page) || 1;
    const limit = Number(query.limit) || 100;
    const search = query.search || '';
    return await this.userService.getAllExpertsList(page, limit, search);
  }
}
