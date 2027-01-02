import {inject, injectable} from 'inversify';
import {ObjectId} from 'mongodb';
import {BadRequestError, ForbiddenError} from 'routing-controllers';
import {appConfig} from '#root/config/app.js';
import {IUser} from '#root/shared/interfaces/models.js';
import {getISTStartOfToday} from '#root/utils/date.utils.js';
import {
  BREAK_GRACE_MINUTES,
  CHECK_INTERVAL_SECONDS,
  CHECK_RETENTION_DAYS,
  DAILY_BREAK_LIMIT_MINUTES,
  FLAG_COOLDOWN_MS,
  INCIDENT_EMAIL_COOLDOWN_MS,
  INCIDENT_PHOTO_RETENTION_DAYS,
  MAX_BREAK_MINUTES,
  MIN_CHECK_GAP_MS,
  MISSED_CHECKS_FOR_INCIDENT,
} from '../constants.js';
import {
  BreakReason,
  CameraStatus,
  CheckResponse,
  CheckResult,
  FlagType,
  IProctoringBreak,
  IProctoringSession,
  ProctoringState,
  ScreenStatus,
} from '../interfaces/IProctoring.js';
import {ProctoringRepository} from '../repositories/ProctoringRepository.js';
import {PROCTORING_TYPES} from '../types.js';
import {CHECKS_TO_EVALUATE, evaluateChecks} from '../utils/evaluateChecks.js';
import {decodeJpeg} from '../utils/decodeJpeg.js';
import {sendIncidentEmail} from '../utils/incidentEmail.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

@injectable()
export class ProctoringService {
  constructor(
    @inject(PROCTORING_TYPES.ProctoringRepository)
    private readonly repo: ProctoringRepository,
  ) {}

  /** Applies to every account whatever its role; there are deliberately no exemptions. */
  private isEnabled(): boolean {
    return appConfig.proctoring.mode !== 'off';
  }

  async getState(user: IUser): Promise<ProctoringState> {
    const now = new Date();
    const state: ProctoringState = {
      enabled: this.isEnabled(),
      serverTime: now,
      checkIntervalSeconds: CHECK_INTERVAL_SECONDS,
      session: null,
      activeBreak: null,
      missedChecks: 0,
      missedChecksForIncident: MISSED_CHECKS_FOR_INCIDENT,
      breakMinutesUsedToday: 0,
      breakDailyLimitMinutes: DAILY_BREAK_LIMIT_MINUTES,
      maxBreakMinutes: MAX_BREAK_MINUTES,
    };
    if (!state.enabled) return state;

    const userId = this.userId(user);
    const [session, activeBreak, minutesUsed] = await Promise.all([
      this.repo.findActiveSession(userId),
      this.repo.findActiveBreak(userId),
      this.breakMinutesToday(userId, now),
    ]);
    if (session) {
      state.session = {
        id: session._id.toString(),
        camera: session.camera,
        consentVersion: session.consentVersion,
        startedAt: session.startedAt,
      };
      state.missedChecks = evaluateChecks(await this.recentResults(session)).missedChecks;
    }
    if (activeBreak) {
      state.activeBreak = {
        id: activeBreak._id.toString(),
        reason: activeBreak.reason,
        startedAt: activeBreak.startedAt,
        plannedEndAt: activeBreak.plannedEndAt,
      };
    }
    state.breakMinutesUsedToday = Math.round(minutesUsed);
    return state;
  }

  async startSession(
    user: IUser,
    input: {camera: CameraStatus; screen?: ScreenStatus; consentVersion: string},
  ): Promise<ProctoringState> {
    this.assertEnabled();
    await this.closeOpenWork(user);
    const now = new Date();
    await this.repo.createSession({
      userId: this.userId(user),
      status: 'active',
      camera: input.camera,
      ...(input.screen && {screen: input.screen}),
      consentVersion: input.consentVersion,
      startedAt: now,
      checksSince: now,
      lastSeenAt: now,
      endedAt: null,
    });
    return this.getState(user);
  }

  /** Allowed even when proctoring was switched off, so open sessions can still be closed. */
  async endSession(user: IUser): Promise<ProctoringState> {
    await this.closeOpenWork(user);
    return this.getState(user);
  }

  async recordCheck(user: IUser, result: CheckResult, photo?: string): Promise<CheckResponse> {
    this.assertEnabled();
    const userId = this.userId(user);
    const session = await this.requireSession(userId);
    // A check already in flight when the break started must not count against the person.
    if (await this.repo.findActiveBreak(userId)) return {missedChecks: 0};

    const now = new Date();
    const previous = await this.repo.getRecentChecks(
      session._id,
      session.checksSince,
      CHECKS_TO_EVALUATE,
    );
    const last = previous[previous.length - 1];
    const tooSoon = last && now.getTime() - last.createdAt.getTime() < MIN_CHECK_GAP_MS;
    // Coming back into view always counts, so an absence ends as soon as the person returns.
    const returned = last?.result === 'no_face' && result !== 'no_face';
    if (tooSoon && !returned && result !== 'camera_off') {
      return {missedChecks: evaluateChecks(previous.map(check => check.result)).missedChecks};
    }

    await this.repo.addCheck({
      userId,
      sessionId: session._id,
      result,
      createdAt: now,
      expiresAt: new Date(now.getTime() + CHECK_RETENTION_DAYS * DAY_MS),
    });
    await this.repo.updateSession(session._id, {lastSeenAt: now});

    const results = [...previous.map(check => check.result), result].slice(-CHECKS_TO_EVALUATE);
    const {missedChecks, flag} = evaluateChecks(results);
    if (result === 'camera_off') {
      await this.raiseFlag(userId, session._id, 'camera_off', {});
    } else if (flag === 'absent') {
      await this.reportIncident(user, session._id, photo);
    } else if (flag) {
      await this.raiseFlag(userId, session._id, flag, {recentChecks: results});
    }
    return {missedChecks};
  }

  async startBreak(
    user: IUser,
    input: {minutes: number; reason: BreakReason},
  ): Promise<ProctoringState> {
    this.assertEnabled();
    const userId = this.userId(user);
    const session = await this.requireSession(userId);
    // A double click must not create two breaks.
    if (!(await this.repo.findActiveBreak(userId))) {
      const now = new Date();
      await this.repo.createBreak({
        userId,
        sessionId: session._id,
        reason: input.reason,
        startedAt: now,
        plannedEndAt: new Date(now.getTime() + input.minutes * MINUTE_MS),
        endedAt: null,
      });
    }
    return this.getState(user);
  }

  async extendBreak(user: IUser, minutes: number): Promise<ProctoringState> {
    this.assertEnabled();
    const active = await this.repo.findActiveBreak(this.userId(user));
    if (!active) throw new BadRequestError('You are not on a break');

    // Extending after the time ran out counts from now, not from the missed end time.
    const base = Math.max(active.plannedEndAt.getTime(), Date.now());
    const plannedEndAt = new Date(base + minutes * MINUTE_MS);
    const totalMs = plannedEndAt.getTime() - active.startedAt.getTime();
    if (totalMs > MAX_BREAK_MINUTES * MINUTE_MS) {
      throw new BadRequestError(
        `A break can be at most ${MAX_BREAK_MINUTES} minutes. Please check out or log out for longer breaks.`,
      );
    }
    await this.flagIfOverdue(active, new Date());
    await this.repo.updateBreak(active._id, {plannedEndAt});
    return this.getState(user);
  }

  async endBreak(user: IUser): Promise<ProctoringState> {
    this.assertEnabled();
    await this.finishBreak(this.userId(user));
    return this.getState(user);
  }

  private async closeOpenWork(user: IUser): Promise<void> {
    const userId = this.userId(user);
    await this.finishBreak(userId);
    await this.repo.endActiveSessions(userId, new Date());
  }

  private async finishBreak(userId: ObjectId): Promise<void> {
    const active = await this.repo.findActiveBreak(userId);
    if (!active) return;

    const now = new Date();
    await this.repo.updateBreak(active._id, {endedAt: now});
    await this.repo.updateSession(active.sessionId, {checksSince: now});
    await this.flagIfOverdue(active, now);

    const minutesUsed = await this.breakMinutesToday(userId, now);
    if (minutesUsed > DAILY_BREAK_LIMIT_MINUTES) {
      await this.raiseFlag(userId, active.sessionId, 'break_limit', {
        minutesUsed: Math.round(minutesUsed),
        limitMinutes: DAILY_BREAK_LIMIT_MINUTES,
      });
    }
  }

  private async flagIfOverdue(active: IProctoringBreak, now: Date): Promise<void> {
    const overdueMinutes = (now.getTime() - active.plannedEndAt.getTime()) / MINUTE_MS;
    if (overdueMinutes <= BREAK_GRACE_MINUTES) return;
    await this.raiseFlag(active.userId, active.sessionId, 'break_overdue', {
      breakId: active._id,
      overdueMinutes: Math.round(overdueMinutes),
    });
  }

  private async breakMinutesToday(userId: ObjectId, now: Date): Promise<number> {
    const breaks = await this.repo.getBreaksSince(userId, getISTStartOfToday(now));
    return breaks.reduce(
      (total, entry) =>
        total + ((entry.endedAt ?? now).getTime() - entry.startedAt.getTime()) / MINUTE_MS,
      0,
    );
  }

  /** Records that nobody was in view for several checks, keeps the picture and emails the person. */
  private async reportIncident(user: IUser, sessionId: ObjectId, photo?: string): Promise<void> {
    const now = new Date();
    const userId = this.userId(user);
    const jpeg = decodeJpeg(photo);
    const {mode, incidentCc} = appConfig.proctoring;
    const since = new Date(now.getTime() - INCIDENT_EMAIL_COOLDOWN_MS);
    const sendEmail = mode === 'on' && !(await this.repo.hasEmailSince(userId, since));

    const flagId = await this.repo.createFlag({
      userId,
      sessionId,
      type: 'absent',
      evidence: {missedChecks: MISSED_CHECKS_FOR_INCIDENT, hasPhoto: Boolean(jpeg)},
      mode: mode === 'on' ? 'on' : 'shadow',
      email: sendEmail ? 'pending' : 'skipped',
      status: 'open',
      createdAt: now,
    });
    if (jpeg) {
      await this.repo.addPhoto({
        flagId,
        userId,
        jpeg,
        createdAt: now,
        expiresAt: new Date(now.getTime() + INCIDENT_PHOTO_RETENTION_DAYS * DAY_MS),
      });
    }
    if (!sendEmail) return;

    // Not awaited: a slow mail server must not hold up the camera check.
    void sendIncidentEmail({to: user.email, cc: incidentCc, name: user.firstName, at: now, jpeg})
      .then(() => this.repo.updateFlag(flagId, {email: 'sent'}))
      .catch(error => {
        console.error('[proctoring] Failed to send incident email:', error);
        return this.repo.updateFlag(flagId, {email: 'failed'});
      })
      .catch(error => console.error('[proctoring] Failed to save email status:', error));
  }

  private async recentResults(session: IProctoringSession): Promise<CheckResult[]> {
    const checks = await this.repo.getRecentChecks(
      session._id,
      session.checksSince,
      CHECKS_TO_EVALUATE,
    );
    return checks.map(check => check.result);
  }

  private async raiseFlag(
    userId: ObjectId,
    sessionId: ObjectId,
    type: FlagType,
    evidence: Record<string, unknown>,
  ): Promise<void> {
    const now = new Date();
    const since = new Date(now.getTime() - FLAG_COOLDOWN_MS);
    if (await this.repo.hasFlagSince(userId, type, since)) return;
    await this.repo.createFlag({
      userId,
      sessionId,
      type,
      evidence,
      mode: appConfig.proctoring.mode === 'on' ? 'on' : 'shadow',
      status: 'open',
      createdAt: now,
    });
  }

  private async requireSession(userId: ObjectId): Promise<IProctoringSession> {
    const session = await this.repo.findActiveSession(userId);
    if (!session) throw new BadRequestError('Set up your camera first');
    return session;
  }

  private assertEnabled(): void {
    if (!this.isEnabled()) {
      throw new ForbiddenError('Camera monitoring is not enabled');
    }
  }

  private userId(user: IUser): ObjectId {
    return new ObjectId(user._id.toString());
  }
}
