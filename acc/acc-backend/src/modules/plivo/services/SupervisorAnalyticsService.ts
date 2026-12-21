import { inject, injectable } from 'inversify';
import { BadRequestError, NotFoundError } from 'routing-controllers';
import { GLOBAL_TYPES } from '#root/types.js';
import { PLIVO_TYPES } from '../types.js';
import type { IUserRepository } from '#shared/database/interfaces/IUserRepository.js';
import type {
  CallDetails,
  CallQuery,
  ICallDetailsRepository,
} from '#shared/database/interfaces/ICallDetailsRepository.js';
import type { IAgentActivityLog, IUser } from '#shared/interfaces/models.js';
import { getDefaultDailyTarget } from '#shared/interfaces/models.js';
import { getDateKeyIST, getStartOfDayIST } from '#root/utils/supervisorEvents.js';

interface ComputedDayActivity {
  dateKey: string;
  onlineSeconds: number;
  breakSeconds: number;
  breakCount: number;
  firstOnlineAt: Date | null;
  currentAwaySeconds: number;
  sessions: Array<{
    event: string;
    timestamp: string;
    reason?: string;
    durationUntilNextSeconds?: number;
  }>;
}

function getEffectiveCallUserIds(call: CallDetails): Set<string> {
  const ids = new Set<string>();
  if (call.agent?.userid) ids.add(call.agent.userid.toString());
  if (call.currentAgent?.userid) ids.add(call.currentAgent.userid.toString());
  if (Array.isArray(call.participants)) {
    for (const p of call.participants) {
      if (p.userId) ids.add(String(p.userId));
    }
  }
  return ids;
}

type CallOutcomeKey = 'completed' | 'rejected' | 'failed' | 'no-answer';
const CALL_OUTCOME_ORDER: CallOutcomeKey[] = ['completed', 'rejected', 'failed', 'no-answer'];

function isCallAttendedStatus(status?: string): boolean {
  const s = String(status || '').trim().toLowerCase();
  return s === 'completed' || s === 'answered' || s === 'answer' || s === 'connected' || s === 'in-progress' || s === 'held';
}

function normalizeOutcomeStatus(rawStatus?: string): CallOutcomeKey | null {
  const st = String(rawStatus || '').trim().toLowerCase();
  if (st === 'completed' || st === 'answered' || st === 'answer') return 'completed';
  if (st === 'rejected') return 'rejected';
  if (st === 'failed') return 'failed';
  if (
    st === 'no-answer' ||
    st === 'no answer' ||
    st === 'canceled' ||
    st === 'cancelled' ||
    st === 'busy' ||
    st === 'timeout'
  ) {
    return 'no-answer';
  }
  return null;
}

function accumulateCallTransferStats(
  call: CallDetails,
  uid: string,
  role?: string
): {
  escalationSent: boolean;
  supervisorJoin: boolean;
  divertsIn: number;
  divertsOut: number;
} {
  const escalatedByUid = call.escalatedBy ? String(call.escalatedBy) : undefined;
  const primaryAgentUid = call.agent?.userid ? call.agent.userid.toString() : undefined;
  const escalationSent = Boolean(
    call.wasEscalated &&
    (escalatedByUid === uid || (!escalatedByUid && primaryAgentUid === uid && call.escalationType !== 'supervisor_barge_in'))
  );
  const supervisorJoin = Boolean(
    call.supervisorJoined &&
    role === 'supervisor' &&
    call.participants?.some((p) => p.userId === uid && p.joinType !== 'initial')
  );

  let divertsIn = 0;
  let divertsOut = 0;
  if (Array.isArray(call.timelineEvents)) {
    for (const ev of call.timelineEvents) {
      if (ev.type === 'call_diverted') {
        if (ev.targetUserId === uid) divertsIn++;
        // Attribute "away / out" strictly to the source agent (`fromUserId`), falling back to actor only on legacy records
        const divertedFromUid = ev.metadata?.fromUserId ? String(ev.metadata.fromUserId) : undefined;
        if (divertedFromUid ? divertedFromUid === uid : ev.actorUserId === uid) {
          divertsOut++;
        }
      }
    }
  }

  return { escalationSent, supervisorJoin, divertsIn, divertsOut };
}

function listDateKeysBetweenIST(startDate: Date, endDate: Date): string[] {
  const keys: string[] = [];
  if (endDate.getTime() < startDate.getTime()) return keys;
  let cursor = getStartOfDayIST(startDate);
  const endLimit = getStartOfDayIST(endDate).getTime();
  // Guard max 366 iterations against malformed huge date spans
  for (let i = 0; i < 366 && cursor.getTime() <= endLimit; i++) {
    keys.push(getDateKeyIST(cursor));
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
  }
  return keys;
}

function computeActivityByDay(
  logs: IAgentActivityLog[],
  isCurrentlyOnline: boolean,
  now: Date,
  options?: {
    startDate?: Date;
    endDate?: Date;
    priorLog?: IAgentActivityLog;
    lastAgentActiveAt?: Date | string | null;
  }
): Map<string, ComputedDayActivity> {
  const todayKey = getDateKeyIST(now);
  const startDate = options?.startDate || getStartOfDayIST(now);
  const endDate = options?.endDate || now;
  const lastActiveMs = options?.lastAgentActiveAt ? new Date(options.lastAgentActiveAt).getTime() : 0;

  const byDay = new Map<string, IAgentActivityLog[]>();
  for (const log of logs) {
    const dk = log.dateKey || getDateKeyIST(new Date(log.timestamp));
    if (!byDay.has(dk)) byDay.set(dk, []);
    byDay.get(dk)!.push(log);
  }

  // Include intermediate days ONLY when an open online session genuinely spans across them
  const priorIsOnline = options?.priorLog?.event === 'online';
  const hasLogsAfterStart = logs.length > 0;
  const carryAliveIntoRange =
    priorIsOnline &&
    (isCurrentlyOnline || hasLogsAfterStart || lastActiveMs >= startDate.getTime());

  const candidateKeys = new Set<string>(byDay.keys());
  if (carryAliveIntoRange || (isCurrentlyOnline && !hasLogsAfterStart)) {
    const rangeEnd = endDate.getTime() < now.getTime() ? endDate : now;
    // Clamp carried-day backfill to at most the trailing 365 days so long "All Time" ranges still include today
    const minCarryStart = new Date(rangeEnd.getTime() - 365 * 24 * 60 * 60 * 1000);
    const effectiveRangeStart = startDate.getTime() < minCarryStart.getTime() ? minCarryStart : startDate;
    for (const dk of listDateKeysBetweenIST(effectiveRangeStart, rangeEnd)) {
      candidateKeys.add(dk);
    }
  }
  const sortedDayKeys = Array.from(candidateKeys).sort();

  const result = new Map<string, ComputedDayActivity>();
  let carryInSessionMs: number | null = carryAliveIntoRange
    ? Math.max(getStartOfDayIST(startDate).getTime(), startDate.getTime())
    : null;

  for (let dayIdx = 0; dayIdx < sortedDayKeys.length; dayIdx++) {
    const dateKey = sortedDayKeys[dayIdx];
    const dayLogs = byDay.get(dateKey) || [];
    const sorted = [...dayLogs].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );

    const rawDayStartMs = new Date(`${dateKey}T00:00:00.000+05:30`).getTime();
    const rawDayEndMs =
      dateKey === todayKey
        ? now.getTime()
        : new Date(`${dateKey}T23:59:59.999+05:30`).getTime();
    const windowStartMs = Math.max(rawDayStartMs, startDate.getTime());
    const windowEndMs = Math.min(rawDayEndMs, endDate.getTime());
    if (windowEndMs < windowStartMs) {
      continue;
    }

    let sessionStartMs: number | null =
      carryInSessionMs !== null
        ? Math.max(windowStartMs, carryInSessionMs)
        : isCurrentlyOnline && dateKey === todayKey && sorted.length === 0
          ? windowStartMs
          : null;
    let lastOfflineMs: number | null = null;
    let firstOnlineAt: Date | null = sessionStartMs !== null ? new Date(sessionStartMs) : null;
    let onlineMs = 0;
    let breakMs = 0;
    let breakCount = 0;
    carryInSessionMs = null;

    const sessions: ComputedDayActivity['sessions'] = [];

    for (let i = 0; i < sorted.length; i++) {
      const log = sorted[i];
      const ts = new Date(log.timestamp).getTime();
      const nextTs = i + 1 < sorted.length ? new Date(sorted[i + 1].timestamp).getTime() : windowEndMs;
      const durationUntilNextSeconds = Math.max(0, Math.round((nextTs - ts) / 1000));

      sessions.push({
        event: log.event,
        timestamp: new Date(log.timestamp).toISOString(),
        reason: log.reason,
        durationUntilNextSeconds,
      });

      if (log.event === 'online') {
        if (!firstOnlineAt) firstOnlineAt = new Date(ts);
        if (lastOfflineMs !== null) {
          breakMs += Math.max(0, ts - lastOfflineMs);
          breakCount += 1;
          lastOfflineMs = null;
        }
        if (sessionStartMs === null) {
          sessionStartMs = ts;
        }
      } else if (log.event === 'offline' || log.event === 'auto_offline') {
        if (sessionStartMs !== null) {
          onlineMs += Math.max(0, ts - sessionStartMs);
          sessionStartMs = null;
        }
        if (firstOnlineAt) {
          lastOfflineMs = ts;
        }
      }
    }

    if (sessionStartMs !== null) {
      const hasFutureLogs = dayIdx + 1 < sortedDayKeys.length && (byDay.get(sortedDayKeys[dayIdx + 1])?.length || 0) > 0;
      if (dateKey === todayKey && !isCurrentlyOnline) {
        // Bound an unclosed session if user is currently offline (prevents phantom hours after server crash)
        const cappedEndMs =
          lastActiveMs >= sessionStartMs
            ? Math.min(windowEndMs, lastActiveMs + 75 * 1000)
            : sessionStartMs;
        onlineMs += Math.max(0, cappedEndMs - sessionStartMs);
      } else if (dateKey < todayKey) {
        const nextDayStartMs = rawDayStartMs + 24 * 60 * 60 * 1000;
        const shouldCarryNextDay =
          isCurrentlyOnline || hasFutureLogs || lastActiveMs >= nextDayStartMs;
        const effectiveEndMs = shouldCarryNextDay
          ? windowEndMs
          : lastActiveMs >= sessionStartMs
            ? Math.min(windowEndMs, lastActiveMs + 75 * 1000)
            : sessionStartMs;
        onlineMs += Math.max(0, effectiveEndMs - sessionStartMs);
        if (shouldCarryNextDay) {
          carryInSessionMs = nextDayStartMs;
        }
      } else {
        onlineMs += Math.max(0, windowEndMs - sessionStartMs);
      }
    }

    if (sorted.length === 0 && onlineMs > 0 && firstOnlineAt) {
      sessions.push({
        event: 'online',
        timestamp: firstOnlineAt.toISOString(),
        reason: 'carried_session',
        durationUntilNextSeconds: Math.round(onlineMs / 1000),
      });
    }

    let currentAwaySeconds = 0;
    if (dateKey === todayKey && !isCurrentlyOnline && lastOfflineMs !== null) {
      currentAwaySeconds = Math.max(0, Math.round((now.getTime() - lastOfflineMs) / 1000));
    }

    result.set(dateKey, {
      dateKey,
      onlineSeconds: Math.round(onlineMs / 1000),
      breakSeconds: Math.round(breakMs / 1000),
      breakCount,
      firstOnlineAt,
      currentAwaySeconds,
      sessions,
    });
  }

  return result;
}

@injectable()
export class SupervisorAnalyticsService {
  constructor(
    @inject(GLOBAL_TYPES.UserRepository)
    private readonly userRepository: IUserRepository,
    @inject(PLIVO_TYPES.CallDetailsRepository)
    private readonly callDetailsRepository: ICallDetailsRepository
  ) {}

  async getLiveFloor() {
    const now = new Date();
    const todayStart = getStartOfDayIST(now);
    const todayKey = getDateKeyIST(now);

    const teamUsers = await this.userRepository.findCallAgentsAndSupervisors();
    const userIds = teamUsers.map((u) => String(u._id));

    const [todayLogs, priorActivityMap, todayData, activeCalls] = await Promise.all([
      this.userRepository.getAgentActivityLogs({ userIds, startDate: todayStart, endDate: now }),
      this.userRepository.getLatestAgentActivityBefore(userIds, todayStart),
      this.callDetailsRepository.getTeamAnalyticsData({ startDate: todayStart, endDate: now }),
      this.callDetailsRepository.getActiveCalls(),
    ]);

    const logsByUser = new Map<string, IAgentActivityLog[]>();
    for (const log of todayLogs) {
      const uid = String(log.userId);
      if (!logsByUser.has(uid)) logsByUser.set(uid, []);
      logsByUser.get(uid)!.push(log);
    }

    const activeCallByUuid = new Map<string, CallDetails>();
    for (const call of activeCalls) {
      activeCallByUuid.set(call.callUuid, call);
    }

    const userLookup = new Map<string, IUser>();
    for (const u of teamUsers) {
      userLookup.set(String(u._id), u);
    }

    const receivedMap = new Map<string, number>();
    const attendedMap = new Map<string, number>();
    const escalatedMap = new Map<string, number>();
    let totalEscalatedToday = 0;

    for (const call of todayData.calls) {
      if (call.wasEscalated) totalEscalatedToday++;
      const uids = getEffectiveCallUserIds(call);
      for (const uid of uids) {
        receivedMap.set(uid, (receivedMap.get(uid) || 0) + 1);
        if (isCallAttendedStatus(call.status)) {
          attendedMap.set(uid, (attendedMap.get(uid) || 0) + 1);
        }
        if (call.wasEscalated && (call.escalatedBy === uid || call.agent?.userid?.toString() === uid)) {
          escalatedMap.set(uid, (escalatedMap.get(uid) || 0) + 1);
        }
      }
    }

    const agents = teamUsers.map((u) => {
      const uid = String(u._id);
      const isOnline = Boolean(u.isCallAgentActive) && Boolean(u.agent) && u.agent !== 'not_available';
      const isBusy = Boolean(u.isBusy);
      const status: 'in_call' | 'idle' | 'offline' = !isOnline
        ? 'offline'
        : isBusy
          ? 'in_call'
          : 'idle';

      const userLogs = logsByUser.get(uid) || [];
      const priorLog = priorActivityMap.get(uid);
      const dayMap = computeActivityByDay(userLogs, isOnline, now, {
        startDate: todayStart,
        endDate: now,
        priorLog,
        lastAgentActiveAt: u.lastAgentActiveAt,
      });
      const todayAct = dayMap.get(todayKey);

      let idleSeconds = 0;
      if (status === 'idle') {
        const candidates = [
          u.lastCallEndedAt ? new Date(u.lastCallEndedAt).getTime() : 0,
          u.lastOnlineAt ? new Date(u.lastOnlineAt).getTime() : 0,
          todayAct?.firstOnlineAt ? todayAct.firstOnlineAt.getTime() : 0,
          priorLog?.event === 'online' ? new Date(priorLog.timestamp).getTime() : 0,
        ].filter((t) => t > 0);
        const idleSinceMs = candidates.length > 0 ? Math.max(...candidates) : now.getTime();
        idleSeconds = Math.max(0, Math.floor((now.getTime() - idleSinceMs) / 1000));
      }

      const activeCall = u.currentCallUuid ? activeCallByUuid.get(u.currentCallUuid) : undefined;
      const callStartMs = activeCall?.createdAt
        ? new Date(activeCall.createdAt).getTime()
        : u.lastCallAssignedAt
          ? new Date(u.lastCallAssignedAt).getTime()
          : 0;
      const currentCallDurationSeconds =
        status === 'in_call' && callStartMs > 0
          ? Math.max(0, Math.floor((now.getTime() - callStartMs) / 1000))
          : 0;

      const dailyCallTarget = u.dailyCallTarget || getDefaultDailyTarget(u.role);
      const callsAttendedToday = attendedMap.get(uid) || 0;
      const callsReceivedToday = receivedMap.get(uid) || 0;
      const targetAttainmentPct = dailyCallTarget > 0
        ? Math.round((callsAttendedToday / dailyCallTarget) * 100)
        : 0;

      return {
        userId: uid,
        name: `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email,
        email: u.email,
        role: u.role,
        agentSlot: u.agent || 'not_available',
        isOnline,
        isBusy,
        status,
        networkQuality: u.networkQuality || 'healthy',
        networkRtt: u.networkRtt ?? null,
        currentCallUuid: u.currentCallUuid || null,
        currentCallPhoneNumber: u.currentCallPhoneNumber || null,
        currentCallStatus: activeCall?.status || null,
        currentCallDirection: activeCall?.direction || null,
        currentCallDurationSeconds,
        supervisorJoined: Boolean(activeCall?.supervisorJoined),
        wasEscalated: Boolean(activeCall?.wasEscalated),
        idleSeconds,
        awaySeconds: todayAct?.currentAwaySeconds || 0,
        onlineSecondsToday: todayAct?.onlineSeconds || 0,
        breakSecondsToday: todayAct?.breakSeconds || 0,
        breakCountToday: todayAct?.breakCount || 0,
        firstOnlineAtToday: todayAct?.firstOnlineAt ? todayAct.firstOnlineAt.toISOString() : null,
        callsReceivedToday,
        callsAttendedToday,
        dailyCallTarget,
        targetAttainmentPct,
        targetAchieved: callsAttendedToday >= dailyCallTarget,
        escalationsToday: escalatedMap.get(uid) || 0,
      };
    });

    // Sort: in_call -> idle (longest idle first) -> offline
    agents.sort((a, b) => {
      const rank = { in_call: 0, idle: 1, offline: 2 };
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      if (a.status === 'idle' && b.status === 'idle') return b.idleSeconds - a.idleSeconds;
      return a.name.localeCompare(b.name);
    });

    const formattedActiveCalls = activeCalls.map((c) => {
      const ownerId = c.currentAgent?.userid?.toString() || c.agent?.userid?.toString() || null;
      const ownerUser = ownerId ? userLookup.get(ownerId) : undefined;
      const farmerNumber = c.direction === 'outbound' ? (c.to || c.from || 'Unknown') : (c.from || c.to || 'Unknown');
      const durationSeconds = c.createdAt
        ? Math.max(0, Math.floor((now.getTime() - new Date(c.createdAt).getTime()) / 1000))
        : 0;
      return {
        callUuid: c.callUuid,
        mpcName: c.mpcName || `mpc_${c.callUuid}`,
        farmerNumber,
        direction: c.direction || 'inbound',
        status: c.status || 'connected',
        durationSeconds,
        startedAt: c.createdAt ? new Date(c.createdAt).toISOString() : now.toISOString(),
        currentOwnerUserId: ownerId,
        currentOwnerName: ownerUser
          ? `${ownerUser.firstName || ''} ${ownerUser.lastName || ''}`.trim() || ownerUser.email
          : c.currentAgent?.username || c.agent?.username || 'Unassigned',
        supervisorJoined: Boolean(c.supervisorJoined),
        wasEscalated: Boolean(c.wasEscalated),
        wasDiverted: Boolean(c.wasDiverted),
        participants: (c.participants || []).filter((p) => p.status !== 'left' && p.status !== 'failed'),
      };
    });

    const onlineCount = agents.filter((a) => a.isOnline).length;
    const inCallCount = agents.filter((a) => a.status === 'in_call').length;
    const idleCount = agents.filter((a) => a.status === 'idle').length;
    const offlineCount = agents.filter((a) => a.status === 'offline').length;
    const teamCallsAttendedToday = agents.reduce((acc, a) => acc + a.callsAttendedToday, 0);
    const teamDailyTargetTotal = agents.reduce((acc, a) => acc + a.dailyCallTarget, 0);

    return {
      generatedAt: now.toISOString(),
      summary: {
        totalTeam: agents.length,
        onlineCount,
        inCallCount,
        idleCount,
        offlineCount,
        escalatedTodayCount: totalEscalatedToday,
        teamCallsAttendedToday,
        teamDailyTargetTotal,
        teamTargetPct: teamDailyTargetTotal > 0 ? Math.round((teamCallsAttendedToday / teamDailyTargetTotal) * 100) : 0,
      },
      agents,
      activeCalls: formattedActiveCalls,
    };
  }

  async getTeamAnalytics(params: { startDate?: Date; endDate?: Date }) {
    const now = new Date();
    const startDate = params.startDate || getStartOfDayIST(now);
    const endDate = params.endDate || now;

    const teamUsers = await this.userRepository.findCallAgentsAndSupervisors();
    const userIds = teamUsers.map((u) => String(u._id));

    const [{ calls, queries }, logs, priorActivityMap] = await Promise.all([
      this.callDetailsRepository.getTeamAnalyticsData({ startDate, endDate }),
      this.userRepository.getAgentActivityLogs({ userIds, startDate, endDate }),
      this.userRepository.getLatestAgentActivityBefore(userIds, startDate),
    ]);

    const logsByUser = new Map<string, IAgentActivityLog[]>();
    for (const log of logs) {
      const uid = String(log.userId);
      if (!logsByUser.has(uid)) logsByUser.set(uid, []);
      logsByUser.get(uid)!.push(log);
    }

    const queriesByCall = new Map<string, CallQuery[]>();
    for (const q of queries) {
      if (!queriesByCall.has(q.callUuid)) queriesByCall.set(q.callUuid, []);
      queriesByCall.get(q.callUuid)!.push(q);
    }

    const statusCountsMap = new Map<CallOutcomeKey, number>(
      CALL_OUTCOME_ORDER.map((k) => [k, 0])
    );
    const hourlyCounts = Array.from({ length: 24 }, (_, hour) => ({ hour, label: `${String(hour).padStart(2, '0')}:00`, count: 0 }));
    const dailyMap = new Map<string, { date: string; received: number; attended: number; escalated: number }>();

    let totalAttended = 0;
    let totalDuration = 0;
    let totalEscalations = 0;
    let totalDiverts = 0;

    for (const call of calls) {
      const st = String(call.status || 'unknown').trim().toLowerCase();
      const outcome = normalizeOutcomeStatus(st);
      if (outcome) {
        statusCountsMap.set(outcome, (statusCountsMap.get(outcome) || 0) + 1);
      }
      if (isCallAttendedStatus(st)) {
        totalAttended++;
        totalDuration += call.duration || 0;
      }
      if (call.wasEscalated) totalEscalations++;
      if (call.wasDiverted) totalDiverts++;

      if (call.createdAt) {
        const dt = new Date(call.createdAt);
        const istHour = Number(
          dt.toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false })
        ) % 24;
        if (hourlyCounts[istHour]) hourlyCounts[istHour].count++;

        const dk = getDateKeyIST(dt);
        if (!dailyMap.has(dk)) dailyMap.set(dk, { date: dk, received: 0, attended: 0, escalated: 0 });
        const dEntry = dailyMap.get(dk)!;
        dEntry.received++;
        if (isCallAttendedStatus(st)) dEntry.attended++;
        if (call.wasEscalated) dEntry.escalated++;
      }
    }

    const agentScorecard = teamUsers.map((u) => {
      const uid = String(u._id);
      const isOnline = Boolean(u.isCallAgentActive) && Boolean(u.agent) && u.agent !== 'not_available';
      const dailyCallTarget = u.dailyCallTarget || getDefaultDailyTarget(u.role);

      const userLogs = logsByUser.get(uid) || [];
      const priorLog = priorActivityMap.get(uid);
      const dayActivityMap = computeActivityByDay(userLogs, isOnline, now, {
        startDate,
        endDate,
        priorLog,
        lastAgentActiveAt: u.lastAgentActiveAt,
      });

      let onlineSeconds = 0;
      let breakSeconds = 0;
      let breakCount = 0;
      const activeDayKeys = new Set<string>();

      for (const [dk, act] of dayActivityMap.entries()) {
        onlineSeconds += act.onlineSeconds;
        breakSeconds += act.breakSeconds;
        breakCount += act.breakCount;
        activeDayKeys.add(dk);
      }

      let callsReceived = 0;
      let callsAttended = 0;
      let completedCount = 0;
      let noAnswerCount = 0;
      let rejectedCount = 0;
      let failedCount = 0;
      let canceledCount = 0;
      let durationSum = 0;
      let escalationsSent = 0;
      let supervisorJoins = 0;
      let divertsIn = 0;
      let divertsOut = 0;
      let anaraPending = 0;
      let anaraApproved = 0;

      const attendedByDay = new Map<string, number>();

      for (const call of calls) {
        const participants = getEffectiveCallUserIds(call);
        if (!participants.has(uid)) continue;

        callsReceived++;
        const st = String(call.status || '').toLowerCase();
        if (isCallAttendedStatus(st)) {
          callsAttended++;
          durationSum += call.duration || 0;
          if (call.createdAt) {
            const dk = getDateKeyIST(new Date(call.createdAt));
            activeDayKeys.add(dk);
            attendedByDay.set(dk, (attendedByDay.get(dk) || 0) + 1);
          }
        }
        if (st === 'completed' || st === 'answered' || st === 'answer') completedCount++;
        else if (st === 'no-answer' || st === 'no answer') noAnswerCount++;
        else if (st === 'rejected') rejectedCount++;
        else if (st === 'failed') failedCount++;
        else if (st === 'canceled' || st === 'cancelled') canceledCount++;

        const tStats = accumulateCallTransferStats(call, uid, u.role);
        if (tStats.escalationSent) escalationsSent++;
        if (tStats.supervisorJoin) supervisorJoins++;
        divertsIn += tStats.divertsIn;
        divertsOut += tStats.divertsOut;

        const cQueries = queriesByCall.get(call.callUuid) || [];
        for (const q of cQueries) {
          if (q.reviewStatus === 'pending_review') anaraPending++;
          else if (q.reviewStatus === 'approved') anaraApproved++;
        }
      }

      let daysTargetMetCount = 0;
      for (const dk of activeDayKeys) {
        if ((attendedByDay.get(dk) || 0) >= dailyCallTarget) {
          daysTargetMetCount++;
        }
      }

      const activeDaysCount = activeDayKeys.size;
      const periodTargetCalls = Math.max(dailyCallTarget, activeDaysCount * dailyCallTarget);
      const targetAttainmentPct = periodTargetCalls > 0 ? Math.round((callsAttended / periodTargetCalls) * 100) : 0;

      let currentIdleSeconds = 0;
      if (isOnline && !u.isBusy) {
        const todayAct = dayActivityMap.get(getDateKeyIST(now));
        const candidates = [
          u.lastCallEndedAt ? new Date(u.lastCallEndedAt).getTime() : 0,
          u.lastOnlineAt ? new Date(u.lastOnlineAt).getTime() : 0,
          todayAct?.firstOnlineAt ? todayAct.firstOnlineAt.getTime() : 0,
          priorLog?.event === 'online' ? new Date(priorLog.timestamp).getTime() : 0,
        ].filter((t) => t > 0);
        if (candidates.length > 0) {
          currentIdleSeconds = Math.max(0, Math.floor((now.getTime() - Math.max(...candidates)) / 1000));
        }
      }

      return {
        userId: uid,
        name: `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email,
        email: u.email,
        role: u.role,
        isOnline,
        isBusy: Boolean(u.isBusy),
        dailyCallTarget,
        callsReceived,
        callsAttended,
        completedCount,
        noAnswerCount,
        rejectedCount,
        failedCount,
        canceledCount,
        completionRatePct: callsReceived > 0 ? Math.round((callsAttended / callsReceived) * 100) : 0,
        avgDurationSeconds: callsAttended > 0 ? Math.round(durationSum / callsAttended) : 0,
        onlineSeconds,
        breakSeconds,
        breakCount,
        currentIdleSeconds,
        activeDaysCount,
        daysTargetMetCount,
        periodTargetCalls,
        targetAttainmentPct,
        escalationsSent,
        supervisorJoins,
        divertsIn,
        divertsOut,
        anaraPending,
        anaraApproved,
      };
    });

    agentScorecard.sort((a, b) => b.callsAttended - a.callsAttended);

    const targetMetAgentsCount = agentScorecard.filter(
      (a) => a.callsAttended >= a.periodTargetCalls && a.callsAttended > 0
    ).length;

    return {
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
      summary: {
        totalCallsReceived: calls.length,
        totalCallsAttended: totalAttended,
        avgDurationSeconds: totalAttended > 0 ? Math.round(totalDuration / totalAttended) : 0,
        completionRatePct: calls.length > 0 ? Math.round((totalAttended / calls.length) * 100) : 0,
        totalEscalations,
        escalationRatePct: totalAttended > 0 ? Math.round((totalEscalations / totalAttended) * 100) : 0,
        totalDiverts,
        targetMetAgentsCount,
        totalAgents: agentScorecard.length,
      },
      callsByStatus: Array.from(statusCountsMap.entries()).map(([status, count]) => ({ status, count })),
      hourlyVolume: hourlyCounts,
      dailyTrend: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
      agents: agentScorecard,
    };
  }

  async getAgentDetailedAnalytics(agentId: string, params: { startDate?: Date; endDate?: Date }) {
    const user = await this.userRepository.findById(agentId);
    if (!user) {
      throw new NotFoundError(`Agent ${agentId} not found`);
    }
    const uid = String(user._id);
    const now = new Date();
    const startDate = params.startDate || getStartOfDayIST(now);
    const endDate = params.endDate || now;

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      throw new BadRequestError('Invalid date range');
    }

    const [{ calls, queries }, logs, priorActivityMap] = await Promise.all([
      this.callDetailsRepository.getTeamAnalyticsData({ startDate, endDate, agentId: uid }),
      this.userRepository.getAgentActivityLogs({ userIds: [uid], startDate, endDate }),
      this.userRepository.getLatestAgentActivityBefore([uid], startDate),
    ]);

    const isOnline = Boolean(user.isCallAgentActive) && Boolean(user.agent) && user.agent !== 'not_available';
    const dailyCallTarget = user.dailyCallTarget || getDefaultDailyTarget(user.role);
    const dayActivityMap = computeActivityByDay(logs, isOnline, now, {
      startDate,
      endDate,
      priorLog: priorActivityMap.get(uid),
      lastAgentActiveAt: user.lastAgentActiveAt,
    });

    const dailyMap = new Map<
      string,
      {
        dateKey: string;
        received: number;
        attended: number;
        target: number;
        metTarget: boolean;
        onlineSeconds: number;
        breakSeconds: number;
        breakCount: number;
        escalatedCount: number;
      }
    >();

    for (const [dk, act] of dayActivityMap.entries()) {
      dailyMap.set(dk, {
        dateKey: dk,
        received: 0,
        attended: 0,
        target: dailyCallTarget,
        metTarget: false,
        onlineSeconds: act.onlineSeconds,
        breakSeconds: act.breakSeconds,
        breakCount: act.breakCount,
        escalatedCount: 0,
      });
    }

    const statusMap = new Map<CallOutcomeKey, number>(
      CALL_OUTCOME_ORDER.map((k) => [k, 0])
    );
    const domainMap = new Map<string, number>();

    let callsReceived = 0;
    let callsAttended = 0;
    let durationSum = 0;
    let escalationsSent = 0;
    let supervisorJoins = 0;
    let divertsIn = 0;
    let divertsOut = 0;

    for (const call of calls) {
      callsReceived++;
      const st = String(call.status || 'unknown').trim().toLowerCase();
      const outcome = normalizeOutcomeStatus(st);
      if (outcome) {
        statusMap.set(outcome, (statusMap.get(outcome) || 0) + 1);
      }

      const dk = call.createdAt ? getDateKeyIST(new Date(call.createdAt)) : getDateKeyIST(now);
      if (!dailyMap.has(dk)) {
        const act = dayActivityMap.get(dk);
        dailyMap.set(dk, {
          dateKey: dk,
          received: 0,
          attended: 0,
          target: dailyCallTarget,
          metTarget: false,
          onlineSeconds: act?.onlineSeconds || 0,
          breakSeconds: act?.breakSeconds || 0,
          breakCount: act?.breakCount || 0,
          escalatedCount: 0,
        });
      }

      const dayRow = dailyMap.get(dk)!;
      dayRow.received++;

      if (isCallAttendedStatus(st)) {
        callsAttended++;
        durationSum += call.duration || 0;
        dayRow.attended++;
      }

      const tStats = accumulateCallTransferStats(call, uid, user.role);
      if (tStats.escalationSent) escalationsSent++;
      if (tStats.supervisorJoin) supervisorJoins++;
      if (tStats.escalationSent || tStats.supervisorJoin) {
        dayRow.escalatedCount++;
      }
      divertsIn += tStats.divertsIn;
      divertsOut += tStats.divertsOut;
    }

    for (const q of queries) {
      const dRaw = q.metadata?.standardized_domains?.length
        ? q.metadata.standardized_domains
        : q.metadata?.extracted_domain;
      const list = Array.isArray(dRaw) ? dRaw : dRaw ? [String(dRaw)] : [];
      for (const d of list) {
        const clean = String(d).trim();
        if (clean) domainMap.set(clean, (domainMap.get(clean) || 0) + 1);
      }
    }

    let totalOnlineSeconds = 0;
    let totalBreakSeconds = 0;
    let totalBreakCount = 0;
    let daysTargetMetCount = 0;

    for (const row of dailyMap.values()) {
      row.metTarget = row.attended >= row.target;
      if (row.metTarget) daysTargetMetCount++;
      totalOnlineSeconds += row.onlineSeconds;
      totalBreakSeconds += row.breakSeconds;
      totalBreakCount += row.breakCount;
    }

    const activeDaysCount = dailyMap.size;
    const periodTargetCalls = Math.max(dailyCallTarget, activeDaysCount * dailyCallTarget);

    const activityTimeline = Array.from(dayActivityMap.values())
      .flatMap((d) =>
        d.sessions.map((s) => ({
          dateKey: d.dateKey,
          ...s,
        }))
      )
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return {
      agent: {
        userId: uid,
        name: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
        email: user.email,
        role: user.role,
        isOnline,
        isBusy: Boolean(user.isBusy),
        dailyCallTarget,
      },
      summary: {
        callsReceived,
        callsAttended,
        completionRatePct: callsReceived > 0 ? Math.round((callsAttended / callsReceived) * 100) : 0,
        avgDurationSeconds: callsAttended > 0 ? Math.round(durationSum / callsAttended) : 0,
        dailyCallTarget,
        activeDaysCount,
        daysTargetMetCount,
        periodTargetCalls,
        targetAttainmentPct: periodTargetCalls > 0 ? Math.round((callsAttended / periodTargetCalls) * 100) : 0,
        onlineSeconds: totalOnlineSeconds,
        breakSeconds: totalBreakSeconds,
        breakCount: totalBreakCount,
        escalationsCount: user.role === 'supervisor' ? supervisorJoins : escalationsSent,
        supervisorJoins,
        divertsIn,
        divertsOut,
      },
      dailyBreakdown: Array.from(dailyMap.values()).sort((a, b) => a.dateKey.localeCompare(b.dateKey)),
      activityTimeline,
      callsByStatus: Array.from(statusMap.entries()).map(([status, count]) => ({ status, count })),
      domains: Array.from(domainMap.entries())
        .map(([domain, count]) => ({ domain, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
      recentCalls: calls.slice(0, 25).map((c) => ({
        callUuid: c.callUuid,
        from: c.from,
        to: c.to,
        direction: c.direction,
        status: c.status,
        duration: c.duration || 0,
        createdAt: c.createdAt,
        wasEscalated: Boolean(c.wasEscalated),
        wasDiverted: Boolean(c.wasDiverted),
        supervisorJoined: Boolean(c.supervisorJoined),
        timelineEvents: c.timelineEvents || [],
      })),
    };
  }
}
