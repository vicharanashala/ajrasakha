import { apiFetch, getCurrentUser } from "../../api/api-fetch";
import { getIdToken } from "firebase/auth";
import { env } from "@/config/env";

const API_BASE_URL = env.apiBaseUrl();

export interface QAMetadata {
  extracted_query: string;
  extracted_crop: string;
  extracted_state: string;
  extracted_district: string;
  extracted_domain: string;
  extracted_season: string;
}

export interface QAItem {
  question: string;
  answer: string;
  agri_specialist: string;
  referenceSource: string;
  id: string;
  weather?: any;
  authorName?: string;
  sourceName?: string;
  sourceLink?: string;
}

export interface QAPairs {
  metadata: QAMetadata;
  QnA: QAItem[];
}

export interface CallQuery {
  _id?: string;
  callUuid: string;
  type?: 'GDB' | 'AI-drafted';
  metadata: {
    extracted_query?: string;
    extracted_crop?: string;
    extracted_state?: string;
    extracted_district?: string;
    extracted_block?: string;
    extracted_village?: string;
    extracted_domain?: string | string[];
    extracted_season?: string;
    standardized_domains?: string[];
    [key: string]: any;
  };
  question: string;
  answer: string;
  citations?: any[];
  agri_specialist?: string;
  referenceSource?: string;
  authorName?: string;
  sourceName?: string;
  sourceLink?: string;
  weather?: any;
  reviewQuestionId?: string;
  reviewStatus?: 'not_submitted' | 'pending_review' | 'approved' | 'rejected' | 'submission_failed';
  reviewSlaExpiresAt?: string;
  reviewedAnswer?: string;
  reviewedSources?: any[];
  reviewedBy?: string;
  reviewedAt?: string;
  farmerFollowUpStatus?: 'pending' | 'called' | 'resolved';
  farmerFollowUpAt?: string;
  farmerFollowUpNotes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CallRecordingItem {
  recordingId: string;
  storagePath?: string;
  storageBucket?: string;
  duration: number;
  durationMs?: number;
  format?: 'mp3' | 'wav';
  status: 'recording' | 'processing' | 'completed' | 'failed';
  sizeBytes?: number;
  createdAt?: string;
}

export interface CallTranscriptMessage {
  track: 'inbound' | 'outbound';
  speaker?: 'caller' | 'agent' | 'supervisor';
  speakerName?: string;
  originalText?: string;
  translatedText?: string;
  text?: string;
  detectedLanguage?: string;
  timestamp?: string | Date;
}

export interface CallParticipantEntry {
  userId: string;
  name?: string;
  email?: string;
  role: 'call_agent' | 'supervisor';
  joinType: 'initial' | 'agent_added' | 'barge_in' | 'diverted' | 'warm_transfer';
  participantUuid?: string;
  legCallUuid?: string;
  status?: 'ringing' | 'joined' | 'left' | 'failed';
  joinedAt?: string;
  leftAt?: string;
  durationSeconds?: number;
}

export interface CallTimelineEvent {
  type: string;
  timestamp: string;
  actorUserId?: string;
  actorName?: string;
  targetUserId?: string;
  targetName?: string;
  summary: string;
  metadata?: Record<string, any>;
}

export interface CallHistoryItem {
  uuid: string;
  from: string;
  to: string;
  duration: number;
  status: string;
  startTime: string;
  direction: string;
  agentUserId?: string;
  agentUsername?: string;
  agentEmail?: string;
  farmerProfile?: FarmerProfile;
  callDetails?: {
    caller?: { transcript: string; translation: string; detectedLanguage: string };
    agent?: { transcript: string; translation: string; detectedLanguage: string; userid?: string; username?: string; email?: string };
    currentAgent?: { userid?: string; username?: string; email?: string };
    participants?: CallParticipantEntry[];
    timelineEvents?: CallTimelineEvent[];
    wasEscalated?: boolean;
    wasDiverted?: boolean;
    supervisorJoined?: boolean;
    escalationType?: string;
    conversations?: CallTranscriptMessage[];
    recording?: CallRecordingItem;
    recordings?: CallRecordingItem[];
    queries?: CallQuery[];
    QA_pairs?: QAPairs;
    supervisorComments?: CallSupervisorComment[];
  };
}

export interface CallSupervisorComment {
  commentId: string;
  comment: string;
  authorUserId: string;
  authorName: string;
  authorEmail?: string;
  authorRole?: string;
  notifiedUserIds: string[];
  readByUserIds?: string[];
  createdAt: string;
}

export interface SupervisorCommentNotification {
  callUuid: string;
  commentId: string;
  comment: string;
  authorUserId: string;
  authorName: string;
  authorEmail?: string;
  direction?: string;
  from?: string;
  to?: string;
  createdAt: string;
  isRead: boolean;
}


export interface CallHistoryResponse {
  calls: CallHistoryItem[];
  total: number;
}


export interface MakeCallRequest {
  to: string;
}

export interface MakeCallResponse {
  message: string;
  callUuid: string;
}

export interface FarmerProfile {
  farmerName?: string;
  age?: number | null;
  gender?: string;
  villageName?: string;
  blockName?: string;
  district?: string;
  state?: string;
  phoneNo?: string;
  languagePreference?: string;
  yearsOfExperience?: number | null;
  primaryCrop?: string;
  secondaryCrop?: string;
  awarenessOfKCC?: boolean;
  usesAgriApps?: boolean;
  highestEducatedPerson?: string;
  numberOfSmartphones?: number | null;
  location?: {
    latitude: number;
    longitude: number;
  };
}

export interface CallFarmer {
  _id?: string;
  phoneNo: string;
  profile: FarmerProfile;
  createdAt?: string;
  updatedAt?: string;
}

export interface AgentAnalytics {
  totalCalls: number;
  callsToday: number;
  callsThisWeek: number;
  callsThisMonth: number;
  averageDuration: number;
  domains: { domain: string; count: number }[];
  callsByStatus: { status: string; count: number }[];
  dailyCallTrend: { date: string; count: number }[];
}

export interface ACCAnalytics {
  totalCalls: number;
  callsToday: number;
  callsThisWeek: number;
  callsThisMonth: number;
  domains: { domain: string; count: number; today: number; thisWeek: number; thisMonth: number }[];
  monthlyTrend: { month: string; count: number }[];
  dailyTrend: { date: string; count: number }[];
}

export interface LiveFloorAgentItem {
  userId: string;
  name: string;
  email: string;
  role: 'call_agent' | 'supervisor';
  agentSlot: string;
  isOnline: boolean;
  isBusy: boolean;
  status: 'in_call' | 'idle' | 'offline';
  networkQuality: 'healthy' | 'weak';
  networkRtt: number | null;
  currentCallUuid: string | null;
  currentCallPhoneNumber: string | null;
  currentCallStatus: string | null;
  currentCallDirection: string | null;
  currentCallDurationSeconds: number;
  supervisorJoined: boolean;
  wasEscalated: boolean;
  idleSeconds: number;
  awaySeconds: number;
  onlineSecondsToday: number;
  breakSecondsToday: number;
  breakCountToday: number;
  firstOnlineAtToday: string | null;
  callsReceivedToday: number;
  callsAttendedToday: number;
  dailyCallTarget: number;
  targetAttainmentPct: number;
  targetAchieved: boolean;
  escalationsToday: number;
}

export interface LiveFloorActiveCall {
  callUuid: string;
  mpcName: string;
  farmerNumber: string;
  direction: string;
  status: string;
  durationSeconds: number;
  startedAt: string;
  currentOwnerUserId: string | null;
  currentOwnerName: string;
  supervisorJoined: boolean;
  wasEscalated: boolean;
  wasDiverted: boolean;
  participants: CallParticipantEntry[];
}

export interface SupervisorLiveFloorResponse {
  generatedAt: string;
  summary: {
    totalTeam: number;
    onlineCount: number;
    inCallCount: number;
    idleCount: number;
    offlineCount: number;
    escalatedTodayCount: number;
    teamCallsAttendedToday: number;
    teamDailyTargetTotal: number;
    teamTargetPct: number;
  };
  agents: LiveFloorAgentItem[];
  activeCalls: LiveFloorActiveCall[];
}

export interface AgentScorecardItem {
  userId: string;
  name: string;
  email: string;
  role: 'call_agent' | 'supervisor';
  isOnline: boolean;
  isBusy: boolean;
  dailyCallTarget: number;
  callsReceived: number;
  callsAttended: number;
  completedCount: number;
  noAnswerCount: number;
  rejectedCount: number;
  failedCount: number;
  canceledCount: number;
  completionRatePct: number;
  avgDurationSeconds: number;
  onlineSeconds: number;
  breakSeconds: number;
  breakCount: number;
  currentIdleSeconds: number;
  activeDaysCount: number;
  daysTargetMetCount: number;
  periodTargetCalls: number;
  targetAttainmentPct: number;
  escalationsSent: number;
  supervisorJoins: number;
  divertsIn: number;
  divertsOut: number;
  anaraPending: number;
  anaraApproved: number;
}

export interface SupervisorTeamAnalyticsResponse {
  startDate: string;
  endDate: string;
  summary: {
    totalCallsReceived: number;
    totalCallsAttended: number;
    avgDurationSeconds: number;
    completionRatePct: number;
    totalEscalations: number;
    escalationRatePct: number;
    totalDiverts: number;
    targetMetAgentsCount: number;
    totalAgents: number;
  };
  callsByStatus: { status: string; count: number }[];
  hourlyVolume: { hour: number; label: string; count: number }[];
  dailyTrend: { date: string; received: number; attended: number; escalated: number }[];
  agents: AgentScorecardItem[];
}

export interface SupervisorAgentDetailedAnalyticsResponse {
  agent: {
    userId: string;
    name: string;
    email: string;
    role: 'call_agent' | 'supervisor';
    isOnline: boolean;
    isBusy: boolean;
    dailyCallTarget: number;
  };
  summary: {
    callsReceived: number;
    callsAttended: number;
    completionRatePct: number;
    avgDurationSeconds: number;
    dailyCallTarget: number;
    activeDaysCount: number;
    daysTargetMetCount: number;
    periodTargetCalls: number;
    targetAttainmentPct: number;
    onlineSeconds: number;
    breakSeconds: number;
    breakCount: number;
    escalationsCount: number;
    supervisorJoins?: number;
    divertsIn: number;
    divertsOut: number;
  };
  dailyBreakdown: Array<{
    dateKey: string;
    received: number;
    attended: number;
    target: number;
    metTarget: boolean;
    onlineSeconds: number;
    breakSeconds: number;
    breakCount: number;
    escalatedCount: number;
  }>;
  activityTimeline: Array<{
    dateKey: string;
    event: string;
    timestamp: string;
    reason?: string;
    durationUntilNextSeconds?: number;
  }>;
  callsByStatus: { status: string; count: number }[];
  domains: { domain: string; count: number }[];
  recentCalls: Array<{
    callUuid: string;
    from: string;
    to: string;
    direction: string;
    status: string;
    duration: number;
    createdAt: string;
    wasEscalated: boolean;
    wasDiverted: boolean;
    supervisorJoined: boolean;
    timelineEvents: CallTimelineEvent[];
  }>;
}

export interface PlivoAgentCredential {
  _id?: string;
  agentNumber: string;
  username: string;
  sipUri?: string;
  password: string;
  createdAt?: string;
  updatedAt?: string;
}

export const mergeAndCleanCallHistory = (rawCalls: CallHistoryItem[]): CallHistoryItem[] => {
  if (!Array.isArray(rawCalls)) return [];

  const isSipBridgeLeg = (call: CallHistoryItem) => {
    const to = String(call.to || '').toLowerCase();
    const direction = String(call.direction || '').toLowerCase();
    const isExplicitSip =
      direction === 'outbound' &&
      (to.startsWith('sip:') || to.includes('phone.plivo.com') || to.includes('endpoint'));
    const isConnectedZeroDuration =
      (call.status?.toLowerCase() === 'connected' || call.status?.toLowerCase() === 'in-progress') &&
      (!call.duration || call.duration === 0);
    return isExplicitSip || isConnectedZeroDuration;
  };

  const mainCalls: CallHistoryItem[] = [];
  const sipLegs: CallHistoryItem[] = [];

  for (const call of rawCalls) {
    if (isSipBridgeLeg(call)) {
      sipLegs.push(call);
    } else {
      mainCalls.push({
        ...call,
        callDetails: call.callDetails ? { ...call.callDetails } : undefined,
      });
    }
  }

  // Correlate each SIP leg with its parent call based on caller phone and initiation timestamp
  for (const sipCall of sipLegs) {
    const sipTime = sipCall.startTime ? new Date(sipCall.startTime).getTime() : 0;
    const sipPhone = (sipCall.direction === 'outbound' ? sipCall.to : sipCall.from) || '';
    const cleanSipPhone = sipPhone.replace(/[^\d]/g, '').slice(-10);

    let bestMatch: CallHistoryItem | null = null;
    let minDiff = Infinity;

    for (const mainCall of mainCalls) {
      const mainTime = mainCall.startTime ? new Date(mainCall.startTime).getTime() : 0;
      const mainPhone = (mainCall.direction === 'outbound' ? mainCall.to : mainCall.from) || '';
      const cleanMainPhone = mainPhone.replace(/[^\d]/g, '').slice(-10);

      const phoneMatches =
        cleanSipPhone && cleanMainPhone && (cleanSipPhone === cleanMainPhone || cleanMainPhone.includes(cleanSipPhone) || cleanSipPhone.includes(cleanMainPhone));
      const diff = Math.abs(mainTime - sipTime);

      // Match within 300 seconds if phone matches, or within 120 seconds if phone is unknown
      const timeThreshold = phoneMatches ? 300000 : (!cleanSipPhone || cleanSipPhone === 'unknown') ? 120000 : 0;
      if (diff <= timeThreshold && diff < minDiff) {
        minDiff = diff;
        bestMatch = mainCall;
      }
    }

    if (bestMatch) {
      const sipDetails = sipCall.callDetails;
      if (sipDetails) {
        if (!bestMatch.callDetails) {
          bestMatch.callDetails = { ...sipDetails };
        } else {
          // Merge QA_pairs
          if (!bestMatch.callDetails.QA_pairs && sipDetails.QA_pairs) {
            bestMatch.callDetails.QA_pairs = sipDetails.QA_pairs;
          } else if (bestMatch.callDetails.QA_pairs && sipDetails.QA_pairs) {
            if (
              (!bestMatch.callDetails.QA_pairs.QnA || bestMatch.callDetails.QA_pairs.QnA.length === 0) &&
              sipDetails.QA_pairs.QnA?.length > 0
            ) {
              bestMatch.callDetails.QA_pairs.QnA = sipDetails.QA_pairs.QnA;
            }
            if (sipDetails.QA_pairs.metadata) {
              bestMatch.callDetails.QA_pairs.metadata = {
                ...(bestMatch.callDetails.QA_pairs.metadata || {}),
                ...sipDetails.QA_pairs.metadata,
              };
            }
          }

          // Merge queries
          if (sipDetails.queries && Array.isArray(sipDetails.queries) && sipDetails.queries.length > 0) {
            if (!bestMatch.callDetails.queries || bestMatch.callDetails.queries.length === 0) {
              bestMatch.callDetails.queries = [...sipDetails.queries];
            } else {
              const existingSet = new Set(
                bestMatch.callDetails.queries.map((q: any) => String(q._id || q.question || ''))
              );
              for (const q of sipDetails.queries) {
                const key = String(q._id || q.question || '');
                if (!existingSet.has(key)) {
                  bestMatch.callDetails.queries.push(q);
                  existingSet.add(key);
                }
              }
            }
          }

          // Merge transcripts
          if (!bestMatch.callDetails.caller?.transcript && sipDetails.caller?.transcript) {
            bestMatch.callDetails.caller = sipDetails.caller;
          }
          if (!bestMatch.callDetails.agent?.transcript && sipDetails.agent?.transcript) {
            bestMatch.callDetails.agent = sipDetails.agent;
          }

          // Merge recordings
          if (!bestMatch.callDetails.recording && sipDetails.recording) {
            bestMatch.callDetails.recording = sipDetails.recording;
          }
          if (sipDetails.recordings && Array.isArray(sipDetails.recordings)) {
            bestMatch.callDetails.recordings = [
              ...(bestMatch.callDetails.recordings || []),
              ...sipDetails.recordings,
            ];
          }

          // Merge farmerProfile
          if (!bestMatch.farmerProfile && sipCall.farmerProfile) {
            bestMatch.farmerProfile = sipCall.farmerProfile;
          }
        }
      }

      // Merge agent details
      if (!bestMatch.agentUsername && sipCall.agentUsername) {
        bestMatch.agentUsername = sipCall.agentUsername;
      }
      if (!bestMatch.agentUserId && sipCall.agentUserId) {
        bestMatch.agentUserId = sipCall.agentUserId;
      }
      if (!bestMatch.agentEmail && sipCall.agentEmail) {
        bestMatch.agentEmail = sipCall.agentEmail;
      }
    }
  }

  return mainCalls;
};

export class PlivoService {
  private _baseUrl = `${API_BASE_URL}/plivo`;
  private _farmerBaseUrl = `${API_BASE_URL}/farmer`;

  async getCallHistory(params: {
    limit?: number;
    offset?: number;
    startDate?: string;
    endDate?: string;
    status?: string;
    direction?: string;
    agentId?: string;
    callUuid?: string;
    escalatedOnly?: boolean;
    divertedOnly?: boolean;
  }): Promise<CallHistoryItem[]> {
    const queryParams = new URLSearchParams();

    if (params.limit !== undefined && params.limit !== null) queryParams.append('limit', params.limit.toString());
    if (params.offset !== undefined && params.offset !== null) queryParams.append('offset', params.offset.toString());
    if (params.startDate) queryParams.append('startDate', params.startDate);
    if (params.endDate) queryParams.append('endDate', params.endDate);
    if (params.status) queryParams.append('status', params.status);
    if (params.direction) queryParams.append('direction', params.direction);
    if (params.agentId) queryParams.append('agentId', params.agentId);
    if (params.callUuid) queryParams.append('callUuid', params.callUuid);
    if (params.escalatedOnly) queryParams.append('escalatedOnly', 'true');
    if (params.divertedOnly) queryParams.append('divertedOnly', 'true');

    const url = `${this._baseUrl}/history${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
    const response = await apiFetch<CallHistoryItem[]>(url);

    if (!response) {
      throw new Error('Failed to fetch call history: No response received');
    }

    return Array.isArray(response) ? response : [];
  }

  async getFarmerByPhoneNo(phoneNo: string): Promise<CallFarmer | null> {
    const url = `${this._farmerBaseUrl}/${encodeURIComponent(phoneNo)}`;
    try {
      const response = await apiFetch<CallFarmer>(url);
      return response;
    } catch (error) {
      return null;
    }
  }

  async createFarmer(phoneNo: string, profile: FarmerProfile): Promise<string> {
    const url = `${this._farmerBaseUrl}`;
    try {
      const response = await apiFetch<{ id: string }>(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ phoneNo, profile }),
      });
      return response?.id || '';
    } catch (error) {
      console.error(`POST /api/farmer error:`, error);
      throw error;
    }
  }

  async updateFarmer(phoneNo: string, profile: FarmerProfile): Promise<boolean> {
    const url = `${this._farmerBaseUrl}/${encodeURIComponent(phoneNo)}`;
    try {
      const response = await apiFetch<{ success: boolean }>(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ profile }),
      });
      return response?.success || false;
    } catch (error) {
      console.error(`PUT /api/farmer/${phoneNo} error:`, error);
      throw error;
    }
  }

  async deleteFarmer(phoneNo: string): Promise<boolean> {
    const url = `${this._farmerBaseUrl}/${encodeURIComponent(phoneNo)}`;
    try {
      const response = await apiFetch<{ success: boolean }>(url, {
        method: 'DELETE',
      });
      return response?.success || false;
    } catch (error) {
      console.error(`[FARMER_FLOW] PlivoService.deleteFarmer: Error for phoneNo ${phoneNo}:`, error);
      throw error;
    }
  }

  async getAllFarmers(): Promise<CallFarmer[]> {
    const url = `${this._farmerBaseUrl}`;
    try {
      const response = await apiFetch<CallFarmer[]>(url);
      return response || [];
    } catch (error) {
      console.error(`[FARMER_FLOW] PlivoService.getAllFarmers: Error:`, error);
      throw error;
    }
  }

  async sendMessage(destination: string, text: string): Promise<{ success: boolean; messageUuid?: string }> {
    const url = `${this._baseUrl}/send-message`;
    try {
      const response = await apiFetch<{ success: boolean; messageUuid?: string }>(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ destination, text }),
      });
      return response || { success: false };
    } catch (error) {
      console.error(`PlivoService.sendMessage: Error sending message to ${destination}:`, error);
      throw error;
    }
  }

  async getCallRecordingUrl(callUuid: string, download: boolean = false): Promise<{
    callUuid: string;
    hasRecording: boolean;
    url?: string;
    recordingId?: string;
    duration?: number;
    format?: string;
    status?: string;
    message?: string;
    recording?: CallRecordingItem;
  }> {
    const url = `${this._baseUrl}/recordings/${encodeURIComponent(callUuid)}/url${download ? '?download=true' : ''}`;
    try {
      const response = await apiFetch<any>(url);
      return response || { callUuid, hasRecording: false };
    } catch (error) {
      console.error(`PlivoService.getCallRecordingUrl: Error fetching recording URL for ${callUuid}:`, error);
      throw error;
    }
  }


  async getAgentAnalytics(params?: {
    startDate?: string;
    endDate?: string;
  }): Promise<AgentAnalytics> {
    const queryParams = new URLSearchParams();

    if (params?.startDate) queryParams.append('startDate', params.startDate);
    if (params?.endDate) queryParams.append('endDate', params.endDate);

    const url = `${this._baseUrl}/analytics${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
    try {
      const response = await apiFetch<AgentAnalytics>(url);

      if (!response) {
        throw new Error('Failed to fetch agent analytics: No response received');
      }

      return response;
    } catch (error) {
      console.error(`PlivoService.getAgentAnalytics: Error fetching analytics:`, error);
      throw error;
    }
  }

  async getACCAnalytics(params?: {
    startDate?: string;
    endDate?: string;
  }): Promise<ACCAnalytics> {
    const queryParams = new URLSearchParams();

    if (params?.startDate) queryParams.append('startDate', params.startDate);
    if (params?.endDate) queryParams.append('endDate', params.endDate);

    const rawUrl = `${this._baseUrl}/acc-analytics${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
    const url = rawUrl.includes('localhost:4000') ? rawUrl.replace('localhost:4000', 'localhost:4001') : rawUrl;
    try {
      const response = await apiFetch<ACCAnalytics>(url);

      if (!response) {
        throw new Error('Failed to fetch ACC analytics: No response received');
      }

      return response;
    } catch (error) {
      console.error(`PlivoService.getACCAnalytics: Error fetching analytics:`, error);
      throw error;
    }
  }

  async getQueries(params?: {
    startDate?: string;
    endDate?: string;
    search?: string;
    domain?: string;
    state?: string;
    district?: string;
    block?: string;
    crop?: string;
    season?: string;
    limit?: number;
    page?: number;
  }): Promise<{ queries: any[]; total: number }> {
    const queryParams = new URLSearchParams();

    if (params?.startDate) queryParams.append('startDate', params.startDate);
    if (params?.endDate) queryParams.append('endDate', params.endDate);
    if (params?.search) queryParams.append('search', params.search);
    if (params?.domain) queryParams.append('domain', params.domain);
    if (params?.state) queryParams.append('state', params.state);
    if (params?.district) queryParams.append('district', params.district);
    if (params?.block) queryParams.append('block', params.block);
    if (params?.crop) queryParams.append('crop', params.crop);
    if (params?.season) queryParams.append('season', params.season);
    if (params?.limit) queryParams.append('limit', params.limit.toString());
    if (params?.page) queryParams.append('page', params.page.toString());

    const rawUrl = `${this._baseUrl}/acc-queries${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
    const url = rawUrl.includes('localhost:4000') ? rawUrl.replace('localhost:4000', 'localhost:4001') : rawUrl;
    try {
      const response = await apiFetch<{ queries: any[]; total: number }>(url);
      return response || { queries: [], total: 0 };
    } catch (error) {
      console.error(`PlivoService.getQueries: Error fetching queries:`, error);
      throw error;
    }
  }

  async downloadQueries(params?: {
    startDate?: string;
    endDate?: string;
    search?: string;
    domain?: string;
    state?: string;
    district?: string;
    block?: string;
    crop?: string;
    season?: string;
  }): Promise<void> {
    const queryParams = new URLSearchParams();

    if (params?.startDate) queryParams.append('startDate', params.startDate);
    if (params?.endDate) queryParams.append('endDate', params.endDate);
    if (params?.search) queryParams.append('search', params.search);
    if (params?.domain) queryParams.append('domain', params.domain);
    if (params?.state) queryParams.append('state', params.state);
    if (params?.district) queryParams.append('district', params.district);
    if (params?.block) queryParams.append('block', params.block);
    if (params?.crop) queryParams.append('crop', params.crop);
    if (params?.season) queryParams.append('season', params.season);

    const rawUrl = `${this._baseUrl}/download-acc-queries${queryParams.toString() ? `?${queryParams.toString()}` : ''}`;
    const url = rawUrl.includes('localhost:4000') ? rawUrl.replace('localhost:4000', 'localhost:4001') : rawUrl;

    const firebaseUser = await getCurrentUser();
    let token: string | null = null;
    if (firebaseUser) {
      try {
        token = await getIdToken(firebaseUser);
      } catch (err) {
        console.error("Failed to get Firebase token for CSV download:", err);
      }
    }

    const response = await fetch(url, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    });

    if (!response.ok) {
      throw new Error(`Failed to download queries CSV: ${response.statusText}`);
    }

    const blob = await response.blob();
    const blobUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = `acc_queries_${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(blobUrl);
  }

  async saveCallAnswered(payload: {
    callUuid: string;
    phoneNumber?: string;
    direction?: string;
    agentUserId?: string;
  }): Promise<{ success: boolean; callUuid?: string; farmerProfile?: any }> {
    try {
      const url = `${this._baseUrl}/call-answered`;
      const response = await apiFetch<{ success: boolean; callUuid?: string; farmerProfile?: any }>(url, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return response || { success: false };
    } catch (err) {
      console.warn("⚠️ [PlivoApi] Failed to save call answered state:", err);
      return { success: false };
    }
  }

  async saveCallRejected(payload: {
    callUuid: string;
    bLegUuid?: string;
    agentUserId?: string;
  }): Promise<{ success: boolean }> {
    try {
      const url = `${this._baseUrl}/call-rejected`;
      const response = await apiFetch<{ success: boolean }>(url, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return response || { success: false };
    } catch (err) {
      console.warn("⚠️ [PlivoApi] Failed to save call rejected state:", err);
      return { success: false };
    }
  }

  async getAllCredentials(): Promise<PlivoAgentCredential[]> {
    const url = `${this._baseUrl}/credentials/all`;
    const response = await apiFetch<PlivoAgentCredential[]>(url);
    return response || [];
  }

  async getNextAgentNumber(): Promise<string> {
    const url = `${this._baseUrl}/credentials/next-agent-number`;
    const response = await apiFetch<{ nextAgentNumber: string }>(url);
    return response?.nextAgentNumber || 'agent_1';
  }

  async upsertCredential(agentNumber: string | undefined, username: string, password: string): Promise<PlivoAgentCredential> {
    const url = `${this._baseUrl}/credentials`;
    const response = await apiFetch<{ success: boolean; credential: PlivoAgentCredential }>(url, {
      method: 'POST',
      body: JSON.stringify({ agentNumber, username, password }),
    });
    if (!response?.credential) {
      throw new Error('Failed to upsert credential: No response received');
    }
    return response.credential;
  }

  async updateCredential(agentNumber: string, username: string, password: string): Promise<PlivoAgentCredential> {
    const url = `${this._baseUrl}/credentials/${encodeURIComponent(agentNumber)}`;
    const response = await apiFetch<{ success: boolean; credential: PlivoAgentCredential }>(url, {
      method: 'PUT',
      body: JSON.stringify({ username, password }),
    });
    if (!response?.credential) {
      throw new Error('Failed to update credential: No response received');
    }
    return response.credential;
  }

  async deleteCredential(agentNumber: string): Promise<boolean> {
    const url = `${this._baseUrl}/credentials/${encodeURIComponent(agentNumber)}`;
    const response = await apiFetch<{ success: boolean }>(url, {
      method: 'DELETE',
    });
    return response?.success || false;
  }

  async getAgentCredentials(): Promise<{ username: string; password: string; streamUrl: string } | null> {
    return apiFetch<{ username: string; password: string; streamUrl: string }>(`${this._baseUrl}/agent-credentials`);
  }

  async addSupervisorToCall(
    callUuid: string,
    payload: { supervisorUserId?: string; mode?: 'three_way' | 'forward' }
  ): Promise<{ success: boolean; callUuid: string; supervisorName: string; mode: string }> {
    const res = await apiFetch<{ success: boolean; callUuid: string; supervisorName: string; mode: string }>(
      `${this._baseUrl}/calls/${encodeURIComponent(callUuid)}/add-supervisor`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    if (!res) throw new Error('Failed to add supervisor');
    return res;
  }

  async leaveCallHandover(callUuid: string): Promise<{ success: boolean }> {
    const res = await apiFetch<{ success: boolean }>(
      `${this._baseUrl}/calls/${encodeURIComponent(callUuid)}/leave-call`,
      { method: 'POST' }
    );
    if (!res) throw new Error('Failed to leave call');
    return res;
  }

  async prepareSupervisorJoin(callUuid: string): Promise<{ success: boolean; callUuid: string; mpcName: string }> {
    const res = await apiFetch<{ success: boolean; callUuid: string; mpcName: string }>(
      `${this._baseUrl}/supervisor/join-call`,
      {
        method: 'POST',
        body: JSON.stringify({ callUuid }),
      }
    );
    if (!res) throw new Error('Failed to prepare supervisor join');
    return res;
  }

  async divertCall(callUuid: string, targetUserId: string): Promise<{ success: boolean; callUuid: string; targetName: string }> {
    const res = await apiFetch<{ success: boolean; callUuid: string; targetName: string }>(
      `${this._baseUrl}/supervisor/divert-call`,
      {
        method: 'POST',
        body: JSON.stringify({ callUuid, targetUserId }),
      }
    );
    if (!res) throw new Error('Failed to divert call');
    return res;
  }

  async hangupCallServer(callUuid: string): Promise<{ success: boolean; terminatedAll: boolean; alreadyEnded?: boolean }> {
    const res = await apiFetch<{ success: boolean; terminatedAll: boolean; alreadyEnded?: boolean }>(
      `${this._baseUrl}/calls/${encodeURIComponent(callUuid)}/hangup`,
      { method: 'POST' }
    );
    if (!res) throw new Error('Failed to hang up call on server');
    return res;
  }

  async getCallLiveStatus(callUuid: string): Promise<{
    callUuid: string;
    status: string;
    participants: Array<{
      userId: string;
      name?: string;
      email?: string;
      role: 'call_agent' | 'supervisor';
      joinType: string;
      legCallUuid?: string;
      participantUuid?: string;
      joinedAt?: string;
      leftAt?: string;
      status: 'ringing' | 'joined' | 'left' | 'failed';
      failureReason?: string;
    }>;
    pendingAction?: {
      type: 'forward' | 'divert' | 'add_supervisor' | 'barge_in' | 'add_agent';
      targetUserId: string;
      targetName?: string;
      targetRole: 'call_agent' | 'supervisor';
      fromUserId?: string;
      fromName?: string;
      initiatedByUserId?: string;
      initiatedByName?: string;
    } | null;
    currentAgent?: any;
  } | null> {
    return apiFetch(`${this._baseUrl}/calls/${encodeURIComponent(callUuid)}/live-status`);
  }

  async routeCallToAgent(
    callUuid: string,
    payload: { agentUserId?: string; mode?: 'three_way' | 'forward' }
  ): Promise<{ success: boolean; callUuid: string; targetName: string; mode: 'three_way' | 'forward' }> {
    const res = await apiFetch<{ success: boolean; callUuid: string; targetName: string; mode: 'three_way' | 'forward' }>(
      `${this._baseUrl}/calls/${encodeURIComponent(callUuid)}/route-agent`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    if (!res) throw new Error('Failed to route call to agent');
    return res;
  }

  async getSupervisorLiveFloor(): Promise<SupervisorLiveFloorResponse> {
    const res = await apiFetch<SupervisorLiveFloorResponse>(`${this._baseUrl}/supervisor/live-floor`);
    if (!res) throw new Error('Failed to load live floor');
    return res;
  }

  async getSupervisorTeamAnalytics(params?: { startDate?: string; endDate?: string }): Promise<SupervisorTeamAnalyticsResponse> {
    const query = new URLSearchParams();
    if (params?.startDate) query.append('startDate', params.startDate);
    if (params?.endDate) query.append('endDate', params.endDate);
    const qs = query.toString();
    const res = await apiFetch<SupervisorTeamAnalyticsResponse>(`${this._baseUrl}/supervisor/team-analytics${qs ? `?${qs}` : ''}`);
    if (!res) throw new Error('Failed to load team analytics');
    return res;
  }

  async getSupervisorAgentAnalytics(
    agentId: string,
    params?: { startDate?: string; endDate?: string }
  ): Promise<SupervisorAgentDetailedAnalyticsResponse> {
    const query = new URLSearchParams();
    if (params?.startDate) query.append('startDate', params.startDate);
    if (params?.endDate) query.append('endDate', params.endDate);
    const qs = query.toString();
    const res = await apiFetch<SupervisorAgentDetailedAnalyticsResponse>(
      `${this._baseUrl}/supervisor/agent-analytics/${encodeURIComponent(agentId)}${qs ? `?${qs}` : ''}`
    );
    if (!res) throw new Error('Failed to load agent analytics');
    return res;
  }

  async addSupervisorComment(
    callUuid: string,
    comment: string
  ): Promise<{
    success: boolean;
    callUuid: string;
    comment: CallSupervisorComment;
    supervisorComments: CallSupervisorComment[];
  }> {
    const res = await apiFetch<{
      success: boolean;
      callUuid: string;
      comment: CallSupervisorComment;
      supervisorComments: CallSupervisorComment[];
    }>(`${this._baseUrl}/calls/${encodeURIComponent(callUuid)}/comments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ comment }),
    });
    if (!res) throw new Error('Failed to save supervisor comment');
    return res;
  }

  async getSupervisorCommentNotifications(
    limit: number = 50
  ): Promise<{ notifications: SupervisorCommentNotification[]; unreadCount: number }> {
    const res = await apiFetch<{
      notifications: SupervisorCommentNotification[];
      unreadCount: number;
    }>(`${this._baseUrl}/comments/notifications?limit=${encodeURIComponent(String(limit))}`);
    return res || { notifications: [], unreadCount: 0 };
  }

  async markSupervisorCommentNotificationsRead(payload: {
    callUuid?: string;
    commentId?: string;
    markAll?: boolean;
  }): Promise<{ success: boolean }> {
    const res = await apiFetch<{ success: boolean }>(
      `${this._baseUrl}/comments/notifications/read`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      }
    );
    return res || { success: true };
  }
}

export const plivoService = new PlivoService();
export const plivoApi = plivoService;
