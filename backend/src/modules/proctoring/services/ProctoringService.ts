import {inject, injectable} from 'inversify';
import {ObjectId} from 'mongodb';
import {BadRequestError, ForbiddenError} from 'routing-controllers';
import {appConfig} from '#root/config/app.js';
import {IUser} from '#root/shared/interfaces/models.js';
import {getISTStartOfToday} from '#root/utils/date.utils.js';
import {
  ABSENCE_SECONDS,
  DAILY_BREAK_LIMIT_MINUTES,
  INCIDENT_CONFIRM_SECONDS,
  MAX_BREAK_MINUTES,
} from '../constants.js';
import {
  BreakReason,
  CameraStatus,
  IProctoringIncident,
  IProctoringSession,
  ProctoringState,
  ScreenStatus,
} from '../interfaces/IProctoring.js';
import {ProctoringRepository} from '../repositories/ProctoringRepository.js';
import {PROCTORING_TYPES} from '../types.js';
import {sendIncidentEmail} from '../utils/incidentEmail.js';

const MINUTE_MS = 60_000;

@injectable()
export class ProctoringService {
  constructor(
    @inject(PROCTORING_TYPES.ProctoringRepository)
    private readonly repo: ProctoringRepository,
  ) {}

  /** Applies to every role; only the accounts in PROCTORING_EXEMPT_EMAILS are left out. */
  private isEnabled(user: IUser): boolean {
    const {enabled, exemptEmails} = appConfig.proctoring;
    return enabled && !exemptEmails.includes(user.email?.trim().toLowerCase());
  }

  async getState(user: IUser): Promise<ProctoringState> {
    const now = new Date();
    const state: ProctoringState = {
      enabled: this.isEnabled(user),
      serverTime: now,
      session: null,
      activeBreak: null,
      absenceSeconds: ABSENCE_SECONDS,
      incidentConfirmSeconds: INCIDENT_CONFIRM_SECONDS,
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
    state.incidentSince = incident?.startedAt ?? null;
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
    this.assertEnabled(user);
    await this.closeOpenWork(user);
    const now = new Date();
    await this.repo.createSession({
      userId: this.userId(user),
      status: 'active',
      camera: input.camera,
      ...(input.screen && {screen: input.screen}),
      consentVersion: input.consentVersion,
      startedAt: now,
      endedAt: null,
    });
    return this.getState(user);
  }

  /** Allowed even when proctoring was switched off, so open sessions can still be closed. */
  async endSession(user: IUser): Promise<ProctoringState> {
    await this.closeOpenWork(user);
    return this.getState(user);
  }

  /**
   * Called once someone has been away for ABSENCE_SECONDS.incident, and again at intervals until they
   * are back. The first call starts the incident.
   */
  async reportIncident(user: IUser, awaySeconds: number): Promise<ProctoringState> {
    this.assertEnabled(user);
    const userId = this.userId(user);
    const session = await this.requireSession(userId);
    // A report already in flight when the break started must not count against the person.
    if (!(await this.repo.findActiveBreak(userId))) {
      const now = Date.now();
      const startedAt = new Date(Math.max(now - awaySeconds * 1000, session.startedAt.getTime()));
      const isNew = await this.repo.saveOpenIncident({
        userId,
        sessionId: session._id,
        startedAt,
        lastAwayAt: new Date(now),
      });
      if (isNew) this.email(user, {startedAt, endedAt: null});
    }
    return this.getState(user);
  }

  async endIncident(user: IUser): Promise<ProctoringState> {
    this.assertEnabled(user);
    const incident = await this.repo.findOpenIncident(this.userId(user));
    if (incident) await this.finishIncident(user, incident, new Date());
    return this.getState(user);
  }

  async startBreak(
    user: IUser,
    input: {minutes: number; reason: BreakReason},
  ): Promise<ProctoringState> {
    this.assertEnabled(user);
    const userId = this.userId(user);
    const session = await this.requireSession(userId);
    await this.closeIncident(user);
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
    this.assertEnabled(user);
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
    await this.repo.updateBreak(active._id, {plannedEndAt});
    return this.getState(user);
  }

  async endBreak(user: IUser): Promise<ProctoringState> {
    this.assertEnabled(user);
    await this.finishBreak(this.userId(user));
    return this.getState(user);
  }

  private async closeOpenWork(user: IUser): Promise<void> {
    const userId = this.userId(user);
    await this.finishBreak(userId);
    await this.closeIncident(user);
    await this.repo.endActiveSessions(userId, new Date());
  }

  private async finishBreak(userId: ObjectId): Promise<void> {
    const active = await this.repo.findActiveBreak(userId);
    if (active) await this.repo.updateBreak(active._id, {endedAt: new Date()});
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
  private async closeIncident(user: IUser): Promise<void> {
    const incident = await this.repo.findOpenIncident(this.userId(user));
    if (incident) await this.finishIncident(user, incident, incident.lastAwayAt);
  }

  private async finishIncident(user: IUser, incident: IProctoringIncident, endedAt: Date) {
    const ended = await this.repo.endIncident(incident._id, endedAt);
    if (ended) this.email(user, {startedAt: incident.startedAt, endedAt});
  }

  /** Not awaited: a slow or broken mail server must not hold up the browser. */
  private email(user: IUser, incident: {startedAt: Date; endedAt: Date | null}): void {
    sendIncidentEmail(user, incident).catch(error =>
      console.error('[proctoring] Failed to send incident email:', error),
    );
  }

  private async requireSession(userId: ObjectId): Promise<IProctoringSession> {
    const session = await this.repo.findActiveSession(userId);
    if (!session) throw new BadRequestError('Set up your camera first');
    return session;
  }

  private assertEnabled(user: IUser): void {
    if (!this.isEnabled(user)) {
      throw new ForbiddenError('Camera monitoring is not enabled');
    }
  }

  private userId(user: IUser): ObjectId {
    return new ObjectId(user._id.toString());
  }
}
