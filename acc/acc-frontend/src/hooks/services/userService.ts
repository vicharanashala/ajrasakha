import type { IUser } from "@/types";
import { apiFetch } from "../api/api-fetch";
import { env } from "@/config/env";

const API_BASE_URL = env.apiBaseUrl();

export class UserService {
  private _baseUrl = `${API_BASE_URL}/users`;

  async getCurrentUser(): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/me`);
  }

  async getCallAgents(): Promise<IUser[] | null> {
    return apiFetch<IUser[]>(`${this._baseUrl}/call-agents`);
  }

  async getSupervisors(): Promise<IUser[] | null> {
    return apiFetch<IUser[]>(`${this._baseUrl}/supervisors`);
  }

  async getTeamMembers(): Promise<IUser[] | null> {
    return apiFetch<IUser[]>(`${this._baseUrl}/team-members`);
  }

  async getOnlineSupervisors(): Promise<Array<{ _id: string; firstName: string; lastName?: string; email: string; isBusy?: boolean; agent?: string }> | null> {
    return apiFetch<Array<{ _id: string; firstName: string; lastName?: string; email: string; isBusy?: boolean; agent?: string }>>(`${this._baseUrl}/online-supervisors`);
  }

  async getOnlineAgents(): Promise<Array<{ _id: string; firstName: string; lastName?: string; email: string; isBusy?: boolean; agent?: string }> | null> {
    return apiFetch<Array<{ _id: string; firstName: string; lastName?: string; email: string; isBusy?: boolean; agent?: string }>>(`${this._baseUrl}/online-agents`);
  }

  async getCallCentreManagers(): Promise<IUser[] | null> {
    return apiFetch<IUser[]>(`${this._baseUrl}/call-centre-managers`);
  }

  async getAllAdmins(): Promise<IUser[] | null> {
    return apiFetch<IUser[]>(`${this._baseUrl}/admins`);
  }

  async setCallAgentStatus(userId: string, isCallAgent: boolean, isCallAgentActive: boolean): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/set-call-agents`, {
      method: "POST",
      body: JSON.stringify({ userId, isCallAgent, isCallAgentActive }),
    });
  }

  async setSupervisorStatus(userId: string, isSupervisor: boolean, isCallAgentActive: boolean): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/set-supervisor`, {
      method: "POST",
      body: JSON.stringify({ userId, isSupervisor, isCallAgentActive }),
    });
  }

  async updateDailyCallTarget(userId: string, dailyCallTarget: number): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/${encodeURIComponent(userId)}/daily-target`, {
      method: "PATCH",
      body: JSON.stringify({ dailyCallTarget }),
    });
  }

  async setCallCentreManagerStatus(userId: string, isManager: boolean): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/set-call-centre-manager`, {
      method: "POST",
      body: JSON.stringify({ userId, isManager }),
    });
  }

  async toggleCallAgentActive(userId: string): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/call-agents/${userId}/toggle-active`, {
      method: "PATCH",
    });
  }

  async unlockUserSession(userId: string): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/${encodeURIComponent(userId)}/unlock-session`, {
      method: "POST",
    });
  }

  async toggleAgentStatus(online: boolean): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/call-agents/toggle-status`, {
      method: "POST",
      body: JSON.stringify({ online }),
    });
  }

  async markAgentAsAvailable(data?: { callUuid?: string | null; callConnected?: boolean }): Promise<IUser | null> {
    return apiFetch<IUser>(`${this._baseUrl}/call-agents/available`, {
      method: "POST",
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  async sendHeartbeat(data?: {
    networkQuality?: "healthy" | "weak";
    networkRtt?: number;
  }): Promise<{ success: boolean; isCallAgentActive?: boolean; alerts?: any[] } | null> {
    return apiFetch<{ success: boolean; isCallAgentActive?: boolean; alerts?: any[] }>(`${this._baseUrl}/call-agents/heartbeat`, {
      method: "POST",
      body: data ? JSON.stringify(data) : undefined,
    });
  }

  async edit(user: Partial<IUser>): Promise<void | null> {
    return apiFetch<void>(`${this._baseUrl}/`, {
      method: "PUT",
      body: JSON.stringify({ ...user }),
    });
  }

  async useGetAllExperts(page: number = 1, limit: number = 100, search: string = '', sort: string = '', filter: string = ''): Promise<{ experts: IUser[]; totalExperts: number; totalPages: number } | null> {
    return apiFetch<{ experts: IUser[]; totalExperts: number; totalPages: number }>(`${this._baseUrl}/list?page=${page}&limit=${limit}&search=${search}&sort=${sort}&filter=${filter}`);
  }
}
