import {inject, injectable} from 'inversify';
import {ObjectId} from 'mongodb';
import {BadRequestError, ForbiddenError} from 'routing-controllers';
import {appConfig} from '#root/config/app.js';
import {IUser} from '#root/shared/interfaces/models.js';
import {getISTStartOfToday} from '#root/utils/date.utils.js';
import {
  ABSENCE_SECONDS,
  BREAK_GRACE_MINUTES,
  CHECK_INTERVAL_SECONDS,
  CHECK_RETENTION_DAYS,
  DAILY_BREAK_LIMIT_MINUTES,
  FLAG_COOLDOWN_MS,
  INCIDENT_EMAIL_COOLDOWN_MS,
  INCIDENT_PHOTO_INTERVAL_SECONDS,
  INCIDENT_PHOTO_RETENTION_DAYS,
  MAX_BREAK_MINUTES,
  MAX_INCIDENT_PHOTOS,
  MIN_CHECK_GAP_MS,
} from '../constants.js';
import {
  BreakReason,
  CameraStatus,
  CheckResult,
  FlagType,
  IProctoringBreak,
  IProctoringSession,
  ProctoringState,
  ScreenStatus,
} from '../interfaces/IProctoring.js';
import {ProctoringRepository} from '../repositories/ProctoringRepository.js';
import {PROCTORING_TYPES} from '../types.js';
import {CHECKS_TO_EVALUATE, seesMultiplePeople} from '../utils/evaluateChecks.js';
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
      absenceSeconds: ABSENCE_SECONDS,
      incidentPhotoIntervalSeconds: INCIDENT_PHOTO_INTERVAL_SECONDS,
      incidentSince: null,
      breakMinutesUsedToday: 0,
      breakDailyLimitMinutes: DAILY_BREAK_LIMIT_MINUTES,
      maxBreakMinutes: MAX_BREAK_MINUTES,
    };
    if (!state.enabled) return state;

    const userId = this.userId(user);
    const [session, activeBreak, minutesUsed, incident] = await Promise.all([
      this.repo.findActiveSession(userId),
      this.repo.findActiveBreak(userId),
      this.breakMinutesToday(userId, now),
      this.repo.findOpenIncident(userId),
    ]);
    state.incidentSince = incident?.createdAt ?? null;
    if (session) {
      state.session = {
        id: session._id.toString(),
        camera: session.camera,
        consentVersion: session.consentVersion,
        startedAt: session.startedAt,
      };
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

  async recordCheck(user: IUser, result: CheckResult): Promise<void> {
    this.assertEnabled();
    const userId = this.userId(user);
    const session = await this.requireSession(userId);
    // A check already in flight when the break started must not count against the person.
    if (await this.repo.findActiveBreak(userId)) return;

    const now = new Date();
    const previous = await this.repo.getRecentChecks(
      session._id,
      session.checksSince,
      CHECKS_TO_EVALUATE,
    );
    const last = previous[previous.length - 1];
    const tooSoon = last && now.getTime() - last.createdAt.getTime() < MIN_CHECK_GAP_MS;
    if (tooSoon && result !== 'camera_off') return;

    await this.repo.addCheck({
      userId,
      sessionId: session._id,
      result,
      createdAt: now,
      expiresAt: new Date(now.getTime() + CHECK_RETENTION_DAYS * DAY_MS),
    });
    await this.repo.updateSession(session._id, {lastSeenAt: now});

    if (result === 'camera_off') {
      await this.raiseFlag(userId, session._id, 'camera_off', {});
      return;
    }
    const results = [...previous.map(check => check.result), result].slice(-CHECKS_TO_EVALUATE);
    if (seesMultiplePeople(results)) {
      await this.raiseFlag(userId, session._id, 'multiple_people', {recentChecks: results});
    }
  }

  /**
   * Called when nobody has been in view for ABSENCE_SECONDS.incident, and again at intervals until the
   * person is back. The first call starts the incident and emails the person; later ones add pictures.
   */
  async reportIncident(user: IUser, photo?: string): Promise<ProctoringState> {
    this.assertEnabled();
    const userId = this.userId(user);
    const session = await this.requireSession(userId);
    if (await this.repo.findActiveBreak(userId)) return this.getState(user);

    const now = new Date();
    const jpeg = decodeJpeg(photo);
    const {mode, incidentCc} = appConfig.proctoring;
    const since = new Date(now.getTime() - INCIDENT_EMAIL_COOLDOWN_MS);
    const mayEmail = mode === 'on' && !(await this.repo.hasEmailSince(userId, since));
    const {id, isNew} = await this.repo.openIncident({
      userId,
      sessionId: session._id,
      type: 'absent',
      evidence: {awaySecondsBefore: ABSENCE_SECONDS.incident},
      mode: mode === 'on' ? 'on' : 'shadow',
      email: mayEmail ? 'pending' : 'skipped',
      status: 'open',
      createdAt: now,
      endedAt: null,
      lastAwayAt: now,
    });
    if (jpeg && (await this.repo.countPhotos(id)) < MAX_INCIDENT_PHOTOS) {
      await this.repo.addPhoto({
        flagId: id,
        userId,
        jpeg,
        createdAt: now,
        expiresAt: new Date(now.getTime() + INCIDENT_PHOTO_RETENTION_DAYS * DAY_MS),
      });
    }
    if (isNew && mayEmail) {
      // Not awaited: a slow mail server must not hold up the browser.
      void sendIncidentEmail({to: user.email, cc: incidentCc, name: user.firstName, at: now, jpeg})
        .then(() => this.repo.updateFlag(id, {email: 'sent'}))
        .catch(error => {
          console.error('[proctoring] Failed to send incident email:', error);
          return this.repo.updateFlag(id, {email: 'failed'});
        })
        .catch(error => console.error('[proctoring] Failed to save email status:', error));
    }
    return this.getState(user);
  }

  async endIncident(user: IUser): Promise<ProctoringState> {
    this.assertEnabled();
    const incident = await this.repo.findOpenIncident(this.userId(user));
    if (incident) await this.repo.updateFlag(incident._id, {endedAt: new Date()});
    return this.getState(user);
  }

  async startBreak(
    user: IUser,
    input: {minutes: number; reason: BreakReason},
  ): Promise<ProctoringState> {
    this.assertEnabled();
    const userId = this.userId(user);
    const session = await this.requireSession(userId);
    await this.closeIncident(userId);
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
    await this.closeIncident(userId);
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

  /**
   * Closes an incident nobody came back from, for example because the browser was closed. It ends when
   * we last knew the person was away, not hours later when they next log in.
   */
  private async closeIncident(userId: ObjectId): Promise<void> {
    const incident = await this.repo.findOpenIncident(userId);
    if (incident) await this.repo.updateFlag(incident._id, {endedAt: incident.lastAwayAt});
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
