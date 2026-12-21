import 'reflect-metadata';
import {
  Post,
  Get,
  Put,
  Patch,
  Delete,
  HttpCode,
  Body,
  Param,
  QueryParam,
  Req,
  Res,
  Authorized,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  InternalServerError,
  JsonController,
  CurrentUser,
  UseBefore,
} from 'routing-controllers';
import { OpenAPI } from 'routing-controllers-openapi';
import { Request, Response, urlencoded } from 'express';
import { randomUUID } from 'crypto';
import { appConfig } from '#root/config/app.js';
import { inject, injectable } from 'inversify';
import plivo from 'plivo';
import { ObjectId } from 'mongodb';
import { PLIVO_TYPES } from '../types.js';
import { GLOBAL_TYPES } from '#root/types.js';
import type { ICallDetailsRepository, CallDetails, CallTimelineEvent, CallSupervisorComment, AgentAnalytics, ACCAnalytics, CallRecording } from '#shared/database/interfaces/ICallDetailsRepository.js';
import type { ICallFarmerRepository } from '#shared/database/interfaces/IFarmerRepository.js';
import type { IPlivoCredentialsRepository } from '#shared/database/interfaces/IPlivoCredentialsRepository.js';
import type { IUser } from '#shared/interfaces/models.js';
import { PlivoService, type StreamSpeakerRole } from '../services/PlivoService.js';
import { SupervisorAnalyticsService } from '../services/SupervisorAnalyticsService.js';
import { StorageService } from '#root/modules/storage/services/StorageService.js';
import { STORAGE_TYPES } from '#root/modules/storage/types.js';
import { BsnlSmsService } from '#root/modules/sms/services/BsnlSmsService.js';
import { SMS_TYPES } from '#root/modules/sms/types.js';
import { logger, maskPhone } from '#root/utils/logger.js';
import { sendEmailNotification, getCronNotificationEmails } from '#root/utils/mailer.js';
import { buildCronTestEmailTemplate } from '#root/utils/cronEmailTemplates.js';
import { broadcastToSupervisors, registerSupervisorSse } from '#root/utils/supervisorEvents.js';
import { registerAgentSse, sendSseAlertToAgent } from '#root/utils/agentEvents.js';
import { isVoiceHandlerRole } from '#shared/interfaces/models.js';

function stripMarkdown(text: string): string {
  if (!text) return '';
  return text
    .replace(/^#+\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^[\s]*[-*+]\s+/gm, '')
    .replace(/^[\s]*\d+\.\s+/gm, '')
    .trim();
}

export { sendSseAlertToAgent };

@OpenAPI({
  tags: ['plivo'],
  description: 'Operations for managing Plivo calls',
})
@injectable()
@JsonController('/plivo')
export class PlivoController {
  private client = new plivo.Client(process.env.PLIVO_AUTH_ID, process.env.PLIVO_AUTH_TOKEN, { timeout: 30000 });

  constructor(
    @inject(PLIVO_TYPES.CallDetailsRepository) private callDetailsRepository: ICallDetailsRepository,
    @inject(GLOBAL_TYPES.UserRepository) private userRepository: any,
    @inject(PLIVO_TYPES.AgentAssignmentService) private agentAssignmentService: any,
    @inject(PLIVO_TYPES.PlivoService) private plivoService: PlivoService,
    @inject(PLIVO_TYPES.SupervisorAnalyticsService) private supervisorAnalyticsService: SupervisorAnalyticsService,
    @inject(PLIVO_TYPES.CallFarmerRepository) private callFarmerRepository: ICallFarmerRepository,
    @inject(GLOBAL_TYPES.PlivoCredentialsRepository) private plivoCredentialsRepository: IPlivoCredentialsRepository,
    @inject(STORAGE_TYPES.StorageService) private storageService: StorageService,
    @inject(SMS_TYPES.BsnlSmsService) private bsnlSmsService: BsnlSmsService
  ) { }

  private formatUserName(user?: IUser | null): string {
    if (!user) return 'Unknown';
    return [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || user.agent || user.email || 'Unknown';
  }

  private resolveCallbackUrls(req: Request) {
    const streamUrl = appConfig.plivo.streamUrl;
    const myPlivoNumber = appConfig.plivo.plivo_number;
    const effectiveCallerId = myPlivoNumber && !myPlivoNumber.includes('+1555') ? myPlivoNumber : '+918031150392';

    const reqHost = req.headers['x-forwarded-host'] || req.get('host');
    const reqProto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http') || 'https';
    const reqBaseUrl = reqHost ? `${reqProto}://${reqHost}` : undefined;

    let effectiveRecordCallbackUrl = appConfig.plivo.recordCallbackUrl;
    if (!effectiveRecordCallbackUrl || effectiveRecordCallbackUrl.includes('localhost')) {
      effectiveRecordCallbackUrl = reqBaseUrl ? `${reqBaseUrl}/api/plivo/webhook/record` : appConfig.plivo.recordCallbackUrl;
    }

    const baseFromRecord = effectiveRecordCallbackUrl
      ? effectiveRecordCallbackUrl.replace(/\/api\/plivo\/webhook\/record.*$/, '')
      : '';
    const effectiveBase =
      baseFromRecord && !baseFromRecord.includes('localhost')
        ? baseFromRecord
        : reqBaseUrl || baseFromRecord || '';

    const apiPrefix = `${effectiveBase}/api/plivo`;
    return {
      streamUrl,
      myPlivoNumber,
      effectiveCallerId,
      effectiveRecordCallbackUrl,
      dialActionUrl: `${apiPrefix}/dial-action`,
      mpcEventsUrl: `${apiPrefix}/mpc-events`,
      mpcParticipantStatusUrl: `${apiPrefix}/mpc-participant-status`,
      mpcExitActionUrl: `${apiPrefix}/mpc-exit-action`,
    };
  }

  private buildCallRecordCallbackUrl(baseUrl: string | undefined, callUuid: string): string {
    if (!baseUrl) return '';
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}parentCallUuid=${encodeURIComponent(callUuid)}`;
  }

  private escapeXml(val: string): string {
    return val
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private buildTaggedStreamUrl(
    baseStreamUrl: string | undefined,
    params: { parentCallUuid: string; speaker: StreamSpeakerRole; speakerName?: string; userId?: string },
  ): string {
    if (!baseStreamUrl) return '';
    const sep = baseStreamUrl.includes('?') ? '&' : '?';
    const qs = new URLSearchParams({
      parentCallUuid: params.parentCallUuid,
      speaker: params.speaker,
      ...(params.speakerName ? { speakerName: params.speakerName } : {}),
      ...(params.userId ? { userId: params.userId } : {}),
    }).toString();
    return `${baseStreamUrl}${sep}${qs}`;
  }

  private attachParticipantInboundStream(
    parentCallUuid: string,
    legCallUuid: string | undefined,
    speaker: StreamSpeakerRole,
    speakerName: string | undefined,
    userId: string | undefined,
    req: Request,
  ): void {
    if (!parentCallUuid || !legCallUuid || !this.plivoService.markLegStreamAttached(legCallUuid)) {
      return;
    }
    this.plivoService.registerLegSpeaker(legCallUuid, {
      parentCallUuid,
      speaker,
      speakerName,
      userId,
    });
    const { streamUrl } = this.resolveCallbackUrls(req);
    if (!streamUrl) return;
    const taggedUrl = this.buildTaggedStreamUrl(streamUrl, {
      parentCallUuid,
      speaker,
      speakerName,
      userId,
    });
    const extraHeaders = [
      `parentCallUuid=${parentCallUuid}`,
      `speaker=${speaker}`,
      ...(userId ? [`userId=${userId}`] : []),
    ].join(',');
    (this.client.calls as any)
      .stream(legCallUuid, taggedUrl, {
        audioTrack: 'inbound',
        contentType: 'audio/x-l16;rate=16000',
        extraHeaders,
      })
      .catch((sErr: any) => {
        console.warn(
          `⚠️ [PLIVO-CONTROLLER] Failed to attach inbound stream (${speaker}) to leg ${legCallUuid}:`,
          sErr?.message || sErr,
        );
      });
  }

  private formatPlivoError(err: any, fallback = 'Plivo API request failed'): string {
    const msg = typeof err?.message === 'string' ? err.message.trim() : '';
    if (msg) return msg;
    if (err?.status) {
      return `Plivo HTTP ${err.status}${err.statusText ? ` ${err.statusText}` : ''}`.trim();
    }
    return fallback;
  }

  private collectParticipantUserIds(callDoc?: Partial<CallDetails> | null): string[] {
    const ids = new Set<string>();
    if (!callDoc) return [];
    if (callDoc.agent?.userid) ids.add(callDoc.agent.userid.toString());
    if (callDoc.currentAgent?.userid) ids.add(callDoc.currentAgent.userid.toString());
    if (Array.isArray(callDoc.participants)) {
      for (const p of callDoc.participants) {
        if (p?.userId) ids.add(String(p.userId));
      }
    }
    return Array.from(ids);
  }

  private async emitCallParticipantsSnapshot(
    callUuid: string,
    eventDetail?: Record<string, any>,
    preloadedSnapshot?: Partial<CallDetails> | null
  ): Promise<void> {
    if (!callUuid) return;
    try {
      const live = preloadedSnapshot ?? (await this.callDetailsRepository.getLiveStatusByCallUuid(callUuid));
      if (!live) return;
      const recipients = this.collectParticipantUserIds(live);
      this.plivoService.emitCallEvent(
        callUuid,
        {
          type: 'participant_status_update',
          callId: callUuid,
          callUuid,
          status: live.status,
          participants: live.participants || [],
          pendingAction: live.pendingAction || null,
          currentAgent: live.currentAgent,
          eventDetail,
          timestamp: new Date().toISOString(),
        },
        recipients
      );
    } catch (err) {
      console.warn(`[PLIVO-CONTROLLER] Failed to emit participant snapshot for ${callUuid}:`, err);
    }
  }

  /**
   * Idempotently transitions a ringing secondary participant (supervisor / added agent / divert target)
   * to `'joined'` across concurrent browser, dial-status, and MPC webhooks without duplicating events.
   * Preserves `pendingAction` for `forward`/`divert` so `/mpc-events` `ParticipantJoin` completes the handover kick.
   */
  private async confirmSecondaryParticipantJoined(
    callUuid: string,
    callDoc: CallDetails,
    params: {
      userId: string;
      legCallUuid?: string;
      participantUuid?: string;
    }
  ): Promise<Partial<CallDetails> | null> {
    const { userId, legCallUuid, participantUuid } = params;
    const validLegUuid = legCallUuid && legCallUuid !== callUuid ? legCallUuid : undefined;
    if (validLegUuid) {
      this.plivoService.mapLegToParent(validLegUuid, callUuid);
    }
    this.plivoService.addCallParticipant(callUuid, userId);

    const activeEntry = callDoc.participants?.find(
      (p) => p.userId === userId && p.status !== 'left' && p.status !== 'failed'
    );
    const pending = callDoc.pendingAction;
    const pendingMatches = Boolean(pending && pending.targetUserId === userId);
    const isDeferredHandover = Boolean(
      pendingMatches && (pending?.type === 'forward' || pending?.type === 'divert')
    );

    const now = new Date();
    if (!activeEntry) {
      const targetUser = ObjectId.isValid(userId) ? await this.userRepository.findById(userId) : null;
      const targetName = pendingMatches && pending?.targetName ? pending.targetName : this.formatUserName(targetUser);
      const role =
        pendingMatches && pending?.targetRole
          ? pending.targetRole
          : targetUser?.role === 'supervisor'
            ? 'supervisor'
            : 'call_agent';
      const joinType = pendingMatches
        ? pending?.type === 'divert'
          ? 'diverted'
          : pending?.type === 'forward'
            ? 'warm_transfer'
            : pending?.type === 'barge_in'
              ? 'barge_in'
              : 'agent_added'
        : 'agent_added';

      const updatedLive = await this.callDetailsRepository.applyAtomicCallUpdate(callUuid, {
        upsertParticipant: {
          userId,
          name: targetName,
          email: targetUser?.email,
          role,
          joinType,
          ...(participantUuid ? { participantUuid } : {}),
          ...(validLegUuid ? { legCallUuid: validLegUuid } : {}),
          status: 'joined',
          joinedAt: now,
        },
        setFields: {
          status: 'connected',
          ...(role === 'supervisor' && !isDeferredHandover
            ? {
                supervisorJoined: true,
                wasEscalated: true,
                escalatedAt: callDoc.escalatedAt || now,
                escalatedTo: userId,
              }
            : {}),
          ...(pendingMatches && !isDeferredHandover ? { pendingAction: null } : {}),
        },
      });
      await this.emitCallParticipantsSnapshot(
        callUuid,
        {
          event: 'participant_joined',
          userId,
          name: targetName,
          role,
          joinType,
        },
        updatedLive
      );
      return updatedLive;
    }

    if (activeEntry.status === 'ringing') {
      const escalationSets: Partial<CallDetails> =
        activeEntry.role === 'supervisor' && !isDeferredHandover
          ? {
              supervisorJoined: true,
              wasEscalated: true,
              escalationType:
                callDoc.escalationType ||
                (activeEntry.joinType === 'barge_in' ? 'supervisor_barge_in' : 'add_supervisor'),
              escalatedAt: callDoc.escalatedAt || now,
              escalatedTo: userId,
            }
          : {};

      let timelineEvent: CallTimelineEvent | undefined;
      if (!isDeferredHandover) {
        if (activeEntry.role === 'supervisor') {
          const isBargeIn = pending?.type === 'barge_in' || activeEntry.joinType === 'barge_in';
          timelineEvent = {
            type: 'supervisor_joined',
            timestamp: now,
            actorUserId: userId,
            actorName: activeEntry.name,
            summary: isBargeIn
              ? `Supervisor ${activeEntry.name || ''} joined live call (Barge-In)`.trim()
              : `Supervisor ${activeEntry.name || ''} joined 3-way call`.trim(),
          };
        } else if (activeEntry.joinType === 'agent_added') {
          timelineEvent = {
            type: 'agent_added',
            timestamp: now,
            actorUserId: pending?.initiatedByUserId,
            actorName: pending?.initiatedByName,
            targetUserId: userId,
            targetName: activeEntry.name,
            summary: `Agent ${activeEntry.name || ''} joined 3-way call (added by ${pending?.initiatedByName || 'Supervisor'})`.trim(),
          };
        }
      }

      const updatedLive = await this.callDetailsRepository.applyAtomicCallUpdate(
        callUuid,
        {
          upsertParticipant: {
            ...activeEntry,
            ...(participantUuid ? { participantUuid } : {}),
            ...(validLegUuid ? { legCallUuid: validLegUuid } : {}),
            status: 'joined',
            joinedAt: activeEntry.joinedAt || now,
          },
          setFields: {
            status: 'connected',
            ...escalationSets,
            ...(pendingMatches && !isDeferredHandover ? { pendingAction: null } : {}),
          },
          ...(timelineEvent ? { timelineEvent } : {}),
        },
        { requireParticipantMatch: { userId, status: 'ringing' } }
      );

      if (updatedLive) {
        await this.emitCallParticipantsSnapshot(
          callUuid,
          {
            event: 'participant_joined',
            userId,
            name: activeEntry.name,
            role: activeEntry.role,
            joinType: activeEntry.joinType,
          },
          updatedLive
        );
        return updatedLive;
      }
    }

    // Already joined — persist any newly discovered leg/MPC identifiers without duplicating join events
    if (
      (participantUuid && activeEntry.participantUuid !== participantUuid) ||
      (validLegUuid && activeEntry.legCallUuid !== validLegUuid)
    ) {
      return await this.callDetailsRepository.applyAtomicCallUpdate(
        callUuid,
        {
          upsertParticipant: {
            ...activeEntry,
            ...(participantUuid ? { participantUuid } : {}),
            ...(validLegUuid ? { legCallUuid: validLegUuid } : {}),
            status: 'joined',
          },
        },
        { requireParticipantMatch: { userId, status: 'joined' } }
      );
    }

    return null;
  }

  private async resolveAndKickMpcParticipant(
    callDoc: Partial<CallDetails>,
    target: { userId?: string; participantUuid?: string; legCallUuid?: string },
    mpcName: string
  ): Promise<string | undefined> {
    let kickUuid = target.participantUuid;
    const entry = callDoc.participants?.find(
      (p) =>
        (target.userId && p.userId === target.userId && p.status !== 'left') ||
        (target.legCallUuid && p.legCallUuid === target.legCallUuid)
    );
    if (!kickUuid) {
      kickUuid = entry?.participantUuid;
    }
    const targetLegUuid = target.legCallUuid || entry?.legCallUuid;

    if (!kickUuid && mpcName) {
      try {
        const listRes: any = await (this.client.multiPartyCalls as any).listParticipants({ friendlyName: mpcName });
        const items = listRes?.objects || listRes || [];
        if (Array.isArray(items)) {
          const matchItem = items.find((it: any) => {
            const itCallUuid = it.callUuid || it.call_uuid;
            if (targetLegUuid && itCallUuid === targetLegUuid) return true;
            return false;
          }) || items.find((it: any) => {
            const roleStr = String(it.role || '').toLowerCase();
            if (roleStr === 'customer') return false;
            if (entry?.role === 'supervisor' && roleStr === 'supervisor') return true;
            if (entry?.role === 'call_agent' && roleStr === 'agent') return true;
            return false;
          });
          kickUuid = matchItem?.participantUuid || matchItem?.participant_uuid || matchItem?.memberId || matchItem?.member_id;
        }
      } catch (listErr) {
        console.warn(`[PLIVO-CONTROLLER] Could not list participants for kick on ${mpcName}:`, listErr);
      }
    }

    if (kickUuid && mpcName) {
      await (this.client.multiPartyCalls as any)
        .kickParticipant(kickUuid, { friendlyName: mpcName })
        .catch((kErr: any) => {
          const msg = String(kErr?.message || kErr || '').toLowerCase();
          if (
            msg.includes('already exited') ||
            msg.includes('not found') ||
            kErr?.status === 404
          ) {
            return;
          }
          console.warn(`[PLIVO-CONTROLLER] Kick participant ${kickUuid} warning:`, kErr?.message || kErr);
        });
    }
    return kickUuid;
  }

  private async stopMpcAndCleanup(
    callUuid: string,
    callDoc: Partial<CallDetails> | null,
    options: { reason: string; terminalStatus?: string }
  ): Promise<void> {
    const mpcName = callDoc?.mpcName || `mpc_${callUuid}`;
    const recipients = this.collectParticipantUserIds(callDoc);
    const activeParticipantIds = new Set<string>();

    if (callDoc?.participants) {
      for (const p of callDoc.participants) {
        if (p.userId && p.status !== 'left' && p.status !== 'failed') {
          activeParticipantIds.add(p.userId);
          this.plivoService.removeCallParticipant(callUuid, p.userId);
        }
      }
    }

    this.plivoService.markCallEnded(callUuid);

    const releaseAllVoiceUsers = async () => {
      try {
        const allVoiceUsers = await this.userRepository.findCallAgentsAndSupervisors();
        for (const u of allVoiceUsers) {
          if (u.currentCallUuid === callUuid && u._id) {
            activeParticipantIds.add(u._id.toString());
          }
        }
      } catch {
        // ignore sweep failure; participant list still freed below
      }
      await Promise.all(
        Array.from(activeParticipantIds).map((uid) =>
          this.userRepository.markAgentAsAvailableIfOnCall(uid, callUuid, true).catch(() => { })
        )
      );
    };

    const [, updatedDoc] = await Promise.all([
      (this.client.multiPartyCalls as any).stop({ friendlyName: mpcName }).catch(() => { }),
      this.callDetailsRepository
        .applyAtomicCallUpdate(callUuid, {
          markAllActiveLeft: true,
          setFields: {
            pendingAction: null,
            ...(options.terminalStatus ? { status: options.terminalStatus } : {}),
          },
          timelineEventIfMissingType: {
            type: 'call_ended',
            timestamp: new Date(),
            summary: `Call ended (${callDoc?.duration || 0}s)`,
          },
        })
        .catch(() => null),
      releaseAllVoiceUsers(),
    ]);

    const finalRecipients = Array.from(new Set([...recipients, ...this.collectParticipantUserIds(updatedDoc)]));
    this.plivoService.emitCallEvent(
      callUuid,
      {
        type: 'mpc_call_ended',
        callId: callUuid,
        callUuid,
        reason: options.reason,
        timestamp: new Date().toISOString(),
      },
      finalRecipients
    );
    broadcastToSupervisors('live_floor_update', { callUuid });
  }

  private async resolveSipEndpoint(user: IUser): Promise<string> {
    if (!user.agent || user.agent === 'not_available') {
      throw new BadRequestError(`User ${user.email} does not have an active SIP slot`);
    }
    const credentials = await this.agentAssignmentService.getAgentCredentials(user.agent);
    return credentials.username;
  }

  @Post('/answer')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle inbound call answer, outbound MPC redial, or supervisor MPC join from Plivo' })
  async answer(@Req() req: Request, @Res() res: Response): Promise<any> {
    let availableAgent: IUser | null = null;
    try {
      const {
        streamUrl,
        myPlivoNumber,
        effectiveCallerId,
        effectiveRecordCallbackUrl,
        mpcEventsUrl,
        mpcParticipantStatusUrl,
        mpcExitActionUrl,
      } = this.resolveCallbackUrls(req);

      const callUuid = req.body?.CallUUID || req.query?.CallUUID;
      const callerNumber = req.body?.From || req.query?.From || 'unknown';
      const headerCallType =
        req.body?.['X-PH-callType'] ||
        req.headers?.['x-ph-calltype'] ||
        req.query?.['X-PH-callType'];

      // --- Case 1: Supervisor 1-Click MPC Join from Live Team Monitor ---
      if (headerCallType === 'mpc_join') {
        const targetParentUuid =
          req.body?.['X-PH-parentCallUuid'] ||
          req.headers?.['x-ph-parentcalluuid'] ||
          req.query?.['X-PH-parentCallUuid'];
        const requestedMpcName =
          req.body?.['X-PH-mpcName'] ||
          req.headers?.['x-ph-mpcname'] ||
          req.query?.['X-PH-mpcName'] ||
          (targetParentUuid ? `mpc_${targetParentUuid}` : '');
        const supervisorId =
          req.body?.['X-PH-agentId'] ||
          req.headers?.['x-ph-agentid'] ||
          req.query?.['X-PH-agentId'];

        if (!requestedMpcName || !targetParentUuid) {
          res.set('Content-Type', 'text/xml');
          return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Speak>Invalid conference target.</Speak><Hangup /></Response>`);
        }

        let supUser: IUser | null = null;
        let parentCall: CallDetails | null = null;
        try {
          const [activeUsers, resolvedParent] = await Promise.all([
            this.userRepository.findActiveVoiceUsers(),
            this.callDetailsRepository.getByCallUuid(targetParentUuid),
          ]);
          parentCall = resolvedParent;
          if (supervisorId) {
            supUser = activeUsers.find((u: IUser) => u._id?.toString() === supervisorId || u.agent === supervisorId) || null;
          }
          if (!supUser && typeof callerNumber === 'string' && callerNumber.startsWith('sip:')) {
            const sipUser = callerNumber.replace(/^sip:/, '').split('@')[0];
            const allCreds = await this.plivoCredentialsRepository.getAllAgentCredentials();
            const matchedCred = allCreds.find((c) => c.username === sipUser || c.agentNumber === sipUser);
            if (matchedCred) {
              supUser = activeUsers.find((u: IUser) => u.agent === matchedCred.agentNumber) || null;
            }
          }
        } catch (err) {
          console.warn('[PLIVO-CONTROLLER] Error identifying supervisor on mpc_join:', err);
        }

        if (!supUser || (supUser.role !== 'supervisor' && supUser.role !== 'admin') || !parentCall) {
          res.set('Content-Type', 'text/xml');
          return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Speak>Unauthorized or inactive call.</Speak><Hangup /></Response>`);
        }

        const supUid = supUser._id!.toString();
        const supName = this.formatUserName(supUser);
        const now = new Date();
        this.plivoService.addCallParticipant(targetParentUuid, supUid);
        this.plivoService.registerLegSpeaker(callUuid, {
          parentCallUuid: targetParentUuid,
          speaker: 'supervisor',
          speakerName: supName,
          userId: supUid,
        });
        this.plivoService.markLegStreamAttached(callUuid);

        await this.callDetailsRepository.applyAtomicCallUpdate(targetParentUuid, {
          upsertParticipant: {
            userId: supUid,
            name: supName,
            email: supUser.email,
            role: 'supervisor',
            joinType: 'barge_in',
            legCallUuid: callUuid,
            status: 'joined',
            joinedAt: now,
          },
          setFields: {
            supervisorJoined: true,
            wasEscalated: true,
            escalationType: parentCall.escalationType || 'supervisor_barge_in',
            escalatedAt: parentCall.escalatedAt || now,
            escalatedTo: supUid,
          },
          timelineEvent: {
            type: 'supervisor_joined',
            timestamp: now,
            actorUserId: supUid,
            actorName: supName,
            summary: `Supervisor ${supName} joined live call (Barge-In)`,
          },
        });

        broadcastToSupervisors('participant_changed', { callUuid: targetParentUuid, userId: supUid, action: 'supervisor_joined' });

        const supStreamUrl = this.escapeXml(
          this.buildTaggedStreamUrl(streamUrl, {
            parentCallUuid: targetParentUuid,
            speaker: 'supervisor',
            speakerName: supName,
            userId: supUid,
          })
        );
        const joinXml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  ${supStreamUrl ? `<Stream contentType="audio/x-l16;rate=16000" noiseCancellation="true" audioTrack="inbound" noiseCancellationLevel="85" extraHeaders="parentCallUuid=${targetParentUuid},speaker=supervisor,userId=${supUid}">${supStreamUrl}</Stream>` : ''}
  <MultiPartyCall role="Supervisor" coachMode="false" stayAlone="false" endMpcOnExit="false" startMpcOnEnter="false" enterSound="none" exitSound="none" statusCallbackUrl="${mpcEventsUrl}" statusCallbackMethod="POST" statusCallbackEvents="mpc-state-changes,participant-state-changes,add-participant-api-events" onExitActionUrl="${mpcExitActionUrl}" onExitActionMethod="POST">${requestedMpcName}</MultiPartyCall>
</Response>`;
        res.set('Content-Type', 'text/xml');
        return res.send(joinXml);
      }

      // --- Case 2: Outbound Redial initiated by Agent / Supervisor WebRTC Softphone ---
      const isOutbound =
        (typeof callerNumber === 'string' && callerNumber.startsWith('sip:')) ||
        headerCallType === 'outbound' ||
        Boolean(req.body?.['X-PH-destination'] || req.headers?.['x-ph-destination'] || req.query?.['X-PH-destination']);

      if (isOutbound) {
        console.log(`📞 [PLIVO-CONTROLLER] Outbound MPC redial detected: CallUUID=${callUuid}, From=${callerNumber}`);

        const rawDest =
          req.body?.['X-PH-destination'] ||
          req.headers?.['x-ph-destination'] ||
          req.query?.['X-PH-destination'] ||
          req.body?.To ||
          req.query?.To;

        const agentIdentifier =
          req.body?.['X-PH-agentId'] ||
          req.headers?.['x-ph-agentid'] ||
          req.query?.['X-PH-agentId'];

        let destination = String(rawDest || '').trim();
        if (destination) {
          destination = destination.replace(/[^\d+]/g, '');
          if (!destination.startsWith('+')) {
            if (destination.startsWith('91') && destination.length === 12) {
              destination = '+' + destination;
            } else if (destination.length === 10) {
              destination = '+91' + destination;
            } else if (destination.startsWith('0') && destination.length === 11) {
              destination = '+91' + destination.substring(1);
            } else {
              destination = '+' + destination;
            }
          }
        }

        if (!destination || destination.length < 10) {
          const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Speak voice="MAN" language="en-US">Invalid destination number.</Speak>
  <Hangup />
</Response>`;
          res.set('Content-Type', 'text/xml');
          return res.send(xml);
        }

        let agentUser: IUser | null = null;
        try {
          const activeAgents = await this.userRepository.findActiveVoiceUsers();
          if (agentIdentifier) {
            agentUser = activeAgents.find((a: IUser) => a.agent === agentIdentifier || a._id?.toString() === agentIdentifier) || null;
          }
          if (!agentUser && typeof callerNumber === 'string' && callerNumber.startsWith('sip:')) {
            const sipUser = callerNumber.replace(/^sip:/, '').split('@')[0];
            const allCreds = await this.plivoCredentialsRepository.getAllAgentCredentials();
            const matchedCred = allCreds.find((c) => c.username === sipUser || c.agentNumber === sipUser);
            if (matchedCred) {
              agentUser = activeAgents.find((a: IUser) => a.agent === matchedCred.agentNumber) || null;
            }
          }
        } catch (findErr) {
          console.warn(`⚠️ [PLIVO-CONTROLLER] Error identifying agent for outbound call ${callUuid}:`, findErr);
        }

        if (!agentUser) {
          logger.warn({
            stage: 'CALL_ROUTING',
            callUuid,
            callerNumber: maskPhone(callerNumber),
            destination: maskPhone(destination),
            message: `Refusing outbound call ${callUuid} because no agent/supervisor could be verified`,
          });
          res.set('Content-Type', 'text/xml');
          return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Speak voice="MAN" language="en-US">Agent identity could not be verified for outbound call.</Speak><Hangup /></Response>`);
        }

        const mpcName = `mpc_${callUuid}`;
        const agentIdStr = agentUser._id!.toString();
        const agentName = this.formatUserName(agentUser);
        const agentRole = agentUser.role === 'supervisor' ? 'supervisor' : 'call_agent';

        availableAgent = agentUser;
        await this.agentAssignmentService.markAgentAsBusy(agentIdStr, callUuid, destination);

        this.plivoService.registerCall(callUuid, {
          from: effectiveCallerId,
          to: destination,
          agentUserId: agentIdStr,
          agentNumber: agentUser.agent,
          direction: 'outbound',
          streamOnCustomerLeg: true,
          startTime: new Date(),
        });

        try {
          const agentObjId = new ObjectId(agentIdStr);
          const now = new Date();
          await this.callDetailsRepository.create({
            callUuid,
            mpcName,
            from: effectiveCallerId,
            to: destination,
            direction: 'outbound',
            status: 'ringing',
            duration: 0,
            caller: { transcript: '', translation: '', detectedLanguage: 'unknown' },
            agent: {
              userid: agentObjId,
              username: agentName,
              email: agentUser.email,
              transcript: '',
              translation: '',
              detectedLanguage: 'unknown',
            },
            currentAgent: {
              userid: agentObjId,
              username: agentName,
              email: agentUser.email,
              transcript: '',
              translation: '',
              detectedLanguage: 'unknown',
            },
            participants: [
              {
                userId: agentIdStr,
                name: agentName,
                email: agentUser.email,
                role: agentRole,
                joinType: 'initial',
                legCallUuid: callUuid,
                status: 'joined',
                joinedAt: now,
              },
            ],
            timelineEvents: [
              {
                type: 'call_started',
                timestamp: now,
                summary: `Outbound call initiated to ${maskPhone(destination)}`,
              },
              {
                type: 'agent_assigned',
                timestamp: now,
                actorUserId: agentIdStr,
                actorName: agentName,
                summary: `Initiated by ${agentName} (${agentRole})`,
              },
            ],
            createdAt: now,
            updatedAt: now,
          });
        } catch (dbErr: any) {
          logger.error({
            stage: 'CALL_PERSISTENCE',
            callUuid,
            agentUserId: agentIdStr,
            message: `Failed to create call_details at T=0s for outbound call ${callUuid}: ${dbErr.message}`,
            error: dbErr.message,
          });
        }

        broadcastToSupervisors('call_started', { callUuid, direction: 'outbound', agentUserId: agentIdStr });

        // Dial the Farmer into the MPC asynchronously after returning Agent's MPC XML
        const customerCallbackUrl = `${mpcParticipantStatusUrl}?parentCallUuid=${encodeURIComponent(callUuid)}&participantRole=customer&targetUserId=${encodeURIComponent(agentIdStr)}&isInitial=true`;
        setImmediate(async () => {
          try {
            await (this.client.multiPartyCalls as any).addParticipant('customer', {
              friendlyName: mpcName,
              from: effectiveCallerId,
              to: destination,
              ringTimeout: 60,
              callStatusCallbackUrl: customerCallbackUrl,
              callStatusCallbackMethod: 'POST',
              statusCallbackUrl: mpcEventsUrl,
              statusCallbackMethod: 'POST',
              statusCallbackEvents: 'mpc-state-changes,participant-state-changes,add-participant-api-events',
              startMpcOnEnter: 'true',
              endMpcOnExit: 'true',
              enterSound: 'none',
              exitSound: 'none',
            });
          } catch (mpcErr: any) {
            const errReason = this.formatPlivoError(mpcErr);
            logger.error({
              stage: 'CALL_ROUTING',
              callUuid,
              agentUserId: agentIdStr,
              message: `Failed to add customer ${maskPhone(destination)} to outbound MPC ${mpcName}: ${errReason}`,
              error: errReason,
            });
            await this.userRepository.markAgentAsAvailableIfOnCall(agentIdStr, callUuid, false);
            await this.callDetailsRepository.updateCallDetails(callUuid, { status: 'failed', duration: 0 }).catch(() => { });
            await (this.client.multiPartyCalls as any).stop({ friendlyName: mpcName }).catch(() => { });
            this.plivoService.emitCallEvent(
              callUuid,
              { type: 'mpc_call_ended', callId: callUuid, callUuid, reason: 'outbound_dial_failed', timestamp: new Date().toISOString() },
              [agentIdStr]
            );
            broadcastToSupervisors('live_floor_update', { callUuid });
          }
        });

        const scopedRecordCallbackUrl = this.buildCallRecordCallbackUrl(effectiveRecordCallbackUrl, callUuid);
        const outboundSpeaker: StreamSpeakerRole = agentRole === 'supervisor' ? 'supervisor' : 'agent';
        this.plivoService.registerLegSpeaker(callUuid, {
          parentCallUuid: callUuid,
          speaker: outboundSpeaker,
          speakerName: agentName,
          userId: agentIdStr,
        });
        this.plivoService.markLegStreamAttached(callUuid);
        const outboundAgentStreamUrl = this.escapeXml(
          this.buildTaggedStreamUrl(streamUrl, {
            parentCallUuid: callUuid,
            speaker: outboundSpeaker,
            speakerName: agentName,
            userId: agentIdStr,
          })
        );
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  ${outboundAgentStreamUrl ? `<Stream contentType="audio/x-l16;rate=16000" noiseCancellation="true" audioTrack="inbound" noiseCancellationLevel="85" extraHeaders="parentCallUuid=${callUuid},speaker=${outboundSpeaker},userId=${agentIdStr}">${outboundAgentStreamUrl}</Stream>` : ''}
  <MultiPartyCall role="Agent" stayAlone="false" endMpcOnExit="false" startMpcOnEnter="true" record="true" recordFileFormat="mp3" recordMinMemberCount="1" recordCoachVoice="true" recordingCallbackUrl="${scopedRecordCallbackUrl}" recordingCallbackMethod="POST" statusCallbackUrl="${mpcEventsUrl}" statusCallbackMethod="POST" statusCallbackEvents="mpc-state-changes,participant-state-changes,add-participant-api-events" enterSound="none" exitSound="none" onExitActionUrl="${mpcExitActionUrl}" onExitActionMethod="POST">${mpcName}</MultiPartyCall>
</Response>`;

        res.set('Content-Type', 'text/xml');
        return res.send(xml);
      }

      // --- Case 3: Inbound Farmer Call -> Tier-1 call_agent / Tier-2 supervisor fallback ---
      availableAgent = await this.agentAssignmentService.findAndMarkAvailableAgent(callUuid, callerNumber);

      let endpointUser = '';
      let fallbackMessage = 'All agents are busy. Please call back later.';
      const welcomeMessage = 'Thank you for calling ACC, we will connect you with a specialist shortly. Please stay on the line.';

      if (availableAgent && availableAgent.agent) {
        const agentNumber = availableAgent.agent;
        const agentIdStr = availableAgent._id!.toString();
        const agentName = this.formatUserName(availableAgent);
        const agentRole = availableAgent.role === 'supervisor' ? 'supervisor' : 'call_agent';
        const mpcName = `mpc_${callUuid}`;

        this.plivoService.registerCall(callUuid, {
          from: callerNumber,
          to: myPlivoNumber,
          agentUserId: agentIdStr,
          agentNumber: agentNumber,
          direction: 'inbound',
          streamOnCustomerLeg: true,
          startTime: new Date(),
        });

        const agentObjId = new ObjectId(agentIdStr);
        const now = new Date();
        const [credentials] = await Promise.all([
          this.agentAssignmentService.getAgentCredentials(agentNumber),
          this.callDetailsRepository
            .create({
              callUuid,
              mpcName,
              customerLegUuid: callUuid,
              from: callerNumber,
              to: myPlivoNumber,
              direction: 'inbound',
              status: 'ringing',
              duration: 0,
              caller: { transcript: '', translation: '', detectedLanguage: 'unknown' },
              agent: {
                userid: agentObjId,
                username: agentName,
                email: availableAgent.email,
                transcript: '',
                translation: '',
                detectedLanguage: 'unknown',
              },
              currentAgent: {
                userid: agentObjId,
                username: agentName,
                email: availableAgent.email,
                transcript: '',
                translation: '',
                detectedLanguage: 'unknown',
              },
              participants: [
                {
                  userId: agentIdStr,
                  name: agentName,
                  email: availableAgent.email,
                  role: agentRole,
                  joinType: 'initial',
                  status: 'ringing',
                },
              ],
              timelineEvents: [
                {
                  type: 'call_started',
                  timestamp: now,
                  summary: `Inbound call received from ${maskPhone(callerNumber)}`,
                },
                {
                  type: 'agent_assigned',
                  timestamp: now,
                  actorUserId: agentIdStr,
                  actorName: agentName,
                  summary: `Routed to ${agentName} (${agentRole === 'supervisor' ? 'Supervisor Fallback' : 'Call Agent'})`,
                },
              ],
              createdAt: now,
              updatedAt: now,
            })
            .catch((dbErr: any) => {
              logger.error({
                stage: 'CALL_PERSISTENCE',
                callUuid,
                agentUserId: agentIdStr,
                agentNumber,
                message: `Failed to create call_details at T=0s for inbound call ${callUuid}: ${dbErr.message}`,
                error: dbErr.message,
              });
            }),
        ]);
        endpointUser = credentials.username;

        const isAgentNetworkWeak = availableAgent?.networkQuality === 'weak';
        const dialTimeout = isAgentNetworkWeak ? 20 : 60;

        sendSseAlertToAgent(agentIdStr, {
          type: 'call_incoming_attempt',
          callUuid,
          callerNumber,
          timestamp: new Date().toISOString(),
        });
        broadcastToSupervisors('call_started', { callUuid, direction: 'inbound', agentUserId: agentIdStr });

        // Dial assigned agent/supervisor SIP into the MPC asynchronously
        const agentStatusUrl = `${mpcParticipantStatusUrl}?parentCallUuid=${encodeURIComponent(callUuid)}&participantRole=agent&targetUserId=${encodeURIComponent(agentIdStr)}&isInitial=true`;
        setImmediate(async () => {
          try {
            await (this.client.multiPartyCalls as any).addParticipant('agent', {
              friendlyName: mpcName,
              from: callerNumber && !String(callerNumber).startsWith('sip:') ? callerNumber : effectiveCallerId,
              to: endpointUser,
              ringTimeout: dialTimeout,
              sipHeaders: `parentCallUuid=${callUuid}`,
              callStatusCallbackUrl: agentStatusUrl,
              callStatusCallbackMethod: 'POST',
              statusCallbackUrl: mpcEventsUrl,
              statusCallbackMethod: 'POST',
              statusCallbackEvents: 'mpc-state-changes,participant-state-changes,add-participant-api-events',
              startMpcOnEnter: 'true',
              endMpcOnExit: 'false',
              enterSound: 'none',
              exitSound: 'none',
            });
          } catch (mpcErr: any) {
            const errReason = this.formatPlivoError(mpcErr, 'Endpoint Unreachable');
            logger.error({
              stage: 'CALL_ROUTING',
              callUuid,
              agentUserId: agentIdStr,
              message: `Failed to add initial agent ${agentNumber} to MPC ${mpcName}: ${errReason}`,
              error: errReason,
            });
            await this.userRepository.markAgentAsAvailableIfOnCall(agentIdStr, callUuid, false);
            await this.callDetailsRepository.updateCallDetails(callUuid, { status: 'failed', duration: 0 }).catch(() => { });
            const alertData = {
              callUuid,
              callerNumber,
              reason: errReason,
              timestamp: new Date().toISOString(),
            };
            sendSseAlertToAgent(agentIdStr, { type: 'call_delivery_failed', ...alertData });
            this.plivoService.addAgentAlert(agentIdStr, alertData);
            await (this.client.multiPartyCalls as any).stop({ friendlyName: mpcName }).catch(() => { });
            broadcastToSupervisors('live_floor_update', { callUuid });
          }
        });

        const scopedRecordCallbackUrl = this.buildCallRecordCallbackUrl(effectiveRecordCallbackUrl, callUuid);
        this.plivoService.registerLegSpeaker(callUuid, {
          parentCallUuid: callUuid,
          speaker: 'caller',
        });
        this.plivoService.markLegStreamAttached(callUuid);
        const callerStreamUrl = this.escapeXml(
          this.buildTaggedStreamUrl(streamUrl, {
            parentCallUuid: callUuid,
            speaker: 'caller',
          })
        );
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Stream contentType="audio/x-l16;rate=16000" noiseCancellation="true" audioTrack="inbound" noiseCancellationLevel="85" extraHeaders="parentCallUuid=${callUuid},speaker=caller">${callerStreamUrl}</Stream>
  <Speak voice="MAN" language="en-US">${welcomeMessage}</Speak>
  <MultiPartyCall role="Customer" stayAlone="true" endMpcOnExit="true" startMpcOnEnter="true" record="true" recordFileFormat="mp3" recordMinMemberCount="1" recordCoachVoice="true" recordingCallbackUrl="${scopedRecordCallbackUrl}" recordingCallbackMethod="POST" statusCallbackUrl="${mpcEventsUrl}" statusCallbackMethod="POST" statusCallbackEvents="mpc-state-changes,participant-state-changes,add-participant-api-events" enterSound="none" exitSound="none" onExitActionUrl="${mpcExitActionUrl}" onExitActionMethod="POST">${mpcName}</MultiPartyCall>
  <Speak voice="MAN" language="en-US">Thank you for calling Annam Call Centre</Speak>
  <Wait length="2" />
  <Hangup />
</Response>`;

        res.set('Content-Type', 'text/xml');
        return res.send(xml);
      } else {
        logger.warn({
          stage: 'CALL_ROUTING',
          callUuid,
          callerNumber: maskPhone(callerNumber),
          message: `No available agents or fallback supervisors for call ${callUuid}`,
          status: 'all_agents_busy',
        });
        this.plivoService.registerCall(callUuid, {
          from: callerNumber,
          to: myPlivoNumber,
          direction: 'inbound',
          startTime: new Date(),
        });

        try {
          await this.callDetailsRepository.create({
            callUuid,
            from: callerNumber,
            to: myPlivoNumber,
            direction: 'inbound',
            status: 'failed',
            duration: 0,
            caller: { transcript: '', translation: '', detectedLanguage: 'unknown' },
            agent: { transcript: '', translation: '', detectedLanguage: 'unknown' },
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        } catch (dbErr) {
          console.warn(`⚠️ [PLIVO-CONTROLLER] Failed to persist unassigned failed call ${callUuid}:`, dbErr);
        }

        res.set('Content-Type', 'text/xml');
        return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Speak>${fallbackMessage}</Speak><Hangup /></Response>`);
      }
    } catch (error: any) {
      logger.error({
        stage: 'CALL_ROUTING',
        callUuid: req.body?.CallUUID || req.query?.CallUUID,
        callerNumber: maskPhone(req.body?.From || req.query?.From),
        agentUserId: availableAgent?._id?.toString(),
        agentNumber: availableAgent?.agent,
        message: `Error in answer endpoint: ${error.message}`,
        error: error.message,
        stack: error.stack,
      });
      if (availableAgent) {
        try {
          await this.userRepository.markAgentAsAvailableIfOnCall(availableAgent._id!.toString(), req.body?.CallUUID || req.query?.CallUUID, false);
        } catch (releaseError: any) {
          logger.error({
            stage: 'AGENT_LIFECYCLE',
            callUuid: req.body?.CallUUID || req.query?.CallUUID,
            agentUserId: availableAgent._id!.toString(),
            message: `Failed to release agent ${availableAgent._id} after error: ${releaseError.message}`,
            error: releaseError.message,
          });
        }
      }
      res.set('Content-Type', 'text/plain');
      return res.status(500).send('Internal Server Error');
    }
  }

  @Post('/webhook/record')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle Plivo recording completed webhook callback' })
  async handleRecordWebhook(@Req() req: Request, @Res() res: Response): Promise<any> {
    try {
      const body = req.body || {};
      const query = req.query || {};

      const recordingId =
        body.RecordingUUID ||
        body.RecordingID ||
        query.RecordingUUID ||
        query.RecordingID ||
        body.recording_uuid ||
        body.recording_id;
      const mpcNameRaw = String(
        body.MPCName ||
        body.MpcName ||
        body.FriendlyName ||
        query.MPCName ||
        query.MpcName ||
        query.FriendlyName ||
        body.mpc_name ||
        ''
      );
      const callUuidFromMpc = mpcNameRaw.startsWith('mpc_') ? mpcNameRaw.replace(/^mpc_/, '') : '';
      const rawCallUuid =
        query.parentCallUuid ||
        body.parentCallUuid ||
        callUuidFromMpc ||
        body.CallUUID ||
        query.CallUUID ||
        body.call_uuid;
      const callUuid = rawCallUuid ? this.plivoService.resolveParentCallUuid(String(rawCallUuid)) : '';
      const recordUrl =
        body.RecordingURL ||
        body.RecordUrl ||
        body.RecordingUrl ||
        query.RecordingURL ||
        query.RecordUrl ||
        query.RecordingUrl ||
        body.recording_url;
      const recordingDuration = body.RecordingDuration ?? query.RecordingDuration ?? body.recording_duration;
      const recordingDurationMs = body.RecordingDurationMs ?? query.RecordingDurationMs ?? body.recording_duration_ms;
      const recordingFormat = body.RecordingFormat || query.RecordingFormat || body.recording_format || 'mp3';
      const recordingType = body.RecordingType || query.RecordingType || body.recording_type || (mpcNameRaw ? 'conference' : 'normal');
      const eventName = String(body.EventName || query.EventName || body.Event || body.event_name || '').trim();
      const evLower = eventName.toLowerCase();
      const recordingEndTime = body.RecordingEndTime || query.RecordingEndTime || body.recording_end_time;

      console.log(`🎙️ [PLIVO-CONTROLLER] Received recording webhook: CallUUID=${callUuid}, RecordingID=${recordingId}, Event=${eventName || 'none'}, Duration=${recordingDuration}s`);

      if (evLower === 'mpcrecordingfailed') {
        console.warn(`⚠️ [PLIVO-CONTROLLER] Plivo reported MPC recording failure for ${callUuid} (RecordingID=${recordingId})`);
        return res.status(200).send('OK: recording failure noted');
      }

      if (!callUuid || !recordUrl) {
        console.warn('⚠️ [PLIVO-CONTROLLER] Missing CallUUID or RecordUrl in record webhook payload:', body);
        return res.status(200).send('Ignored: missing fields');
      }

      // Skip intermediate recording-start/pause/resume callbacks and incomplete payloads while the call is still live.
      // Plivo records during the call and fires a final completion webhook with duration/end time after hangup.
      const isIntermediateEvent =
        evLower === 'mpcrecordinginitiated' ||
        evLower === 'mpcrecordingpaused' ||
        evLower === 'mpcrecordingresumed';
      const hasCompletionDuration =
        (recordingDuration !== undefined && recordingDuration !== '') ||
        (recordingDurationMs !== undefined && recordingDurationMs !== '');
      const isCompletedMpcEvent = evLower === 'mpcrecordingcompleted';

      if (isIntermediateEvent || (!isCompletedMpcEvent && !hasCompletionDuration && !recordingEndTime)) {
        console.log(
          `⏭️ [PLIVO-CONTROLLER] Skipping non-completed recording webhook for ${callUuid} (Event=${eventName || 'none'}, Duration=${recordingDuration}s); will download after call completes.`
        );
        return res.status(200).send('OK: awaiting completed recording');
      }

      // Respond 200 OK immediately to Plivo so webhook does not timeout
      res.status(200).send('OK');

      // Process streaming upload to GCS / Storage Emulator asynchronously
      (async () => {
        try {
          // If media streams are still closing right after hangup, wait briefly for stream teardown
          if (this.plivoService.isCallActive(callUuid)) {
            console.log(`⏳ [PLIVO-CONTROLLER] Completed recording webhook arrived for ${callUuid}, waiting briefly for streams to finalize...`);
            const maxWaitCallEndMs = 15000; // max 15s
            const startWait = Date.now();
            while (this.plivoService.isCallActive(callUuid) && (Date.now() - startWait) < maxWaitCallEndMs) {
              await new Promise((r) => setTimeout(r, 1000));
            }
            console.log(`📞 [PLIVO-CONTROLLER] Call ${callUuid} ready for download pipeline.`);
          }

          const now = new Date();
          const year = now.getFullYear();
          const month = String(now.getMonth() + 1).padStart(2, '0');
          const prefix = appConfig.storage?.recordingsPathPrefix || 'call-recordings';
          const ext = recordingFormat.toLowerCase().includes('wav') ? 'wav' : 'mp3';
          const destinationPath = `${prefix}/${year}/${month}/${callUuid}_${recordingId || Date.now()}.${ext}`;

          const auth = appConfig.plivo.authId && appConfig.plivo.authToken ? {
            user: appConfig.plivo.authId,
            pass: appConfig.plivo.authToken,
          } : undefined;

          const resolveFreshUrl = async (): Promise<string | null> => {
            if (recordingId && this.client?.recordings) {
              try {
                const plivoRec = await this.client.recordings.get(recordingId);
                if (plivoRec?.recordingUrl) {
                  return plivoRec.recordingUrl;
                }
              } catch (recApiErr: any) {
                // Plivo API will return 404 until transcoding finishes
              }
            }
            return null;
          };

          const uploadResult = await this.storageService.uploadStreamFromUrl(
            recordUrl,
            destinationPath,
            auth,
            ext === 'wav' ? 'audio/wav' : 'audio/mpeg',
            resolveFreshUrl
          );

          const recordingItem: CallRecording = {
            recordingId: recordingId || `rec_${Date.now()}`,
            storagePath: uploadResult.storagePath,
            storageBucket: appConfig.storage.bucket || appConfig.firebase.storageBucket,
            duration: Math.round(Number(recordingDuration) || 0),
            durationMs: Number(recordingDurationMs) || (recordingDuration ? Number(recordingDuration) * 1000 : undefined),
            format: ext as 'mp3' | 'wav',
            status: 'completed',
            sizeBytes: uploadResult.size,
            plivoRecordUrl: recordUrl,
            plivoDeleted: false,
            plivoDeletedAt: null,
            type: recordingType as 'normal' | 'conference',
            createdAt: now,
            updatedAt: now,
          };

          await this.callDetailsRepository.addRecordingToCall(callUuid, recordingItem);
          console.log(`✅ [PLIVO-CONTROLLER] Successfully stored recording for call ${callUuid} in MongoDB & Storage.`);
        } catch (uploadError: any) {
          logger.error({
            stage: 'CALL_RECORDING',
            callUuid,
            recordingId,
            message: `Failed to stream recording for ${callUuid} to storage: ${uploadError.message}`,
            error: uploadError.message,
            stack: uploadError.stack,
          });
          try {
            const existingCall = await this.callDetailsRepository.getByCallUuid(callUuid).catch(() => null);
            if (existingCall?.recording?.status === 'completed' && existingCall.recording.storagePath) {
              return;
            }
            const failedItem: CallRecording = {
              recordingId: recordingId || `rec_${Date.now()}`,
              storagePath: '',
              storageBucket: appConfig.storage.bucket || appConfig.firebase.storageBucket,
              duration: Math.round(Number(recordingDuration) || 0),
              format: 'mp3',
              status: 'failed',
              plivoRecordUrl: recordUrl,
              plivoDeleted: false,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            await this.callDetailsRepository.addRecordingToCall(callUuid, failedItem);
          } catch (e) {
            // ignore
          }
        }
      })();

      return res;
    } catch (error: any) {
      logger.error({
        stage: 'CALL_RECORDING',
        callUuid: req.body?.CallUUID || req.query?.CallUUID,
        message: `Error in record webhook handler: ${error.message}`,
        error: error.message,
        stack: error.stack,
      });
      if (!res.headersSent) {
        return res.status(500).send('Internal Server Error');
      }
      return res;
    }
  }

  @Get('/recordings/:callUuid/url')
  @Authorized()
  @HttpCode(200)
  @OpenAPI({ summary: 'Get signed playback URL for a call recording' })
  async getRecordingPlaybackUrl(
    @Param('callUuid') callUuid: string,
    @QueryParam('download') isDownload: boolean,
    @CurrentUser() currentUser: IUser
  ) {
    try {
      const callDetails = await this.callDetailsRepository.getByCallUuid(callUuid);
      if (!callDetails) {
        throw new BadRequestError(`Call details not found for UUID: ${callUuid}`);
      }

      // Authorization check: User must be admin, moderator, supervisor, or the agent who handled the call
      if (
        currentUser.role !== 'admin' &&
        currentUser.role !== 'supervisor' &&
        callDetails.agent?.userid?.toString() !== currentUser._id?.toString() &&
        !callDetails.participants?.some((p) => p.userId === currentUser._id?.toString())
      ) {
        throw new ForbiddenError('As you did not attend this call, you will not be able to access this recording');
      }

      const recording = callDetails.recording;

      if (!recording || recording.status !== 'completed' || !recording.storagePath) {
        return {
          callUuid,
          hasRecording: false,
          message: 'No completed recording available for this call',
          recording: recording || null,
        };
      }

      const ext = recording.format || 'mp3';
      const downloadFilename = isDownload ? `call_${callUuid}.${ext}` : undefined;
      const signedUrl = await this.storageService.getSignedPlaybackUrl(recording.storagePath, 15, downloadFilename);

      return {
        callUuid,
        hasRecording: true,
        url: signedUrl,
        recordingId: recording.recordingId,
        duration: recording.duration,
        format: recording.format,
        status: recording.status,
        recording,
      };
    } catch (error: any) {
      console.error(`❌ [PLIVO-CONTROLLER] Error generating recording URL for ${callUuid}:`, error);
      if (error instanceof BadRequestError || error instanceof ForbiddenError) {
        throw error;
      }
      throw new InternalServerError('Failed to generate recording playback URL');
    }
  }

  /* Commented out local recordings endpoint (audio recordings are streamed via Firebase Storage Emulator / GCS Signed URLs):
  @Get('/recordings/local')
  @OpenAPI({ summary: 'Stream local audio recording file' })
  async streamLocalRecording(
    @QueryParam('path') queryPath: string,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<void> {
    try {
      const fs = await import('fs');
      const path = await import('path');

      const rawPath = queryPath || (req.query?.path as string) || '';
      const cleanPath = decodeURIComponent(rawPath).replace(/^(\/|\\)+/, '');
      const localFilePath = path.join(process.cwd(), 'uploads', cleanPath);

      if (!cleanPath || !fs.existsSync(localFilePath)) {
        res.status(404).send('Audio recording file not found');
        return;
      }

      const stat = fs.statSync(localFilePath);
      const fileSize = stat.size;
      const range = req.headers.range;

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunksize = end - start + 1;
        const fileStream = fs.createReadStream(localFilePath, { start, end });
        const head = {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': 'audio/mpeg',
        };
        res.writeHead(206, head);
        fileStream.pipe(res);
      } else {
        const head = {
          'Content-Length': fileSize,
          'Content-Type': 'audio/mpeg',
          'Accept-Ranges': 'bytes',
        };
        res.writeHead(200, head);
        fs.createReadStream(localFilePath).pipe(res);
      }
    } catch (err: any) {
      console.error('Error streaming local recording:', err);
      res.status(500).send('Error streaming recording');
    }
  }
  */






  @Post('/call-answered')
  @HttpCode(200)
  @OpenAPI({ summary: 'Save call answered state immediately when call connects in browser' })
  async handleBrowserCallAnswered(
    @Body() body: { callUuid: string; phoneNumber?: string; direction?: string; agentUserId?: string },
    @CurrentUser() currentUser?: IUser
  ): Promise<any> {
    try {
      const { callUuid, phoneNumber, direction, agentUserId } = body;
      if (!callUuid) {
        return { success: false, message: 'callUuid is required' };
      }

      let effectiveCallUuid = callUuid;
      let existingCall = await this.callDetailsRepository.getByCallUuid(effectiveCallUuid);
      const isOutbound = direction === 'outbound' || existingCall?.direction === 'outbound';
      const isTestCall = callUuid.startsWith('testing_');

      // Resolve agent identifier with fallback to authenticated currentUser token
      const effectiveAgentId =
        agentUserId ||
        (currentUser?._id ? currentUser._id.toString() : (currentUser?.agent || undefined));

      // If call is inbound and no document exists for this UUID, check if it's an unmapped bridge leg.
      // Note: If callUuid is ALREADY registered as the parent call in PlivoService (normal path),
      // skip findParentCallUuid completely to guarantee zero cross-talk between concurrent calls.
      const isAlreadyRegisteredParent = !isOutbound && !!this.plivoService.getCallMetadata(callUuid);

      if (!existingCall && !isOutbound && !isTestCall && !isAlreadyRegisteredParent) {
        // Fallback 1: Check in-memory metadata in PlivoService for legs where SIP header was unavailable
        const inMemoryParentUuid = this.plivoService.findParentCallUuid(phoneNumber, effectiveAgentId);
        if (inMemoryParentUuid && inMemoryParentUuid !== callUuid) {
          console.log(`🔗 [PLIVO-CONTROLLER] Correlated bridge leg ${callUuid} to in-memory parent ${inMemoryParentUuid}`);
          effectiveCallUuid = inMemoryParentUuid;
          existingCall = await this.callDetailsRepository.getByCallUuid(effectiveCallUuid);
        }

        // Fallback 2: Check MongoDB user's currentCallUuid for cross-instance correlation
        if (!existingCall && effectiveAgentId) {
          try {
            const userDoc = await this.userRepository.findById(effectiveAgentId);
            if (userDoc?.currentCallUuid && userDoc.currentCallUuid !== callUuid) {
              const parentDoc = await this.callDetailsRepository.getByCallUuid(userDoc.currentCallUuid);
              if (parentDoc) {
                console.log(`🔗 [PLIVO-CONTROLLER] Correlated bridge leg ${callUuid} to DB parent ${userDoc.currentCallUuid} via agent currentCallUuid`);
                effectiveCallUuid = userDoc.currentCallUuid;
                existingCall = parentDoc;
              }
            }
          } catch (lookupErr) {
            console.warn(`[PLIVO-CONTROLLER] Failed DB agent correlation for leg ${callUuid}:`, lookupErr);
          }
        }
      }

      const inMemoryMeta = this.plivoService.getCallMetadata(effectiveCallUuid);
      const myPlivoNumber = appConfig.plivo.plivo_number;

      const fromNumber = isOutbound
        ? (existingCall?.from || inMemoryMeta?.from || myPlivoNumber)
        : (phoneNumber || existingCall?.from || inMemoryMeta?.from || '');
      const toNumber = isOutbound
        ? (phoneNumber || existingCall?.to || inMemoryMeta?.to || '')
        : (existingCall?.to || inMemoryMeta?.to || myPlivoNumber);

      let farmerProfile: any = null;
      if (!isTestCall && phoneNumber && phoneNumber.toLowerCase() !== 'unknown') {
        try {
          const farmerDoc = await this.callFarmerRepository.findByPhoneNo(phoneNumber);
          if (farmerDoc) {
            farmerProfile = farmerDoc.profile || farmerDoc;
          }
        } catch (fErr) {
          console.warn(`[PlivoController] Failed to lookup farmer for ${phoneNumber}:`, fErr);
        }
      }

      const agentId = effectiveAgentId || existingCall?.agent?.userid?.toString();
      let agentObjId: ObjectId | undefined = undefined;
      if (agentId && ObjectId.isValid(agentId) && agentId.length === 24) {
        agentObjId = new ObjectId(agentId);
      }
      const agentObj: any = {
        transcript: existingCall?.agent?.transcript || '',
        translation: existingCall?.agent?.translation || '',
        detectedLanguage: existingCall?.agent?.detectedLanguage || '',
        username: existingCall?.agent?.username || undefined,
      };
      if (agentObjId) {
        agentObj.userid = agentObjId;
      }

      if (!existingCall) {
        console.warn(`⚠️ [PLIVO-CONTROLLER] No existing call_details found for ${effectiveCallUuid} at answer time; creating fallback document`);
        await this.callDetailsRepository.create({
          callUuid: effectiveCallUuid,
          from: fromNumber,
          to: toNumber,
          direction: direction || (isOutbound ? 'outbound' : 'inbound'),
          status: 'connected',
          caller: {
            transcript: '',
            translation: '',
            detectedLanguage: '',
          },
          agent: agentObj,
          currentAgent: agentObj,
        });
      } else {
        const existingPrimaryId = existingCall.agent?.userid?.toString();
        const isDifferentSecondaryUser = Boolean(existingPrimaryId && agentId && existingPrimaryId !== agentId);
        const hasSecondaryInviteForUser = Boolean(
          agentId &&
          existingCall.participants?.some(
            (p) => p.userId === agentId && p.status === 'ringing' && p.joinType !== 'initial'
          )
        );

        if (isDifferentSecondaryUser || hasSecondaryInviteForUser) {
          // A Supervisor, Added Agent, or Divert target answered a secondary leg — preserve primary agent attribution!
          console.log(`✅ [PLIVO-CONTROLLER] Secondary participant ${agentId} answered on call ${effectiveCallUuid} (primary agent preserved: ${existingPrimaryId})`);
          const updatedLive = await this.confirmSecondaryParticipantJoined(effectiveCallUuid, existingCall, {
            userId: agentId!,
            legCallUuid: body.callUuid,
          });
          if (!updatedLive && existingCall.status !== 'connected') {
            await this.callDetailsRepository.applyAtomicCallUpdate(effectiveCallUuid, {
              setFields: { status: 'connected' },
            });
          }
        } else {
          const actorUser = agentId && ObjectId.isValid(agentId) ? await this.userRepository.findById(agentId) : null;
          const actorName = this.formatUserName(actorUser) || existingCall.agent?.username || 'Agent';
          const mergedAgent = {
            ...existingCall.agent,
            ...agentObj,
            ...(actorName && !agentObj.username ? { username: actorName } : {}),
            ...(actorUser?.email && !existingCall.agent?.email ? { email: actorUser.email } : {}),
          };
          const hasAnsweredEvent = existingCall.timelineEvents?.some((e) => e.type === 'agent_answered');
          await this.callDetailsRepository.applyAtomicCallUpdate(effectiveCallUuid, {
            setFields: {
              status: 'connected',
              ...(fromNumber ? { from: fromNumber } : {}),
              ...(toNumber ? { to: toNumber } : {}),
              direction: direction || existingCall.direction || (isOutbound ? 'outbound' : 'inbound'),
              agent: mergedAgent,
            },
            ...(agentId
              ? {
                  upsertParticipant: {
                    userId: agentId,
                    name: actorName,
                    email: actorUser?.email,
                    role: actorUser?.role === 'supervisor' ? 'supervisor' : 'call_agent',
                    joinType: 'initial',
                    status: 'joined',
                    joinedAt: new Date(),
                  },
                  ...(!hasAnsweredEvent
                    ? {
                        timelineEventIfMissingType: {
                          type: 'agent_answered',
                          timestamp: new Date(),
                          actorUserId: agentId,
                          actorName,
                          summary: `Attended by ${actorName}`,
                        },
                      }
                    : {}),
                }
              : {}),
          });
        }
      }

      broadcastToSupervisors('live_floor_update', { callUuid: effectiveCallUuid });
      return { success: true, callUuid: effectiveCallUuid, farmerProfile };
    } catch (error: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error in call-answered endpoint:', error);
      return { success: false, error: error.message };
    }
  }

  @Post('/call-rejected')
  @HttpCode(200)
  @OpenAPI({ summary: 'Save call rejected state immediately when agent rejects incoming call' })
  async handleBrowserCallRejected(
    @Body() body: { callUuid: string; bLegUuid?: string; agentUserId?: string }
  ): Promise<{ success: boolean }> {
    try {
      const { callUuid, bLegUuid, agentUserId } = body;
      console.log(`❌ [PLIVO-CONTROLLER] Agent explicitly rejected call. Received callUuid=${callUuid}, bLegUuid=${bLegUuid}, agentUserId=${agentUserId}`);

      let targetCallUuid = callUuid;
      let existingCall = targetCallUuid ? await this.callDetailsRepository.getByCallUuid(targetCallUuid) : null;

      // Fallback 1: Resolve via in-memory calls in PlivoService
      if (!existingCall && agentUserId) {
        const inMemoryParentUuid = this.plivoService.findParentCallUuid(undefined, agentUserId);
        if (inMemoryParentUuid) {
          const parentDoc = await this.callDetailsRepository.getByCallUuid(inMemoryParentUuid);
          if (parentDoc) {
            console.log(`🔗 [PLIVO-CONTROLLER] Correlated reject leg ${targetCallUuid} to parent call ${inMemoryParentUuid} via PlivoService`);
            targetCallUuid = inMemoryParentUuid;
            existingCall = parentDoc;
          }
        }
      }

      // Fallback 2: Resolve via MongoDB agent user's currentCallUuid
      if (!existingCall && agentUserId) {
        try {
          const agentUser = await this.userRepository.findById(agentUserId);
          if (agentUser?.currentCallUuid) {
            const agentCall = await this.callDetailsRepository.getByCallUuid(agentUser.currentCallUuid);
            if (agentCall) {
              console.log(`🔗 [PLIVO-CONTROLLER] Correlated reject leg ${targetCallUuid} to DB parent ${agentUser.currentCallUuid} via agent user`);
              targetCallUuid = agentUser.currentCallUuid;
              existingCall = agentCall;
            }
          }
        } catch (lookupErr) {
          console.warn(`[PLIVO-CONTROLLER] Error looking up agent user ${agentUserId} on reject:`, lookupErr);
        }
      }

      if (targetCallUuid) {
        const isAlreadyConnected = existingCall?.status === 'connected' || existingCall?.status === 'in-progress';
        const isSecondaryLeg = Boolean(
          isAlreadyConnected ||
          (existingCall?.agent?.userid && agentUserId && existingCall.agent.userid.toString() !== agentUserId)
        );

        if (isSecondaryLeg) {
          // Do NOT reject an active call just because a supervisor/divert target rejected their add-on ring!
          console.log(`ℹ️ [PLIVO-CONTROLLER] Secondary leg rejected by ${agentUserId} on active call ${targetCallUuid}. Keeping call live.`);
          if (agentUserId) {
            const [updatedLive] = await Promise.all([
              this.callDetailsRepository.applyAtomicCallUpdate(
                targetCallUuid,
                {
                  markFailedMatch: { match: { userId: agentUserId }, failureReason: 'rejected' },
                  ...(existingCall?.pendingAction?.targetUserId === agentUserId
                    ? { setFields: { pendingAction: null } }
                    : {}),
                  timelineEvent: {
                    type: existingCall?.pendingAction?.type === 'divert' ? 'divert_failed' : 'escalation_failed',
                    timestamp: new Date(),
                    actorUserId: agentUserId,
                    summary: 'Requested participant declined the call',
                  },
                }
              ),
              this.userRepository.markAgentAsAvailableIfOnCall(agentUserId, targetCallUuid, false).catch(() => { }),
            ]);
            await this.emitCallParticipantsSnapshot(
              targetCallUuid,
              {
                event: 'failed',
                userId: agentUserId,
                reason: 'rejected',
              },
              updatedLive
            );
            broadcastToSupervisors('live_floor_update', { callUuid: targetCallUuid });
          } else if (existingCall?.pendingAction?.targetUserId === agentUserId) {
            await this.callDetailsRepository.applyAtomicCallUpdate(targetCallUuid, {
              setFields: { pendingAction: null },
            });
          }
        } else if (existingCall) {
          await this.callDetailsRepository.updateCallDetails(targetCallUuid, {
            status: 'rejected',
            duration: 0,
          });
          this.plivoService.markCallTerminalStatus(targetCallUuid, 'rejected');
          if (existingCall.mpcName) {
            (this.client.multiPartyCalls as any).stop({ friendlyName: existingCall.mpcName }).catch(() => { });
          }
          console.log(`✅ [PLIVO-CONTROLLER] Successfully marked call ${targetCallUuid} as 'rejected' in database.`);
        } else {
          console.warn(`⚠️ [PLIVO-CONTROLLER] Call ${targetCallUuid} document not found to mark rejected. Creating fallback record.`);
          await this.callDetailsRepository.create({
            callUuid: targetCallUuid,
            from: 'unknown',
            to: appConfig.plivo.plivo_number || '+918031150392',
            direction: 'inbound',
            status: 'rejected',
            duration: 0,
            caller: { transcript: '', translation: '', detectedLanguage: 'unknown' },
            agent: { transcript: '', translation: '', detectedLanguage: 'unknown' },
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          this.plivoService.markCallTerminalStatus(targetCallUuid, 'rejected');
        }
      }

      if (agentUserId) {
        await this.userRepository.markAgentAsAvailableIfOnCall(agentUserId, targetCallUuid || null, false);
      }
      broadcastToSupervisors('live_floor_update', { callUuid: targetCallUuid });
      return { success: true };
    } catch (e: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error in call-rejected endpoint:', e);
      return { success: false };
    }
  }

  @Post('/webhook/call-answered')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle Plivo call answered webhook' })
  async handleCallAnswered(@Req() req: Request, @Res() res: Response): Promise<void> {
    try {
      res.status(200).send('OK');
    } catch (error: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error in call answered webhook:', error);
      res.status(500).send('Internal Server Error');
    }
  }

  @Post('/dial-action')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle Plivo Dial completion and notify agent if call failed to reach interface' })
  async handleDialAction(@Req() req: Request, @Res() res: Response): Promise<any> {
    try {
      const { DialStatus, DialRingStatus, DialHangupCause, DialALegUUID, DialBLegUUID } = req.body || {};
      let callUuid = DialALegUUID || req.body?.CallUUID;
      console.log(`📡 [DIAL-ACTION] Incoming: DialStatus=${DialStatus}, DialRingStatus=${DialRingStatus}, DialHangupCause=${DialHangupCause}, ALeg=${DialALegUUID}, BLeg=${DialBLegUUID}, CallUUID=${req.body?.CallUUID}`);

      const callMeta = callUuid ? this.plivoService.getCallMetadata(callUuid) : undefined;
      let agentUserId = callMeta?.agentUserId;

      let existingCall = callUuid ? await this.callDetailsRepository.getByCallUuid(callUuid) : null;
      if (!existingCall && DialBLegUUID) {
        const inMemoryParent = this.plivoService.findParentCallUuid(undefined, undefined);
        if (inMemoryParent) {
          existingCall = await this.callDetailsRepository.getByCallUuid(inMemoryParent);
          if (existingCall) {
            callUuid = inMemoryParent;
          }
        }
      }

      const isDeliveryFailure =
        DialRingStatus === 'false' ||
        DialStatus === 'failed' ||
        DialStatus === 'timeout' ||
        DialHangupCause?.includes('Endpoint Not Registered') ||
        DialHangupCause?.includes('2020');

      if (DialStatus !== 'completed') {
        const callerPhone = callMeta?.from || req.body?.From || req.query?.From || 'unknown';
        const myPlivoNumber = appConfig.plivo.plivo_number || '+918031150392';

        let targetStatus = 'no-answer';
        const causeLower = String(DialHangupCause || '').toLowerCase();
        if (causeLower.includes('reject') || causeLower.includes('busy') || causeLower.includes('decline')) {
          targetStatus = 'rejected';
        } else if (causeLower.includes('cancel') || causeLower.includes('originator')) {
          targetStatus = 'canceled';
        } else if (DialStatus === 'no-answer' || DialStatus === 'timeout') {
          targetStatus = 'no-answer';
        } else if (isDeliveryFailure || DialStatus === 'failed') {
          targetStatus = 'failed';
        }

        try {
          if (callUuid) {
            if (existingCall) {
              await this.callDetailsRepository.updateCallDetails(callUuid, {
                status: targetStatus,
                duration: 0,
                ...(callerPhone && callerPhone !== 'unknown' ? { from: callerPhone } : {}),
              });
              console.log(`✅ [DIAL-ACTION] Updated call ${callUuid} status to '${targetStatus}' in DB.`);
            } else {
              let agentObjId: ObjectId | undefined;
              if (agentUserId && ObjectId.isValid(agentUserId)) {
                agentObjId = new ObjectId(agentUserId);
              }
              const failedCallRecord: CallDetails = {
                callUuid,
                from: callerPhone,
                to: myPlivoNumber,
                direction: 'inbound',
                status: targetStatus,
                duration: 0,
                caller: {
                  transcript: '',
                  translation: '',
                  detectedLanguage: 'unknown',
                },
                agent: {
                  userid: agentObjId,
                  username: callMeta?.agentNumber || undefined,
                  transcript: '',
                  translation: '',
                  detectedLanguage: 'unknown',
                },
                createdAt: new Date(),
                updatedAt: new Date(),
              };
              await this.callDetailsRepository.create(failedCallRecord);
              console.log(`✅ [DIAL-ACTION] Created call ${callUuid} record with status '${targetStatus}' in DB.`);
            }
            this.plivoService.markCallTerminalStatus(callUuid, targetStatus);
          }
        } catch (dbErr: any) {
          logger.error({
            stage: 'CALL_PERSISTENCE',
            callUuid,
            agentUserId,
            message: `Failed to persist call ${callUuid} in DB during dial-action: ${dbErr.message}`,
            error: dbErr.message,
            stack: dbErr.stack,
          });
        }

        // Always ensure agent is freed if dial attempt did not connect (never overwrite another call or lastCallEndedAt)
        if (agentUserId) {
          try {
            await this.agentAssignmentService.markAgentAsAvailable(agentUserId, callUuid || null, false);
          } catch (mErr) {
            // ignore
          }
        }
      }

      if (isDeliveryFailure && agentUserId) {
        console.warn(`🚨 [DIAL-ACTION] Call ${callUuid} failed to ring agent ${agentUserId}. Notifying agent.`);

        // 1. Free agent so they are not stuck in isBusy
        try {
          await this.agentAssignmentService.markAgentAsAvailable(agentUserId, callUuid || null, false);
        } catch (mErr: any) {
          logger.error({
            stage: 'AGENT_LIFECYCLE',
            callUuid,
            agentUserId,
            message: `Failed to mark agent ${agentUserId} available in dial-action: ${mErr.message}`,
            error: mErr.message,
            stack: mErr.stack,
          });
        }

        // 2. Push real-time alert to agent screen and buffer for heartbeat
        const alertData = {
          callUuid: callUuid || `unknown_${Date.now()}`,
          callerNumber: callMeta?.from || req.body?.From || 'Unknown',
          reason: DialHangupCause || 'Endpoint Unreachable / Weak Internet',
          timestamp: new Date().toISOString(),
        };

        const failedPayload = {
          type: 'call_delivery_failed',
          ...alertData,
        };

        sendSseAlertToAgent(agentUserId, failedPayload);

        this.plivoService.addAgentAlert(agentUserId, alertData);

        // 3. Let call end naturally with courteous apology (no re-routing)
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Speak voice="MAN" language="en-US">Thank you for calling Annam Call Centre. The specialist could not be connected due to a network connection issue. Please try calling back later.</Speak>
  <Wait length="2" />
  <Hangup />
</Response>`;
        res.set('Content-Type', 'text/xml');
        return res.send(xml);
      }

      // If call rang on agent softphone but agent did not answer before timeout
      if (DialStatus === 'no-answer' && agentUserId) {
        try {
          await this.agentAssignmentService.markAgentAsAvailable(agentUserId, callUuid || null, false);
        } catch (mErr) {
          // ignore
        }
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Speak voice="MAN" language="en-US">Thank you for calling Annam Call Centre. The specialist is currently unavailable. Please call back later.</Speak>
  <Wait length="2" />
  <Hangup />
</Response>`;
        res.set('Content-Type', 'text/xml');
        return res.send(xml);
      }

      res.set('Content-Type', 'text/xml');
      return res.send('<Response><Hangup /></Response>');
    } catch (error: any) {
      logger.error({
        stage: 'CALL_ROUTING',
        callUuid: req.body?.DialALegUUID || req.body?.CallUUID,
        message: `Error in dial-action handler: ${error.message}`,
        error: error.message,
        stack: error.stack,
      });
      res.set('Content-Type', 'text/xml');
      return res.send('<Response><Hangup /></Response>');
    }
  }

  @Get('/agent-alerts')
  @Authorized(['call_agent', 'supervisor'])
  @OpenAPI({ summary: 'Server-Sent Events stream for agent/supervisor real-time undelivered call alerts' })
  async subscribeAgentAlerts(
    @Req() req: Request,
    @Res() res: Response,
    @CurrentUser() currentUser: IUser
  ): Promise<any> {
    const userId = currentUser?._id?.toString();
    if (!userId) {
      return res.status(401).send('Unauthorized');
    }

    // Set standard SSE streaming headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Prevents proxy buffering on Cloud Run / App Engine / Nginx
    res.flushHeaders();

    // Register active stream
    const unregisterSse = registerAgentSse(userId, res);

    // Send initial handshake
    res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() })}\n\n`);

    // 25s keepalive ping to prevent proxy/cloud timeout
    const pingInterval = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch (e) {
        clearInterval(pingInterval);
      }
    }, 25000);

    // Cleanup when connection closes
    req.on('close', () => {
      clearInterval(pingInterval);
      unregisterSse();
    });

    return res;
  }

  @Post('/webhook/call-ended')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle Plivo call ended webhook' })
  async handleCallEnded(@Req() req: Request, @Res() res: Response): Promise<void> {
    try {
      const callUuid = req.body?.CallUUID || req.query?.CallUUID;

      if (callUuid) {
        this.plivoService.markCallEnded(callUuid);
      }

      // 1. Free all voice users still assigned to this callUuid (safe against cross-call wipe)
      let freedAgentId: string | undefined;
      try {
        const allVoiceUsers = await this.userRepository.findCallAgentsAndSupervisors();
        const usersOnCall = allVoiceUsers.filter((u: IUser) => u.currentCallUuid === callUuid);

        for (const u of usersOnCall) {
          const uid = u._id!.toString();
          freedAgentId = freedAgentId || uid;
          await this.userRepository.markAgentAsAvailableIfOnCall(uid, callUuid, true);
        }

        if (usersOnCall.length === 0 && callUuid) {
          const mappedAgentId = this.plivoService.getCallAgent(callUuid);
          if (mappedAgentId) {
            freedAgentId = mappedAgentId;
            await this.userRepository.markAgentAsAvailableIfOnCall(mappedAgentId, callUuid, true);
          }
        }
      } catch (agentErr) {
        console.error(`❌ [PLIVO-CONTROLLER] Error freeing agents in call ended webhook for ${callUuid}:`, agentErr);
      }

      // 2. Update call status and duration in MongoDB if call ended without answer or finalization
      if (callUuid) {
        try {
          const existingCall = await this.callDetailsRepository.getByCallUuid(callUuid);
          if (existingCall) {
            const rawDuration = req.body?.Duration || req.query?.Duration || req.body?.CallDuration;
            const duration = rawDuration !== undefined && !isNaN(Number(rawDuration))
              ? Math.max(0, Math.round(Number(rawDuration)))
              : (existingCall.duration || 0);

            const hangupCause = String(req.body?.HangupCause || req.query?.HangupCause || '').toLowerCase();
            const plivoCallStatus = String(req.body?.CallStatus || req.query?.CallStatus || '').toLowerCase();

            // If call already has a specific terminal status (e.g. 'completed', 'rejected', or 'no-answer'), preserve it!
            const alreadyResolvedStatuses = ['completed', 'rejected', 'no-answer', 'busy', 'failed'];

            if (existingCall.status && alreadyResolvedStatuses.includes(existingCall.status.toLowerCase())) {
              console.log(`ℹ️ [PLIVO-CONTROLLER] Call ${callUuid} already has specific terminal status '${existingCall.status}'. Preserving.`);
              if (!freedAgentId && existingCall.agent?.userid) {
                const dbAgentId = existingCall.agent.userid.toString();
                await this.agentAssignmentService.markAgentAsAvailable(
                  dbAgentId,
                  callUuid,
                  existingCall.status.toLowerCase() === 'completed'
                );
              }
              res.status(200).send('OK');
              return;
            }

            const wasConnected = ['connected', 'in-progress', 'held'].includes(String(existingCall.status || '').toLowerCase());

            if (!wasConnected) {
              let terminalStatus = 'no-answer';
              const hangupSource = String(req.body?.HangupSource || req.query?.HangupSource || '').toLowerCase();
              const isCallerCancel =
                hangupCause.includes('cancel') ||
                hangupCause.includes('originator') ||
                hangupSource === 'caller';

              if (hangupCause.includes('reject') || hangupCause.includes('decline')) {
                terminalStatus = 'rejected';
              } else if (isCallerCancel) {
                terminalStatus = 'canceled';
              } else if (hangupCause.includes('busy') || plivoCallStatus === 'busy') {
                terminalStatus = 'busy';
              } else if (plivoCallStatus === 'failed') {
                terminalStatus = 'failed';
              } else {
                // Call was routed towards agent and ended without answer -> 'no-answer'
                terminalStatus = 'no-answer';
              }

              console.log(`📞 [PLIVO-CONTROLLER] Call ${callUuid} ended uncompleted (hangupCause=${req.body?.HangupCause || 'none'}). Updating status to '${terminalStatus}'`);
              await this.callDetailsRepository.updateCallDetails(callUuid, {
                status: terminalStatus,
                duration: 0,
              });
            } else {
              const finalStatus = (plivoCallStatus === 'completed' || plivoCallStatus === 'failed' || plivoCallStatus === 'busy')
                ? plivoCallStatus
                : 'completed';
              console.log(`📞 [PLIVO-CONTROLLER] Connected call ${callUuid} ended. Updating status to '${finalStatus}', duration=${duration}s`);
              await this.callDetailsRepository.updateCallDetails(callUuid, {
                status: finalStatus,
                duration: duration,
              });
            }

            // Fallback 2: If agent was still not freed, check call_details agent record
            if (!freedAgentId && existingCall.agent?.userid) {
              const dbAgentId = existingCall.agent.userid.toString();
              await this.agentAssignmentService.markAgentAsAvailable(dbAgentId, callUuid, wasConnected);
              console.log(`✅ [PLIVO-CONTROLLER] Marked agent ${dbAgentId} as available (via call_details agent)`);
            }
          }
        } catch (dbErr) {
          console.error(`❌ [PLIVO-CONTROLLER] Failed to update call details in call-ended webhook for ${callUuid}:`, dbErr);
        }
      }

      if (callUuid) {
        const existingDoc = await this.callDetailsRepository.getByCallUuid(callUuid);
        const hasEndEvent = existingDoc?.timelineEvents?.some((e) => e.type === 'call_ended');
        if (existingDoc && !hasEndEvent) {
          await this.callDetailsRepository.appendTimelineEvent(callUuid, {
            type: 'call_ended',
            timestamp: new Date(),
            summary: `Call ended (${existingDoc.duration || 0}s)`,
          }).catch(() => { });
        }
        this.plivoService.emitCallEvent(
          callUuid,
          {
            type: 'mpc_call_ended',
            callId: callUuid,
            callUuid,
            reason: 'webhook_call_ended',
            timestamp: new Date().toISOString(),
          },
          this.collectParticipantUserIds(existingDoc)
        );
      }
      broadcastToSupervisors('live_floor_update', { callUuid });
      res.status(200).send('OK');
    } catch (error: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error in call ended webhook:', error);
      res.status(500).send('Internal Server Error');
    }
  }

  @Post('/mpc-events')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle Plivo MultiPartyCall state & participant lifecycle events' })
  async handleMpcEvents(@Req() req: Request, @Res() res: Response): Promise<any> {
    try {
      const payload = { ...(req.query || {}), ...(req.body || {}) };
      const eventName = String(payload.EventName || payload.Event || payload.event_name || '').trim();
      const mpcName = String(payload.MPCName || payload.MpcName || payload.FriendlyName || payload.mpc_name || '');
      const participantUuid = payload.MemberID || payload.MemberUUID || payload.ParticipantUUID || payload.participant_uuid;
      const legCallUuid = payload.ParticipantCallUUID || payload.MemberCallUUID || payload.CallUUID || payload.participant_call_uuid;
      const participantRole = String(payload.ParticipantRole || payload.MemberRole || payload.Role || payload.participant_role || '').toLowerCase();

      let parentCallUuid = mpcName.startsWith('mpc_') ? mpcName.replace(/^mpc_/, '') : '';
      if (!parentCallUuid && legCallUuid) {
        parentCallUuid = this.plivoService.resolveParentCallUuid(legCallUuid);
        if (parentCallUuid === legCallUuid) {
          const matchedDoc = await this.callDetailsRepository.getByParticipantLegUuid(legCallUuid);
          if (matchedDoc) parentCallUuid = matchedDoc.callUuid;
        }
      }

      if (!parentCallUuid) {
        return res.status(200).send('OK');
      }

      const callDoc = await this.callDetailsRepository.getByCallUuid(parentCallUuid);
      if (!callDoc) {
        return res.status(200).send('OK');
      }

      if (legCallUuid) {
        this.plivoService.mapLegToParent(legCallUuid, parentCallUuid);
      }

      const evLower = eventName.toLowerCase();

      if (evLower === 'participantjoin') {
        const now = new Date();
        const pending = callDoc.pendingAction;
        const roleMatchesParticipant = (p: { role?: string }) =>
          (participantRole === 'supervisor' && p.role === 'supervisor') ||
          (participantRole === 'agent' && p.role === 'call_agent');

        // Match participant in call_details (including recently browser-answered secondary legs missing participantUuid) or pendingAction
        let matchedParticipant = callDoc.participants?.find(
          (p) =>
            (legCallUuid && p.legCallUuid === legCallUuid) ||
            (participantUuid && p.participantUuid === participantUuid) ||
            (p.status === 'ringing' && roleMatchesParticipant(p)) ||
            (p.status === 'joined' && !p.participantUuid && p.joinType !== 'initial' && roleMatchesParticipant(p))
        );

        if (!matchedParticipant && pending && participantRole !== 'customer') {
          matchedParticipant = {
            userId: pending.targetUserId,
            name: pending.targetName,
            role: pending.targetRole || (participantRole === 'supervisor' ? 'supervisor' : 'call_agent'),
            joinType: pending.type === 'divert' ? 'diverted' : pending.type === 'forward' ? 'warm_transfer' : 'agent_added',
          };
        }

        const participantUpdate = matchedParticipant
          ? {
              ...matchedParticipant,
              participantUuid: participantUuid || matchedParticipant.participantUuid,
              legCallUuid: legCallUuid || matchedParticipant.legCallUuid,
              status: 'joined' as const,
              joinedAt: matchedParticipant.joinedAt || now,
            }
          : undefined;

        const statusUpdate = callDoc.status === 'ringing' ? { status: 'connected' } : {};

        if (participantRole !== 'customer' && legCallUuid) {
          const staffSpeaker: StreamSpeakerRole =
            participantRole === 'supervisor' || matchedParticipant?.role === 'supervisor'
              ? 'supervisor'
              : 'agent';
          this.attachParticipantInboundStream(
            parentCallUuid,
            legCallUuid,
            staffSpeaker,
            matchedParticipant?.name,
            matchedParticipant?.userId,
            req,
          );
        }

        // Execute deferred handover/divert kick once target participant has joined the MPC
        if (
          pending &&
          matchedParticipant &&
          pending.targetUserId === matchedParticipant.userId &&
          (pending.type === 'forward' || pending.type === 'divert')
        ) {
          this.plivoService.addCallParticipant(parentCallUuid, matchedParticipant.userId);
          const [, , targetUserDoc] = await Promise.all([
            callDoc.mpcName
              ? this.resolveAndKickMpcParticipant(
                  callDoc,
                  {
                    userId: pending.fromUserId,
                    participantUuid: pending.fromParticipantUuid,
                    legCallUuid: pending.fromLegCallUuid,
                  },
                  callDoc.mpcName
                )
              : Promise.resolve(undefined),
            pending.fromUserId
              ? this.userRepository.markAgentAsAvailableIfOnCall(pending.fromUserId, parentCallUuid, true)
              : Promise.resolve(null),
            ObjectId.isValid(pending.targetUserId) ? this.userRepository.findById(pending.targetUserId) : Promise.resolve(null),
          ]);

          if (pending.fromUserId) {
            this.plivoService.removeCallParticipant(parentCallUuid, pending.fromUserId);
          }

          const updatedLive = await this.callDetailsRepository.applyAtomicCallUpdate(parentCallUuid, {
            upsertParticipant: participantUpdate,
            markLeftMatch: pending.fromUserId ? { userId: pending.fromUserId } : undefined,
            setFields: {
              ...statusUpdate,
              currentAgent: {
                userid: ObjectId.isValid(pending.targetUserId) ? new ObjectId(pending.targetUserId) : undefined,
                username: pending.targetName || this.formatUserName(targetUserDoc),
                email: targetUserDoc?.email,
                transcript: callDoc.agent?.transcript || '',
                translation: callDoc.agent?.translation || '',
                detectedLanguage: callDoc.agent?.detectedLanguage || 'unknown',
              },
              ...(pending.type === 'divert' ? { wasDiverted: true } : { wasEscalated: true, supervisorJoined: true }),
              pendingAction: null,
            },
            timelineEvent: {
              type: pending.type === 'divert' ? 'call_diverted' : 'warm_transfer_handover',
              timestamp: now,
              actorUserId: pending.initiatedByUserId || pending.fromUserId,
              actorName: pending.initiatedByName || pending.fromName,
              targetUserId: pending.targetUserId,
              targetName: pending.targetName,
              summary:
                pending.type === 'divert'
                  ? `${pending.initiatedByName || 'Supervisor'} diverted call from ${pending.fromName || 'Agent'} to ${pending.targetName || 'Agent'}`
                  : `${pending.fromName || 'Agent'} handed over call to Supervisor ${pending.targetName || ''}`.trim(),
              metadata: { fromUserId: pending.fromUserId, fromName: pending.fromName },
            },
          });

          await this.emitCallParticipantsSnapshot(
            parentCallUuid,
            {
              event: 'participant_joined',
              userId: matchedParticipant.userId,
              name: matchedParticipant.name,
              role: matchedParticipant.role,
              joinType: matchedParticipant.joinType,
            },
            updatedLive
          );
        } else if (matchedParticipant && participantRole !== 'customer') {
          await this.confirmSecondaryParticipantJoined(parentCallUuid, callDoc, {
            userId: matchedParticipant.userId,
            legCallUuid,
            participantUuid,
          });
        } else if (participantUpdate || Object.keys(statusUpdate).length > 0) {
          const updatedLive = await this.callDetailsRepository.applyAtomicCallUpdate(parentCallUuid, {
            ...(participantUpdate ? { upsertParticipant: participantUpdate } : {}),
            ...(Object.keys(statusUpdate).length > 0 ? { setFields: statusUpdate } : {}),
          });
          if (matchedParticipant) {
            await this.emitCallParticipantsSnapshot(
              parentCallUuid,
              {
                event: 'participant_joined',
                userId: matchedParticipant.userId,
                name: matchedParticipant.name,
                role: matchedParticipant.role,
                joinType: matchedParticipant.joinType,
              },
              updatedLive
            );
          }
        }
        broadcastToSupervisors('participant_changed', { callUuid: parentCallUuid, event: 'join' });
      } else if (evLower === 'participantexit') {
        if (participantRole === 'customer') {
          const finalStatus = ['connected', 'in-progress', 'held'].includes(String(callDoc.status || '').toLowerCase())
            ? 'completed'
            : undefined;
          await this.stopMpcAndCleanup(parentCallUuid, callDoc, {
            reason: 'customer_left',
            terminalStatus: finalStatus,
          });
        } else {
          const leftEntry = await this.callDetailsRepository.markParticipantLeft(parentCallUuid, {
            participantUuid,
            legCallUuid,
          });
          let latest: Partial<CallDetails> | null = null;
          if (leftEntry?.userId) {
            this.plivoService.removeCallParticipant(parentCallUuid, leftEntry.userId);
            const [, updatedLive] = await Promise.all([
              this.userRepository.markAgentAsAvailableIfOnCall(leftEntry.userId, parentCallUuid, true),
              this.callDetailsRepository.applyAtomicCallUpdate(parentCallUuid, {
                timelineEvent: {
                  type: 'participant_left',
                  timestamp: new Date(),
                  actorUserId: leftEntry.userId,
                  actorName: leftEntry.name,
                  summary: `${leftEntry.name || 'Participant'} left the call`,
                },
              }),
            ]);
            latest = updatedLive;
          } else {
            latest = await this.callDetailsRepository.getLiveStatusByCallUuid(parentCallUuid);
          }

          // Check if any staff members remain connected or ringing; if none, close MPC so Farmer isn't left stranded
          const hasRemainingStaff = Boolean(
            latest?.participants?.some((p) => p.status === 'joined' || p.status === 'ringing') ||
            latest?.pendingAction
          );
          if (!hasRemainingStaff) {
            const finalStatus = ['connected', 'in-progress', 'held'].includes(String(latest?.status || callDoc.status || '').toLowerCase())
              ? 'completed'
              : undefined;
            await this.stopMpcAndCleanup(parentCallUuid, latest || callDoc, {
              reason: 'no_staff_remaining',
              terminalStatus: finalStatus,
            });
          } else {
            await this.emitCallParticipantsSnapshot(
              parentCallUuid,
              {
                event: 'participant_left',
                userId: leftEntry?.userId,
                name: leftEntry?.name,
                role: leftEntry?.role,
              },
              latest
            );
            broadcastToSupervisors('live_floor_update', { callUuid: parentCallUuid });
          }
        }
      } else if (evLower === 'mpcend') {
        const finalStatus = ['connected', 'in-progress', 'held'].includes(String(callDoc.status || '').toLowerCase())
          ? 'completed'
          : undefined;
        await this.stopMpcAndCleanup(parentCallUuid, callDoc, {
          reason: 'mpc_ended',
          terminalStatus: finalStatus,
        });
      }

      return res.status(200).send('OK');
    } catch (error: any) {
      console.error('❌ [MPC-EVENTS] Error handling MPC event:', error);
      return res.status(200).send('OK');
    }
  }

  @Post('/mpc-participant-status')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle Plivo MPC participant dial status callback' })
  async handleMpcParticipantStatus(@Req() req: Request, @Res() res: Response): Promise<any> {
    try {
      const parentCallUuid = String(req.query?.parentCallUuid || req.body?.parentCallUuid || '');
      const participantRole = String(req.query?.participantRole || '').toLowerCase();
      const targetUserId = String(req.query?.targetUserId || '');
      const isInitial = String(req.query?.isInitial || '') === 'true';
      const actionType = String(req.query?.actionType || '');

      const callStatus = String(req.body?.CallStatus || req.body?.DialStatus || '').toLowerCase();
      const hangupCause = String(req.body?.HangupCause || req.body?.DialHangupCause || '').toLowerCase();
      const legCallUuid = String(req.body?.CallUUID || '');

      if (!parentCallUuid) {
        return res.status(200).send('OK');
      }

      const callDoc = await this.callDetailsRepository.getByCallUuid(parentCallUuid);
      if (!callDoc) {
        return res.status(200).send('OK');
      }

      // On outbound calls, once Customer answers, attach Sarvam <Stream> to the Customer leg
      // so live transcripts survive Warm Transfer / Divert even if initial agent leaves!
      if (
        participantRole === 'customer' &&
        (callStatus === 'in-progress' || callStatus === 'answered') &&
        legCallUuid
      ) {
        this.plivoService.mapLegToParent(legCallUuid, parentCallUuid);
        this.attachParticipantInboundStream(parentCallUuid, legCallUuid, 'caller', undefined, undefined, req);
        if (!callDoc.customerLegUuid) {
          await this.callDetailsRepository.updateCallDetails(parentCallUuid, {
            customerLegUuid: legCallUuid,
            status: 'connected',
          });
          broadcastToSupervisors('live_floor_update', { callUuid: parentCallUuid });
        }
        return res.status(200).send('OK');
      }

      if (
        participantRole !== 'customer' &&
        (callStatus === 'in-progress' || callStatus === 'answered') &&
        legCallUuid
      ) {
        const matchedP = targetUserId
          ? callDoc.participants?.find((p) => p.userId === targetUserId && p.status !== 'left' && p.status !== 'failed')
          : undefined;
        const staffSpeaker: StreamSpeakerRole =
          participantRole === 'supervisor' || matchedP?.role === 'supervisor' ? 'supervisor' : 'agent';
        this.attachParticipantInboundStream(
          parentCallUuid,
          legCallUuid,
          staffSpeaker,
          matchedP?.name,
          targetUserId || matchedP?.userId,
          req,
        );
      }

      if (
        !isInitial &&
        targetUserId &&
        (callStatus === 'in-progress' || callStatus === 'answered')
      ) {
        await this.confirmSecondaryParticipantJoined(parentCallUuid, callDoc, {
          userId: targetUserId,
          legCallUuid,
        });
        broadcastToSupervisors('live_floor_update', { callUuid: parentCallUuid });
        return res.status(200).send('OK');
      }

      const isFailure = ['busy', 'failed', 'timeout', 'no-answer', 'canceled', 'rejected'].includes(callStatus) ||
        hangupCause.includes('reject') ||
        hangupCause.includes('busy') ||
        hangupCause.includes('timeout') ||
        hangupCause.includes('not registered');

      if (isFailure) {
        let targetStatus = 'no-answer';
        if (hangupCause.includes('reject') || hangupCause.includes('decline') || callStatus === 'rejected') {
          targetStatus = 'rejected';
        } else if (hangupCause.includes('busy') || callStatus === 'busy') {
          targetStatus = 'busy';
        } else if (hangupCause.includes('cancel') || callStatus === 'canceled') {
          targetStatus = 'canceled';
        } else if (callStatus === 'failed' || hangupCause.includes('not registered') || hangupCause.includes('2020')) {
          targetStatus = 'failed';
        }

        if (!isInitial && targetUserId) {
          // Secondary add-supervisor / forward / divert dial failed — only free the target user, keep live call intact!
          const priorEntry = callDoc.participants?.find((p) => p.userId === targetUserId && p.status !== 'left');
          const [, updatedLive] = await Promise.all([
            this.userRepository.markAgentAsAvailableIfOnCall(targetUserId, parentCallUuid, false),
            this.callDetailsRepository.applyAtomicCallUpdate(parentCallUuid, {
              markFailedMatch: { match: { userId: targetUserId }, failureReason: targetStatus },
              ...(callDoc.pendingAction?.targetUserId === targetUserId
                ? { setFields: { pendingAction: null } }
                : {}),
              timelineEvent: {
                type: actionType === 'divert' ? 'divert_failed' : 'escalation_failed',
                timestamp: new Date(),
                targetUserId,
                targetName: priorEntry?.name,
                summary: `Requested ${actionType || 'participant'} (${priorEntry?.name || targetUserId}) could not be reached (${targetStatus})`,
              },
            }),
          ]);
          const failedEntry =
            updatedLive?.participants?.slice().reverse().find((p) => p.userId === targetUserId && p.status === 'failed') ||
            priorEntry;
          await this.emitCallParticipantsSnapshot(
            parentCallUuid,
            {
              event: 'participant_failed',
              userId: targetUserId,
              name: failedEntry?.name,
              role: failedEntry?.role,
              reason: targetStatus,
            },
            updatedLive
          );
          broadcastToSupervisors('live_floor_update', { callUuid: parentCallUuid });
        } else if (isInitial) {
          // Initial dial failed before any connection
          const wasConnected = callDoc.status === 'connected';
          if (!wasConnected) {
            await this.callDetailsRepository.updateCallDetails(parentCallUuid, {
              status: targetStatus,
              duration: 0,
            });
            this.plivoService.markCallTerminalStatus(parentCallUuid, targetStatus);
          }
          if (targetUserId) {
            await this.userRepository.markAgentAsAvailableIfOnCall(targetUserId, parentCallUuid, false);
            if (targetStatus === 'failed') {
              const alertData = {
                callUuid: parentCallUuid,
                callerNumber: callDoc.from || 'Unknown',
                reason: hangupCause || 'Endpoint Unreachable / Weak Internet',
                timestamp: new Date().toISOString(),
              };
              sendSseAlertToAgent(targetUserId, { type: 'call_delivery_failed', ...alertData });
              this.plivoService.addAgentAlert(targetUserId, alertData);
            }
          }
          if (!wasConnected) {
            await this.stopMpcAndCleanup(parentCallUuid, callDoc, { reason: `initial_${targetStatus}`, terminalStatus: targetStatus });
          } else {
            broadcastToSupervisors('live_floor_update', { callUuid: parentCallUuid });
          }
        }
      }

      return res.status(200).send('OK');
    } catch (error: any) {
      console.error('❌ [MPC-PARTICIPANT-STATUS] Error:', error);
      return res.status(200).send('OK');
    }
  }

  @Post('/mpc-exit-action')
  @HttpCode(200)
  @UseBefore(urlencoded({ extended: true }))
  @OpenAPI({ summary: 'Handle Plivo MultiPartyCall onExitAction XML' })
  async handleMpcExitAction(@Res() res: Response): Promise<any> {
    res.set('Content-Type', 'text/xml');
    return res.send('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup /></Response>');
  }

  @Post('/calls/:callUuid/add-supervisor')
  @Authorized(['call_agent', 'supervisor'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Add an online supervisor to an active call (3-way) or forward call to supervisor' })
  async addSupervisorToCall(
    @Param('callUuid') callUuid: string,
    @Body() body: { supervisorUserId?: string; mode?: 'three_way' | 'forward' },
    @CurrentUser() currentUser: IUser,
    @Req() req: Request
  ): Promise<any> {
    const mode: 'three_way' | 'forward' = body?.mode === 'forward' ? 'forward' : 'three_way';
    const callDoc = await this.callDetailsRepository.getByCallUuid(callUuid);
    if (!callDoc) {
      throw new BadRequestError(`Call ${callUuid} not found`);
    }
    if (callDoc.status !== 'connected' && callDoc.status !== 'in-progress' && callDoc.status !== 'held') {
      throw new BadRequestError('Call must be active/connected to add or forward to a supervisor');
    }

    const callerIdStr = currentUser._id!.toString();
    const isCallerOnCall =
      callDoc.agent?.userid?.toString() === callerIdStr ||
      callDoc.currentAgent?.userid?.toString() === callerIdStr ||
      callDoc.participants?.some((p) => p.userId === callerIdStr && p.status !== 'left' && p.status !== 'failed');
    if (!isCallerOnCall && currentUser.role !== 'admin') {
      throw new ForbiddenError('Only a participant currently on this call can add a supervisor');
    }

    const activeParticipantIds = new Set(
      (callDoc.participants || [])
        .filter((p) => p.status !== 'left' && p.status !== 'failed')
        .map((p) => p.userId)
    );

    // Pick requested or first available online idle supervisor
    let chosenSupervisor: IUser | null = null;
    if (body?.supervisorUserId) {
      if (body.supervisorUserId === callerIdStr) {
        throw new BadRequestError('Cannot escalate or forward a call to yourself');
      }
      if (activeParticipantIds.has(body.supervisorUserId)) {
        throw new BadRequestError('Selected supervisor is already participating in this call');
      }
      chosenSupervisor = await this.userRepository.findAndMarkSpecificAgentBusy(
        body.supervisorUserId,
        callUuid,
        callDoc.direction === 'outbound' ? callDoc.to : callDoc.from
      );
      if (!chosenSupervisor || chosenSupervisor.role !== 'supervisor') {
        if (chosenSupervisor && chosenSupervisor.role !== 'supervisor') {
          await this.userRepository.markAgentAsAvailableIfOnCall(chosenSupervisor._id!.toString(), callUuid, false);
        }
        throw new BadRequestError('Selected supervisor is not currently online and available');
      }
    } else {
      const supervisors = await this.userRepository.findSupervisors();
      const onlineFree = supervisors.filter(
        (s: IUser) =>
          s._id?.toString() !== callerIdStr &&
          !activeParticipantIds.has(s._id?.toString() || '') &&
          Boolean(s.isCallAgentActive) &&
          !s.isBusy &&
          s.agent &&
          s.agent !== 'not_available'
      );
      for (const candidate of onlineFree) {
        const claimed = await this.userRepository.findAndMarkSpecificAgentBusy(
          candidate._id!.toString(),
          callUuid,
          callDoc.direction === 'outbound' ? callDoc.to : callDoc.from
        );
        if (claimed) {
          chosenSupervisor = claimed;
          break;
        }
      }
      if (!chosenSupervisor) {
        throw new BadRequestError('No supervisor is currently online and free');
      }
    }

    const supIdStr = chosenSupervisor._id!.toString();
    const supName = this.formatUserName(chosenSupervisor);
    const callerName = this.formatUserName(currentUser);
    const mpcName = callDoc.mpcName || `mpc_${callUuid}`;

    try {
      const { effectiveCallerId, mpcEventsUrl, mpcParticipantStatusUrl } = this.resolveCallbackUrls(req);
      const currentParticipant = callDoc.participants?.find((p) => p.userId === callerIdStr && p.status !== 'left');
      const now = new Date();

      const [supSip, updatedLive] = await Promise.all([
        this.resolveSipEndpoint(chosenSupervisor),
        this.callDetailsRepository.applyAtomicCallUpdate(callUuid, {
          upsertParticipant: {
            userId: supIdStr,
            name: supName,
            email: chosenSupervisor.email,
            role: 'supervisor',
            joinType: mode === 'forward' ? 'warm_transfer' : 'agent_added',
            status: 'ringing',
          },
          setFields: {
            wasEscalated: true,
            escalationType: mode === 'forward' ? 'forward_to_supervisor' : 'add_supervisor',
            escalatedAt: callDoc.escalatedAt || now,
            escalatedBy: callerIdStr,
            escalatedTo: supIdStr,
            pendingAction: {
              type: mode === 'forward' ? 'forward' : 'add_supervisor',
              targetUserId: supIdStr,
              targetName: supName,
              targetRole: 'supervisor',
              fromUserId: callerIdStr,
              fromName: callerName,
              fromParticipantUuid: currentParticipant?.participantUuid,
              fromLegCallUuid: currentParticipant?.legCallUuid,
              initiatedByUserId: callerIdStr,
              initiatedByName: callerName,
              initiatedAt: now,
            },
          },
          timelineEvent: {
            type: 'escalation_requested',
            timestamp: now,
            actorUserId: callerIdStr,
            actorName: callerName,
            targetUserId: supIdStr,
            targetName: supName,
            summary:
              mode === 'forward'
                ? `${callerName} initiated call forward to Supervisor ${supName}`
                : `${callerName} added Supervisor ${supName} (3-Way)`,
          },
        }),
      ]);

      this.plivoService.addCallParticipant(callUuid, supIdStr);

      await (this.client.multiPartyCalls as any).addParticipant('supervisor', {
        friendlyName: mpcName,
        from: effectiveCallerId,
        to: supSip,
        ringTimeout: 45,
        coachMode: 'false',
        sipHeaders: `parentCallUuid=${callUuid},escalationMode=${mode}`,
        callStatusCallbackUrl: `${mpcParticipantStatusUrl}?parentCallUuid=${encodeURIComponent(callUuid)}&participantRole=supervisor&targetUserId=${encodeURIComponent(supIdStr)}&actionType=${mode}`,
        callStatusCallbackMethod: 'POST',
        statusCallbackUrl: mpcEventsUrl,
        statusCallbackMethod: 'POST',
        statusCallbackEvents: 'mpc-state-changes,participant-state-changes,add-participant-api-events',
        startMpcOnEnter: 'false',
        endMpcOnExit: 'false',
        enterSound: 'none',
        exitSound: 'none',
      });

      await this.emitCallParticipantsSnapshot(
        callUuid,
        {
          event: 'participant_ringing',
          userId: supIdStr,
          name: supName,
          role: 'supervisor',
          mode,
        },
        updatedLive
      );
      broadcastToSupervisors('live_floor_update', { callUuid });
      return { success: true, callUuid, supervisorName: supName, mode };
    } catch (err: any) {
      const [, failedLive] = await Promise.all([
        this.userRepository.markAgentAsAvailableIfOnCall(supIdStr, callUuid, false),
        this.callDetailsRepository
          .applyAtomicCallUpdate(callUuid, {
            markFailedMatch: { match: { userId: supIdStr }, failureReason: 'dial_error' },
            setFields: { pendingAction: null },
          })
          .catch(() => null),
      ]);
      await this.emitCallParticipantsSnapshot(
        callUuid,
        {
          event: 'participant_failed',
          userId: supIdStr,
          name: supName,
          role: 'supervisor',
          reason: 'dial_error',
        },
        failedLive
      );
      throw new InternalServerError(err?.message || 'Failed to add supervisor to call');
    }
  }

  @Post('/calls/:callUuid/leave-call')
  @Authorized(['call_agent', 'supervisor'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Handover / leave a 3-way call while keeping farmer and supervisor connected' })
  async leaveCallHandover(
    @Param('callUuid') callUuid: string,
    @CurrentUser() currentUser: IUser
  ): Promise<any> {
    const callDoc = await this.callDetailsRepository.getByCallUuid(callUuid);
    if (!callDoc) {
      throw new BadRequestError(`Call ${callUuid} not found`);
    }

    const userIdStr = currentUser._id!.toString();
    const userName = this.formatUserName(currentUser);
    const otherActiveParticipant = callDoc.participants?.find(
      (p) => p.userId !== userIdStr && p.status === 'joined'
    );

    if (!otherActiveParticipant) {
      throw new BadRequestError('Cannot handover call: no other active agent or supervisor is in the call');
    }

    const selfParticipant = callDoc.participants?.find((p) => p.userId === userIdStr && p.status !== 'left');
    const mpcName = callDoc.mpcName || `mpc_${callUuid}`;

    this.plivoService.removeCallParticipant(callUuid, userIdStr);
    const [, , updatedLive] = await Promise.all([
      this.resolveAndKickMpcParticipant(
        callDoc,
        {
          userId: userIdStr,
          participantUuid: selfParticipant?.participantUuid,
          legCallUuid: selfParticipant?.legCallUuid,
        },
        mpcName
      ),
      this.userRepository.markAgentAsAvailableIfOnCall(userIdStr, callUuid, true),
      this.callDetailsRepository.applyAtomicCallUpdate(callUuid, {
        markLeftMatch: { userId: userIdStr },
        setFields: {
          currentAgent: {
            userid: ObjectId.isValid(otherActiveParticipant.userId)
              ? new ObjectId(otherActiveParticipant.userId)
              : undefined,
            username: otherActiveParticipant.name,
            email: otherActiveParticipant.email,
            transcript: callDoc.agent?.transcript || '',
            translation: callDoc.agent?.translation || '',
            detectedLanguage: callDoc.agent?.detectedLanguage || 'unknown',
          },
        },
        timelineEvent: {
          type: 'warm_transfer_handover',
          timestamp: new Date(),
          actorUserId: userIdStr,
          actorName: userName,
          targetUserId: otherActiveParticipant.userId,
          targetName: otherActiveParticipant.name,
          summary: `${userName} left the call (Handover to ${otherActiveParticipant.name || 'Supervisor'})`,
        },
      }),
    ]);

    await this.emitCallParticipantsSnapshot(
      callUuid,
      {
        event: 'participant_left',
        userId: userIdStr,
        name: userName,
        role: currentUser.role,
      },
      updatedLive
    );
    broadcastToSupervisors('live_floor_update', { callUuid });
    return { success: true };
  }

  @Post('/supervisor/join-call')
  @Authorized(['supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Dial Supervisor SIP into an active MPC call (1-click barge-in)' })
  async prepareSupervisorJoin(
    @Body() body: { callUuid: string },
    @CurrentUser() currentUser: IUser,
    @Req() req: Request
  ): Promise<any> {
    if (!body?.callUuid) {
      throw new BadRequestError('callUuid is required');
    }
    const callDoc = await this.callDetailsRepository.getByCallUuid(body.callUuid);
    if (!callDoc) {
      throw new BadRequestError(`Call ${body.callUuid} not found`);
    }
    if (callDoc.status !== 'connected' && callDoc.status !== 'in-progress' && callDoc.status !== 'held') {
      throw new BadRequestError('Can only join an active connected call');
    }
    if (!currentUser.isCallAgentActive || !currentUser.agent || currentUser.agent === 'not_available') {
      throw new BadRequestError('Please toggle Online before joining a live call');
    }

    const supId = currentUser._id!.toString();
    if (callDoc.participants?.some((p) => p.userId === supId && p.status === 'joined')) {
      throw new BadRequestError('You are already connected to this call');
    }
    if (currentUser.isBusy && currentUser.currentCallUuid !== body.callUuid) {
      throw new BadRequestError('You are already busy on another active call');
    }

    const farmerPhone = callDoc.direction === 'outbound' ? callDoc.to : callDoc.from;
    if (!currentUser.isBusy) {
      const claimed = await this.userRepository.findAndMarkSpecificAgentBusy(
        supId,
        body.callUuid,
        farmerPhone
      );
      if (!claimed) {
        throw new BadRequestError('Could not reserve your softphone for joining');
      }
    }

    const supName = this.formatUserName(currentUser);
    const mpcName = callDoc.mpcName || `mpc_${body.callUuid}`;

    try {
      const { effectiveCallerId, mpcEventsUrl, mpcParticipantStatusUrl } = this.resolveCallbackUrls(req);
      const [supSip, updatedLive] = await Promise.all([
        this.resolveSipEndpoint(currentUser),
        this.callDetailsRepository.applyAtomicCallUpdate(body.callUuid, {
          upsertParticipant: {
            userId: supId,
            name: supName,
            email: currentUser.email,
            role: 'supervisor',
            joinType: 'barge_in',
            status: 'ringing',
          },
          setFields: {
            pendingAction: {
              type: 'barge_in',
              targetUserId: supId,
              targetName: supName,
              targetRole: 'supervisor',
              initiatedByUserId: supId,
              initiatedByName: supName,
              initiatedAt: new Date(),
            },
          },
        }),
      ]);

      this.plivoService.addCallParticipant(body.callUuid, supId);

      await (this.client.multiPartyCalls as any).addParticipant('supervisor', {
        friendlyName: mpcName,
        from: (farmerPhone && !String(farmerPhone).startsWith('sip:')) ? farmerPhone : effectiveCallerId,
        to: supSip,
        ringTimeout: 30,
        coachMode: 'false',
        sipHeaders: `parentCallUuid=${body.callUuid},escalationMode=barge_in`,
        callStatusCallbackUrl: `${mpcParticipantStatusUrl}?parentCallUuid=${encodeURIComponent(body.callUuid)}&participantRole=supervisor&targetUserId=${encodeURIComponent(supId)}&actionType=barge_in`,
        callStatusCallbackMethod: 'POST',
        statusCallbackUrl: mpcEventsUrl,
        statusCallbackMethod: 'POST',
        statusCallbackEvents: 'mpc-state-changes,participant-state-changes,add-participant-api-events',
        startMpcOnEnter: 'false',
        endMpcOnExit: 'false',
        enterSound: 'none',
        exitSound: 'none',
      });

      await this.emitCallParticipantsSnapshot(
        body.callUuid,
        {
          event: 'participant_ringing',
          userId: supId,
          name: supName,
          role: 'supervisor',
          mode: 'barge_in',
        },
        updatedLive
      );
      broadcastToSupervisors('live_floor_update', { callUuid: body.callUuid });
      return { success: true, callUuid: body.callUuid, mpcName };
    } catch (err: any) {
      const [, failedLive] = await Promise.all([
        this.userRepository.markAgentAsAvailableIfOnCall(supId, body.callUuid, false),
        this.callDetailsRepository
          .applyAtomicCallUpdate(body.callUuid, {
            markFailedMatch: { match: { userId: supId }, failureReason: 'dial_error' },
            setFields: { pendingAction: null },
          })
          .catch(() => null),
      ]);
      await this.emitCallParticipantsSnapshot(
        body.callUuid,
        {
          event: 'participant_failed',
          userId: supId,
          name: supName,
          role: 'supervisor',
          reason: 'dial_error',
        },
        failedLive
      );
      throw new InternalServerError(this.formatPlivoError(err, 'Failed to connect supervisor to call'));
    }
  }

  @Post('/supervisor/divert-call')
  @Authorized(['supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Manually divert a ringing or active call to an idle agent or supervisor' })
  async divertCall(
    @Body() body: { callUuid: string; targetUserId: string },
    @CurrentUser() currentUser: IUser,
    @Req() req: Request
  ): Promise<any> {
    if (!body?.callUuid || !body?.targetUserId) {
      throw new BadRequestError('callUuid and targetUserId are required');
    }

    const callDoc = await this.callDetailsRepository.getByCallUuid(body.callUuid);
    if (!callDoc) {
      throw new BadRequestError(`Call ${body.callUuid} not found`);
    }
    if (!['ringing', 'connected', 'in-progress', 'held'].includes(String(callDoc.status || '').toLowerCase())) {
      throw new BadRequestError('Only ringing or active calls can be diverted');
    }

    const callerUserId = currentUser?._id?.toString();
    if (callerUserId && body.targetUserId === callerUserId) {
      throw new BadRequestError('Cannot divert a call to yourself');
    }
    const currentOwnerId =
      callDoc.currentAgent?.userid?.toString() || callDoc.agent?.userid?.toString();
    if (currentOwnerId === body.targetUserId) {
      throw new BadRequestError('Target agent is already handling this call');
    }
    const isTargetAlreadyOnCall = Boolean(
      callDoc.participants?.some(
        (p) => p.userId === body.targetUserId && p.status !== 'left' && p.status !== 'failed'
      )
    );
    if (isTargetAlreadyOnCall) {
      throw new BadRequestError('Selected user is already participating in this call');
    }

    const farmerPhone = callDoc.direction === 'outbound' ? callDoc.to : callDoc.from;
    const targetUser = await this.userRepository.findAndMarkSpecificAgentBusy(
      body.targetUserId,
      body.callUuid,
      farmerPhone
    );
    if (!targetUser) {
      throw new BadRequestError('Target agent is not online and idle');
    }

    const targetIdStr = targetUser._id!.toString();
    const targetName = this.formatUserName(targetUser);
    const supName = this.formatUserName(currentUser);
    const prevOwnerName = callDoc.currentAgent?.username || callDoc.agent?.username || 'Agent';
    const prevParticipant = callDoc.participants?.find((p) => p.userId === currentOwnerId && p.status !== 'left');
    const mpcName = callDoc.mpcName || `mpc_${body.callUuid}`;

    try {
      const { effectiveCallerId, mpcEventsUrl, mpcParticipantStatusUrl } = this.resolveCallbackUrls(req);
      const targetRole = targetUser.role === 'supervisor' ? 'supervisor' : 'call_agent';

      const [targetSip, updatedLive] = await Promise.all([
        this.resolveSipEndpoint(targetUser),
        this.callDetailsRepository.applyAtomicCallUpdate(body.callUuid, {
          upsertParticipant: {
            userId: targetIdStr,
            name: targetName,
            email: targetUser.email,
            role: targetRole,
            joinType: 'diverted',
            status: 'ringing',
          },
          setFields: {
            pendingAction: {
              type: 'divert',
              targetUserId: targetIdStr,
              targetName,
              targetRole,
              fromUserId: currentOwnerId,
              fromName: prevOwnerName,
              fromParticipantUuid: prevParticipant?.participantUuid,
              fromLegCallUuid: prevParticipant?.legCallUuid,
              initiatedByUserId: currentUser._id!.toString(),
              initiatedByName: supName,
              initiatedAt: new Date(),
            },
          },
        }),
      ]);

      this.plivoService.addCallParticipant(body.callUuid, targetIdStr);

      await (this.client.multiPartyCalls as any).addParticipant(
        targetRole === 'supervisor' ? 'supervisor' : 'agent',
        {
          friendlyName: mpcName,
          from: effectiveCallerId,
          to: targetSip,
          ringTimeout: 45,
          coachMode: 'false',
          sipHeaders: `parentCallUuid=${body.callUuid},divertFrom=${currentOwnerId || ''}`,
          callStatusCallbackUrl: `${mpcParticipantStatusUrl}?parentCallUuid=${encodeURIComponent(body.callUuid)}&participantRole=${targetRole === 'supervisor' ? 'supervisor' : 'agent'}&targetUserId=${encodeURIComponent(targetIdStr)}&actionType=divert`,
          callStatusCallbackMethod: 'POST',
          statusCallbackUrl: mpcEventsUrl,
          statusCallbackMethod: 'POST',
          statusCallbackEvents: 'mpc-state-changes,participant-state-changes,add-participant-api-events',
          startMpcOnEnter: 'false',
          endMpcOnExit: 'false',
          enterSound: 'none',
          exitSound: 'none',
        }
      );

      await this.emitCallParticipantsSnapshot(
        body.callUuid,
        {
          event: 'participant_ringing',
          userId: targetIdStr,
          name: targetName,
          role: targetRole,
          mode: 'divert',
        },
        updatedLive
      );
      broadcastToSupervisors('live_floor_update', { callUuid: body.callUuid });
      return { success: true, callUuid: body.callUuid, targetName };
    } catch (err: any) {
      const targetRole = targetUser.role === 'supervisor' ? 'supervisor' : 'call_agent';
      const [, failedLive] = await Promise.all([
        this.userRepository.markAgentAsAvailableIfOnCall(targetIdStr, body.callUuid, false),
        this.callDetailsRepository
          .applyAtomicCallUpdate(body.callUuid, {
            markFailedMatch: { match: { userId: targetIdStr }, failureReason: 'dial_error' },
            setFields: { pendingAction: null },
          })
          .catch(() => null),
      ]);
      await this.emitCallParticipantsSnapshot(
        body.callUuid,
        {
          event: 'participant_failed',
          userId: targetIdStr,
          name: targetName,
          role: targetRole,
          reason: 'dial_error',
        },
        failedLive
      );
      throw new InternalServerError(err?.message || 'Failed to divert call');
    }
  }

  @Get('/calls/:callUuid/live-status')
  @Authorized(['call_agent', 'supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Get live participant & escalation status snapshot for a call' })
  async getCallLiveStatus(
    @Param('callUuid') callUuid: string,
    @CurrentUser() currentUser: IUser
  ): Promise<any> {
    const live = await this.callDetailsRepository.getLiveStatusByCallUuid(callUuid);
    if (!live) {
      throw new BadRequestError(`Call ${callUuid} not found`);
    }

    const callerIdStr = currentUser._id!.toString();
    const isAuthorizedParticipant =
      currentUser.role === 'admin' ||
      currentUser.role === 'supervisor' ||
      live.agent?.userid?.toString() === callerIdStr ||
      live.currentAgent?.userid?.toString() === callerIdStr ||
      live.participants?.some((p) => p.userId === callerIdStr);

    if (!isAuthorizedParticipant) {
      throw new ForbiddenError('Not authorized to view status for this call');
    }

    return {
      callUuid,
      status: live.status,
      participants: live.participants || [],
      pendingAction: live.pendingAction || null,
      currentAgent: live.currentAgent || null,
    };
  }

  @Post('/calls/:callUuid/hangup')
  @Authorized(['call_agent', 'supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Hang up active call respecting 2-party and 3-way rules' })
  async hangupCallEndpoint(
    @Param('callUuid') callUuid: string,
    @CurrentUser() currentUser: IUser
  ): Promise<any> {
    const callerIdStr = currentUser._id!.toString();
    const callerName = this.formatUserName(currentUser);
    const callDoc = await this.callDetailsRepository.getByCallUuid(callUuid);

    if (!callDoc) {
      await this.userRepository.markAgentAsAvailableIfOnCall(callerIdStr, callUuid, true).catch(() => { });
      return { success: true, terminatedAll: true };
    }

    const statusLower = String(callDoc.status || '').toLowerCase();
    const terminalStatuses = ['completed', 'canceled', 'failed', 'no-answer', 'busy', 'rejected'];
    if (terminalStatuses.includes(statusLower)) {
      await this.userRepository.markAgentAsAvailableIfOnCall(callerIdStr, callUuid, true).catch(() => { });
      this.plivoService.emitCallEvent(
        callUuid,
        { type: 'mpc_call_ended', callId: callUuid, callUuid, reason: 'already_ended' },
        this.collectParticipantUserIds(callDoc)
      );
      return { success: true, terminatedAll: true, alreadyEnded: true };
    }

    const otherJoinedStaff = (callDoc.participants || []).filter(
      (p) => p.userId !== callerIdStr && p.status === 'joined'
    );

    // 3-way call rule: Supervisor clicking End Call only disconnects Supervisor; Agent + Farmer stay connected
    if (currentUser.role === 'supervisor' && otherJoinedStaff.length > 0) {
      const mpcName = callDoc.mpcName || `mpc_${callUuid}`;
      const selfParticipant = callDoc.participants?.find((p) => p.userId === callerIdStr && p.status !== 'left');

      const updateFields: Partial<CallDetails> = {};
      if (callDoc.currentAgent?.userid?.toString() === callerIdStr) {
        const nextOwner = otherJoinedStaff[0];
        updateFields.currentAgent = {
          userid: ObjectId.isValid(nextOwner.userId) ? new ObjectId(nextOwner.userId) : undefined,
          username: nextOwner.name,
          email: nextOwner.email,
          transcript: callDoc.agent?.transcript || '',
          translation: callDoc.agent?.translation || '',
          detectedLanguage: callDoc.agent?.detectedLanguage || 'unknown',
        };
      }

      this.plivoService.removeCallParticipant(callUuid, callerIdStr);
      const [, , updatedLive] = await Promise.all([
        this.resolveAndKickMpcParticipant(
          callDoc,
          {
            userId: callerIdStr,
            participantUuid: selfParticipant?.participantUuid,
            legCallUuid: selfParticipant?.legCallUuid,
          },
          mpcName
        ),
        this.userRepository.markAgentAsAvailableIfOnCall(callerIdStr, callUuid, true),
        this.callDetailsRepository.applyAtomicCallUpdate(callUuid, {
          markLeftMatch: { userId: callerIdStr },
          ...(Object.keys(updateFields).length > 0 ? { setFields: updateFields } : {}),
          timelineEvent: {
            type: 'participant_left',
            timestamp: new Date(),
            actorUserId: callerIdStr,
            actorName: callerName,
            summary: `${callerName} left the call`,
          },
        }),
      ]);

      await this.emitCallParticipantsSnapshot(
        callUuid,
        {
          event: 'participant_left',
          userId: callerIdStr,
          name: callerName,
          role: currentUser.role,
        },
        updatedLive
      );
      broadcastToSupervisors('live_floor_update', { callUuid });
      return { success: true, terminatedAll: false };
    }

    // 2-party call OR Agent clicking End Call: terminate entire MPC call for all participants
    const wasConnected = ['connected', 'in-progress', 'held'].includes(statusLower);
    await this.stopMpcAndCleanup(callUuid, callDoc, {
      reason: 'hangup_by_user',
      terminalStatus: wasConnected ? 'completed' : 'canceled',
    });
    return { success: true, terminatedAll: true };
  }

  @Post('/calls/:callUuid/route-agent')
  @Authorized(['supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Supervisor routes an active call to an online idle call agent (Forward or 3-Way)' })
  async routeCallToAgent(
    @Param('callUuid') callUuid: string,
    @Body() body: { agentUserId?: string; mode?: 'three_way' | 'forward' },
    @CurrentUser() currentUser: IUser,
    @Req() req: Request
  ): Promise<any> {
    const mode: 'three_way' | 'forward' = body?.mode === 'three_way' ? 'three_way' : 'forward';
    const callDoc = await this.callDetailsRepository.getByCallUuid(callUuid);
    if (!callDoc) {
      throw new BadRequestError(`Call ${callUuid} not found`);
    }
    if (!['ringing', 'connected', 'in-progress', 'held'].includes(String(callDoc.status || '').toLowerCase())) {
      throw new BadRequestError('Only ringing or active calls can be routed to an agent');
    }

    const callerIdStr = currentUser._id!.toString();
    const farmerPhone = callDoc.direction === 'outbound' ? callDoc.to : callDoc.from;

    const activeParticipantIds = new Set(
      (callDoc.participants || [])
        .filter((p) => p.status !== 'left' && p.status !== 'failed')
        .map((p) => p.userId)
    );

    let chosenAgent: IUser | null = null;
    if (body?.agentUserId) {
      if (body.agentUserId === callerIdStr) {
        throw new BadRequestError('Cannot route a call to yourself');
      }
      if (activeParticipantIds.has(body.agentUserId)) {
        throw new BadRequestError('Selected agent is already participating in this call');
      }
      const claimed = await this.userRepository.findAndMarkSpecificAgentBusy(
        body.agentUserId,
        callUuid,
        farmerPhone
      );
      if (!claimed || claimed.role !== 'call_agent') {
        if (claimed && claimed.role !== 'call_agent') {
          await this.userRepository.markAgentAsAvailableIfOnCall(claimed._id!.toString(), callUuid, false);
        }
        throw new BadRequestError('Selected call agent is not currently online and available');
      }
      chosenAgent = claimed;
    } else {
      const allVoice = await this.userRepository.findCallAgentsAndSupervisors();
      const freeAgents = allVoice.filter(
        (u: IUser) =>
          u.role === 'call_agent' &&
          u._id?.toString() !== callerIdStr &&
          !activeParticipantIds.has(u._id?.toString() || '') &&
          Boolean(u.isCallAgentActive) &&
          !u.isBusy &&
          u.agent &&
          u.agent !== 'not_available'
      );
      for (const candidate of freeAgents) {
        const claimed = await this.userRepository.findAndMarkSpecificAgentBusy(
          candidate._id!.toString(),
          callUuid,
          farmerPhone
        );
        if (claimed) {
          chosenAgent = claimed;
          break;
        }
      }
      if (!chosenAgent) {
        throw new BadRequestError('No call agent is currently online and free');
      }
    }

    const targetIdStr = chosenAgent._id!.toString();
    const targetName = this.formatUserName(chosenAgent);
    const callerName = this.formatUserName(currentUser);
    const currentOwnerId = callDoc.currentAgent?.userid?.toString() || callDoc.agent?.userid?.toString();
    const activeFromParticipant =
      callDoc.participants?.find((p) => p.userId === callerIdStr && p.status !== 'left') ||
      callDoc.participants?.find((p) => p.userId === currentOwnerId && p.status !== 'left');
    const fromUserId = activeFromParticipant?.userId || currentOwnerId || callerIdStr;
    const fromName = activeFromParticipant?.name || callerName;
    const mpcName = callDoc.mpcName || `mpc_${callUuid}`;

    try {
      const { effectiveCallerId, mpcEventsUrl, mpcParticipantStatusUrl } = this.resolveCallbackUrls(req);
      const now = new Date();

      const [targetSip, updatedLive] = await Promise.all([
        this.resolveSipEndpoint(chosenAgent),
        this.callDetailsRepository.applyAtomicCallUpdate(callUuid, {
          upsertParticipant: {
            userId: targetIdStr,
            name: targetName,
            email: chosenAgent.email,
            role: 'call_agent',
            joinType: mode === 'forward' ? 'diverted' : 'agent_added',
            status: 'ringing',
          },
          setFields: {
            pendingAction: {
              type: mode === 'forward' ? 'divert' : 'add_agent',
              targetUserId: targetIdStr,
              targetName,
              targetRole: 'call_agent',
              fromUserId,
              fromName,
              fromParticipantUuid: activeFromParticipant?.participantUuid,
              fromLegCallUuid: activeFromParticipant?.legCallUuid,
              initiatedByUserId: callerIdStr,
              initiatedByName: callerName,
              initiatedAt: now,
            },
          },
          timelineEvent: {
            type: 'agent_added',
            timestamp: now,
            actorUserId: callerIdStr,
            actorName: callerName,
            targetUserId: targetIdStr,
            targetName,
            summary:
              mode === 'forward'
                ? `${callerName} initiated forward to Agent ${targetName}`
                : `${callerName} added Agent ${targetName} (3-Way)`,
          },
        }),
      ]);

      this.plivoService.addCallParticipant(callUuid, targetIdStr);

      await (this.client.multiPartyCalls as any).addParticipant('agent', {
        friendlyName: mpcName,
        from: effectiveCallerId,
        to: targetSip,
        ringTimeout: 45,
        coachMode: 'false',
        sipHeaders: `parentCallUuid=${callUuid},routeMode=${mode},divertFrom=${fromUserId}`,
        callStatusCallbackUrl: `${mpcParticipantStatusUrl}?parentCallUuid=${encodeURIComponent(callUuid)}&participantRole=agent&targetUserId=${encodeURIComponent(targetIdStr)}&actionType=${mode === 'forward' ? 'divert' : 'add_agent'}`,
        callStatusCallbackMethod: 'POST',
        statusCallbackUrl: mpcEventsUrl,
        statusCallbackMethod: 'POST',
        statusCallbackEvents: 'mpc-state-changes,participant-state-changes,add-participant-api-events',
        startMpcOnEnter: 'false',
        endMpcOnExit: 'false',
        enterSound: 'none',
        exitSound: 'none',
      });

      await this.emitCallParticipantsSnapshot(
        callUuid,
        {
          event: 'participant_ringing',
          userId: targetIdStr,
          name: targetName,
          role: 'call_agent',
          mode,
        },
        updatedLive
      );
      broadcastToSupervisors('live_floor_update', { callUuid });
      return { success: true, callUuid, targetName, mode };
    } catch (err: any) {
      const [, failedLive] = await Promise.all([
        this.userRepository.markAgentAsAvailableIfOnCall(targetIdStr, callUuid, false),
        this.callDetailsRepository
          .applyAtomicCallUpdate(callUuid, {
            markFailedMatch: { match: { userId: targetIdStr }, failureReason: 'dial_error' },
            setFields: { pendingAction: null },
          })
          .catch(() => null),
      ]);
      await this.emitCallParticipantsSnapshot(
        callUuid,
        {
          event: 'participant_failed',
          userId: targetIdStr,
          name: targetName,
          role: 'call_agent',
          reason: 'dial_error',
        },
        failedLive
      );
      throw new InternalServerError(err?.message || 'Failed to route call to agent');
    }
  }

  @Get('/supervisor/live-stream')
  @Authorized(['supervisor', 'admin'])
  @OpenAPI({ summary: 'Real-time SSE stream for Supervisor Live Team Monitor updates' })
  async subscribeSupervisorLiveStream(
    @Req() req: Request,
    @Res() res: Response,
    @CurrentUser() currentUser: IUser
  ): Promise<any> {
    const userId = currentUser?._id?.toString();
    if (!userId) {
      return res.status(401).send('Unauthorized');
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const unregister = registerSupervisorSse(userId, res);
    res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() })}\n\n`);

    const pingInterval = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(pingInterval);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(pingInterval);
      unregister();
    });

    return res;
  }

  @Get('/supervisor/live-floor')
  @Authorized(['supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Get real-time agent occupancy, idle timers, breaks, and active calls' })
  async getSupervisorLiveFloor() {
    return await this.supervisorAnalyticsService.getLiveFloor();
  }

  @Get('/supervisor/team-analytics')
  @Authorized(['supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Get team performance scorecard, hourly trends, and outcomes' })
  async getSupervisorTeamAnalytics(
    @QueryParam('startDate') startDate?: string,
    @QueryParam('endDate') endDate?: string
  ) {
    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;
    if (start && isNaN(start.getTime())) throw new BadRequestError('Invalid startDate format');
    if (end && isNaN(end.getTime())) throw new BadRequestError('Invalid endDate format');
    return await this.supervisorAnalyticsService.getTeamAnalytics({ startDate: start, endDate: end });
  }

  @Get('/supervisor/agent-analytics/:agentId')
  @Authorized(['supervisor', 'admin'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Get detailed daily/weekly/monthly analytics for a specific agent' })
  async getSupervisorAgentAnalytics(
    @Param('agentId') agentId: string,
    @QueryParam('startDate') startDate?: string,
    @QueryParam('endDate') endDate?: string
  ) {
    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;
    if (start && isNaN(start.getTime())) throw new BadRequestError('Invalid startDate format');
    if (end && isNaN(end.getTime())) throw new BadRequestError('Invalid endDate format');
    return await this.supervisorAnalyticsService.getAgentDetailedAnalytics(agentId, {
      startDate: start,
      endDate: end,
    });
  }

  @Get('/history')
  @HttpCode(200)
  @OpenAPI({ summary: 'Get call history from database' })
  async getHistory(
    @QueryParam('limit') limit: number = 20,
    @QueryParam('offset') offset: number = 0,
    @QueryParam('startDate') startDate?: string,
    @QueryParam('endDate') endDate?: string,
    @QueryParam('status') status?: string,
    @QueryParam('direction') direction?: string,
    @QueryParam('agentId') agentId?: string,
    @QueryParam('escalatedOnly') escalatedOnly?: boolean,
    @QueryParam('divertedOnly') divertedOnly?: boolean,
    @QueryParam('callUuid') callUuid?: string
  ): Promise<Array<{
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
    farmerProfile?: any;
    callDetails?: any;
  }>> {
    try {
      const dbCalls = await this.callDetailsRepository.getHistory({
        limit: Number(limit) || 20,
        offset: Number(offset) || 0,
        startDate,
        endDate,
        status,
        direction,
        agentId,
        escalatedOnly,
        divertedOnly,
        callUuid,
      });

      const myPlivoNumber = appConfig.plivo.plivo_number || '+918031150392';
      const formattedCalls: any[] = [];

      for (const call of dbCalls) {
        let agentUserIdStr = call.agent?.userid ? call.agent.userid.toString() : this.plivoService.getCallAgent(call.callUuid);
        let agentName = call.agent?.username;
        let agentEmail = call.agent?.email;

        if (agentUserIdStr && (!agentName || !agentEmail)) {
          if (/^[0-9a-fA-F]{24}$/.test(agentUserIdStr)) {
            try {
              const agentUser = await this.userRepository.findById(agentUserIdStr);
              if (agentUser) {
                agentName = [agentUser.firstName, agentUser.lastName].filter(Boolean).join(' ') || agentUser.agent || agentUser.email;
                agentEmail = agentUser.email;
              }
            } catch (userErr) {
              console.warn(`[PLIVO-CONTROLLER] Could not resolve user details for agent ${agentUserIdStr}:`, userErr);
            }
          } else {
            agentName = agentName || agentUserIdStr;
          }
        }

        const isOutbound = String(call.direction || '').toLowerCase() === 'outbound';

        formattedCalls.push({
          uuid: call.callUuid,
          from: call.from || (isOutbound ? myPlivoNumber : 'unknown'),
          to: call.to || (isOutbound ? 'unknown' : myPlivoNumber),
          duration: call.duration || 0,
          status: call.status || 'completed',
          startTime: new Date(call.createdAt || call.updatedAt || Date.now()).toISOString(),
          direction: isOutbound ? 'outbound' : (call.direction || 'inbound'),
          agentUserId: agentUserIdStr,
          agentUsername: agentName,
          agentEmail: agentEmail,
          farmerProfile: (call as any).farmerProfile,
          callDetails: {
            caller: call.caller,
            agent: {
              ...call.agent,
              userid: agentUserIdStr,
              username: agentName,
              email: agentEmail
            },
            conversations: call.conversations || [],
            recording: call.recording,
            recordings: call.recordings || (call.recording ? [call.recording] : []),
            queries: call.queries,
            QA_pairs: call.QA_pairs,
            currentAgent: call.currentAgent,
            participants: call.participants || [],
            timelineEvents: call.timelineEvents || [],
            supervisorComments: call.supervisorComments || [],
            wasEscalated: Boolean(call.wasEscalated),
            wasDiverted: Boolean(call.wasDiverted),
            supervisorJoined: Boolean(call.supervisorJoined),
            escalationType: call.escalationType,
          }
        });
      }

      return formattedCalls;
    } catch (error: any) {
      console.error('❌ Error fetching call history:', error);
      throw new InternalServerError('Failed to fetch call history');
    }
  }

  @Post('/calls/:callUuid/comments')
  @Authorized(['supervisor'])
  @HttpCode(200)
  @OpenAPI({ summary: 'Add a supervisor comment to a call and notify other participants' })
  async addCallComment(
    @Param('callUuid') callUuid: string,
    @Body() body: { comment?: string },
    @CurrentUser() currentUser: IUser
  ) {
    const commentText = String(body?.comment || '').trim();
    if (!commentText) {
      throw new BadRequestError('Comment cannot be empty');
    }
    if (commentText.length > 2000) {
      throw new BadRequestError('Comment cannot exceed 2000 characters');
    }

    const callDoc = await this.callDetailsRepository.getByCallUuid(callUuid);
    if (!callDoc) {
      throw new NotFoundError(`Call ${callUuid} not found`);
    }

    const authorUserId = currentUser?._id?.toString();
    if (!authorUserId) {
      throw new ForbiddenError('Authenticated supervisor user is required');
    }

    const authorName = this.formatUserName(currentUser);
    // Notify every participant on the call (agents & any other joined supervisors) excluding the commenting supervisor
    const notifiedUserIds = this.collectParticipantUserIds(callDoc).filter(
      (uid) => uid && uid !== authorUserId && uid !== 'unknown' && uid !== 'agent'
    );

    const now = new Date();
    const commentEntry: CallSupervisorComment = {
      commentId: randomUUID(),
      comment: commentText,
      authorUserId,
      authorName,
      authorEmail: currentUser.email,
      authorRole: currentUser.role,
      notifiedUserIds,
      readByUserIds: [],
      createdAt: now,
    };

    const supervisorComments = await this.callDetailsRepository.addSupervisorComment(callUuid, commentEntry);

    const preview = commentText.length > 140 ? `${commentText.slice(0, 140)}...` : commentText;
    for (const recipientId of notifiedUserIds) {
      sendSseAlertToAgent(recipientId, {
        type: 'supervisor_comment_added',
        callUuid,
        commentId: commentEntry.commentId,
        authorUserId,
        authorName,
        commentPreview: preview,
        createdAt: now.toISOString(),
      });
    }

    return {
      success: true,
      callUuid,
      comment: commentEntry,
      supervisorComments,
    };
  }

  @Get('/comments/notifications')
  @Authorized()
  @HttpCode(200)
  @OpenAPI({ summary: 'Get supervisor comment notifications for the authenticated user' })
  async getSupervisorCommentNotifications(
    @QueryParam('limit') limit: number = 50,
    @CurrentUser() currentUser: IUser
  ) {
    const userId = currentUser?._id?.toString();
    if (!userId) {
      return { notifications: [], unreadCount: 0 };
    }
    return await this.callDetailsRepository.getSupervisorCommentNotifications(userId, Number(limit) || 50);
  }

  @Patch('/comments/notifications/read')
  @Authorized()
  @HttpCode(200)
  @OpenAPI({ summary: 'Mark supervisor comment notifications as read for the authenticated user' })
  async markSupervisorCommentNotificationsRead(
    @Body() body: { callUuid?: string; commentId?: string; markAll?: boolean },
    @CurrentUser() currentUser: IUser
  ) {
    const userId = currentUser?._id?.toString();
    if (!userId) {
      return { success: true };
    }
    await this.callDetailsRepository.markSupervisorCommentRead(userId, body || {});
    return { success: true };
  }

  @Post('/send-message')
  @Authorized()
  @OpenAPI({
    summary: 'Send SMS via BSNL BRPS',
    description: 'Send advisory SMS to farmer mobile number using BSNL Retail Push SMS (BRPS) service',
  })
  @HttpCode(200)
  async sendMessage(
    @Body() body: { destination: string, text: string },
    @Res() res: Response
  ) {
    try {
      if (!body.destination || !body.text) {
        return res.status(400).json({
          success: false,
          error: "destination and text are required parameters"
        });
      }

      const cleanText = body.text.trim();
      if (!cleanText || cleanText.length > 500) {
        return res.status(400).json({
          success: false,
          error: "Message text must be between 1 and 500 characters"
        });
      }

      const result = await this.bsnlSmsService.sendSms(body.destination, cleanText);

      return res.json({
        success: true,
        data: result.data || { messageId: result.messageId },
        messageId: result.messageId,
      });
    } catch (err: any) {
      console.error('[PlivoController] SMS sending error:', err.message);
      return res.status(500).json({
        success: false,
        error: err.message || 'Failed to send SMS via BSNL BRPS'
      });
    }
  }

  @Get('/analytics')
  @Authorized()
  @OpenAPI({
    summary: 'Get call agent analytics',
    description: 'Retrieves analytics data for the authenticated call agent including call statistics, domains, and trends. Only accessible by users with call_agent role.',
  })
  @HttpCode(200)
  async getAgentAnalytics(
    @CurrentUser() user: IUser,
    @QueryParam('startDate') startDate?: string,
    @QueryParam('endDate') endDate?: string
  ): Promise<AgentAnalytics> {
    try {
      if (!isVoiceHandlerRole(user.role)) {
        throw new BadRequestError('Only call agents and supervisors can access their analytics');
      }

      let start: Date | undefined;
      let end: Date | undefined;

      if (startDate) {
        start = new Date(startDate);
        if (isNaN(start.getTime())) {
          throw new BadRequestError('Invalid startDate format');
        }
      }

      if (endDate) {
        end = new Date(endDate);
        if (isNaN(end.getTime())) {
          throw new BadRequestError('Invalid endDate format');
        }
      }

      const analytics = await this.callDetailsRepository.getAgentAnalytics(
        user._id?.toString() || '',
        start,
        end
      );

      return analytics;
    } catch (error: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error getting agent analytics:', error);
      if (error instanceof BadRequestError) {
        throw error;
      }
      throw new InternalServerError('Failed to get agent analytics');
    }
  }

  @Get('/acc-analytics')
  @Authorized()
  @OpenAPI({
    summary: 'Get ACC analytics for admin',
    description: 'Retrieves domain-based call analytics for admin including call statistics by domain, monthly trends, and daily trends. Only accessible by users with admin role.',
  })
  @HttpCode(200)
  async getACCAnalytics(
    @CurrentUser() user: IUser,
    @QueryParam('startDate') startDate?: string,
    @QueryParam('endDate') endDate?: string
  ): Promise<ACCAnalytics> {
    try {
      if (user.role !== 'admin') {
        throw new BadRequestError('Only admins can access ACC analytics');
      }

      let start: Date | undefined;
      let end: Date | undefined;

      if (startDate) {
        start = new Date(startDate);
        if (isNaN(start.getTime())) {
          throw new BadRequestError('Invalid startDate format');
        }
      }

      if (endDate) {
        end = new Date(endDate);
        if (isNaN(end.getTime())) {
          throw new BadRequestError('Invalid endDate format');
        }
      }

      const analytics = await this.callDetailsRepository.getACCAnalytics(
        start,
        end
      );

      return analytics;
    } catch (error: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error getting ACC analytics:', error);
      if (error instanceof BadRequestError) {
        throw error;
      }
      throw new InternalServerError('Failed to get ACC analytics');
    }
  }

  @Get('/acc-queries')
  @Authorized()
  @OpenAPI({ summary: 'Get paginated list of queries asked with domains for a specified time period' })
  async getQueries(
    @QueryParam('startDate') startDate?: string,
    @QueryParam('endDate') endDate?: string,
    @QueryParam('search') search?: string,
    @QueryParam('domain') domain?: string,
    @QueryParam('state') state?: string,
    @QueryParam('district') district?: string,
    @QueryParam('block') block?: string,
    @QueryParam('crop') crop?: string,
    @QueryParam('season') season?: string,
    @QueryParam('limit') limitStr?: string,
    @QueryParam('page') pageStr?: string,
    @CurrentUser() user?: IUser
  ): Promise<any> {
    try {
      if (user?.role !== 'admin' && user?.role !== 'supervisor') {
        throw new BadRequestError('Only admins/moderators/supervisors can access ACC queries');
      }

      let start: Date | undefined;
      let end: Date | undefined;

      if (startDate) {
        start = new Date(startDate);
        if (isNaN(start.getTime())) throw new BadRequestError('Invalid startDate format');
      }
      if (endDate) {
        end = new Date(endDate);
        if (isNaN(end.getTime())) throw new BadRequestError('Invalid endDate format');
      }

      const limit = limitStr ? parseInt(limitStr, 10) : 10;
      const page = pageStr ? parseInt(pageStr, 10) : 1;
      const offset = (page - 1) * limit;

      const { queries, total } = await this.callDetailsRepository.getQueriesByPeriod({
        startDate: start,
        endDate: end,
        search,
        domain,
        state,
        district,
        block,
        crop,
        season,
        limit,
        offset
      });

      const phoneToFarmerCache = new Map<string, any>();
      const enrichedQueries = [];

      for (const qItem of queries) {
        const isTestCall = !qItem.callUuid || qItem.callUuid.startsWith('testing_');
        let phone = isTestCall ? '' : (qItem.from || qItem.metadata?.farmerPhone || '');
        if (phone.toLowerCase() === 'unknown' || phone.toLowerCase() === 'undefined') {
          phone = '';
        }

        // Do not include testing calls or calls where from and to are empty
        if (isTestCall || !phone) {
          continue;
        }

        let farmer: any = null;

        if (phone) {
          if (phoneToFarmerCache.has(phone)) {
            farmer = phoneToFarmerCache.get(phone);
          } else {
            try {
              farmer = await this.callFarmerRepository.findByPhoneNo(phone);
              phoneToFarmerCache.set(phone, farmer);
            } catch (err) {
              console.warn(`[PlivoController] Failed to look up farmer for phone ${phone}:`, err);
            }
          }
        }

        const metadata = qItem.metadata || {};
        const farmerName = isTestCall ? '' : (farmer?.profile?.farmerName || metadata.farmerName || metadata.extracted_name || '');
        const blockName = metadata.extracted_block || farmer?.profile?.blockName || '';
        const stateName = metadata.extracted_state || farmer?.profile?.state || '';
        const districtName = metadata.extracted_district || farmer?.profile?.district || '';
        const cropName = metadata.extracted_crop || farmer?.profile?.primaryCrop || farmer?.profile?.crop || '';

        enrichedQueries.push({
          id: qItem._id ? qItem._id.toString() : '',
          callUuid: qItem.callUuid,
          createdAt: qItem.createdAt,
          phone: maskPhone(phone),
          rawPhone: phone,
          farmerName,
          crop: cropName,
          state: stateName,
          district: districtName,
          block: blockName,
          domain: metadata.standardized_domains?.length ? metadata.standardized_domains : (metadata.extracted_domain || []),
          season: metadata.extracted_season || '',
          question: qItem.question || '',
          answer: qItem.answer || '',
          agri_specialist: qItem.agri_specialist || 'ACC_AGENT',
          authorName: qItem.authorName || '',
          sourceName: qItem.sourceName || '',
          sourceLink: qItem.sourceLink || ''
        });
      }

      return { queries: enrichedQueries, total };
    } catch (error: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error getting ACC queries:', error);
      if (error instanceof BadRequestError) throw error;
      throw new InternalServerError('Failed to get ACC queries');
    }
  }

  @Get('/download-acc-queries')
  @Authorized()
  @OpenAPI({ summary: 'Download all queries asked with domains for a specified time period as a CSV' })
  async downloadQueries(
    @Res() res: Response,
    @QueryParam('startDate') startDate?: string,
    @QueryParam('endDate') endDate?: string,
    @QueryParam('search') search?: string,
    @QueryParam('domain') domain?: string,
    @QueryParam('state') state?: string,
    @QueryParam('district') district?: string,
    @QueryParam('block') block?: string,
    @QueryParam('crop') crop?: string,
    @QueryParam('season') season?: string,
    @CurrentUser() user?: IUser
  ): Promise<any> {
    try {
      if (user?.role !== 'admin' && user?.role !== 'supervisor') {
        throw new BadRequestError('Only admins/moderators/supervisors can access ACC queries download');
      }

      let start: Date | undefined;
      let end: Date | undefined;

      if (startDate) {
        start = new Date(startDate);
        if (isNaN(start.getTime())) throw new BadRequestError('Invalid startDate format');
      }
      if (endDate) {
        end = new Date(endDate);
        if (isNaN(end.getTime())) throw new BadRequestError('Invalid endDate format');
      }

      const { queries } = await this.callDetailsRepository.getQueriesByPeriod({
        startDate: start,
        endDate: end,
        search,
        domain,
        state,
        district,
        block,
        crop,
        season
      });

      const csvHeaders = [
        'Call UUID',
        'Call Date',
        'Farmer Phone',
        'Farmer Name',
        'Crop',
        'State',
        'District',
        'Block',
        'Domain',
        'Season',
        'Question',
        'Answer',
        'Author Name',
        'Source Name',
        'Source Link'
      ];

      const escapeCSV = (field: any) => {
        if (field === null || field === undefined) return '""';
        let str = String(field).replace(/"/g, '""');
        if (/[",\n\r]/.test(str)) {
          str = `"${str}"`;
        }
        return str;
      };

      const csvRows = [csvHeaders.join(',')];
      const phoneToFarmerCache = new Map<string, any>();

      for (const qItem of queries) {
        const isTestCall = !qItem.callUuid || qItem.callUuid.startsWith('testing_');
        let phone = isTestCall ? '' : (qItem.from || qItem.metadata?.farmerPhone || '');
        if (phone.toLowerCase() === 'unknown' || phone.toLowerCase() === 'undefined') {
          phone = '';
        }

        // Do not include testing calls or calls where from and to are empty
        if (isTestCall || !phone) {
          continue;
        }

        let farmer: any = null;

        if (phone) {
          if (phoneToFarmerCache.has(phone)) {
            farmer = phoneToFarmerCache.get(phone);
          } else {
            try {
              farmer = await this.callFarmerRepository.findByPhoneNo(phone);
              phoneToFarmerCache.set(phone, farmer);
            } catch (err) {
              console.warn(`[PlivoController] CSV Lookup Failed for ${phone}:`, err);
            }
          }
        }

        const metadata = qItem.metadata || {};
        const farmerName = isTestCall ? '' : (farmer?.profile?.farmerName || metadata.farmerName || metadata.extracted_name || '');
        const blockName = metadata.extracted_block || farmer?.profile?.blockName || '';
        const stateName = metadata.extracted_state || farmer?.profile?.state || '';
        const districtName = metadata.extracted_district || farmer?.profile?.district || '';
        const cropName = metadata.extracted_crop || farmer?.profile?.primaryCrop || farmer?.profile?.crop || '';

        const domainStr = Array.isArray(metadata.extracted_domain)
          ? metadata.extracted_domain.join('; ')
          : (metadata.extracted_domain || (Array.isArray(metadata.standardized_domains) ? metadata.standardized_domains.join('; ') : ''));

        const row = [
          escapeCSV(qItem.callUuid),
          escapeCSV(qItem.createdAt ? (qItem.createdAt instanceof Date ? qItem.createdAt.toISOString() : new Date(qItem.createdAt).toISOString()) : ''),
          escapeCSV(maskPhone(phone)),
          escapeCSV(farmerName),
          escapeCSV(cropName),
          escapeCSV(stateName),
          escapeCSV(districtName),
          escapeCSV(blockName),
          escapeCSV(domainStr),
          escapeCSV(metadata.extracted_season || ''),
          escapeCSV(stripMarkdown(qItem.question || '')),
          escapeCSV(stripMarkdown(qItem.answer || '')),
          escapeCSV(qItem.authorName || ''),
          escapeCSV(qItem.sourceName || ''),
          escapeCSV(qItem.sourceLink || '')
        ];
        csvRows.push(row.join(','));
      }

      const csvString = csvRows.join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=acc_queries_${Date.now()}.csv`);
      res.status(200).send(csvString);
      return res;
    } catch (error: any) {
      console.error('❌ [PLIVO-CONTROLLER] Error exporting ACC queries:', error);
      if (error instanceof BadRequestError) throw error;
      throw new InternalServerError('Failed to export ACC queries');
    }
  }

  @Get('/agent-credentials')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Get current call agent Plivo SIP endpoint credentials from database' })
  async getAgentCredentials(@CurrentUser() currentUser: IUser) {
    const latestUser = currentUser?._id
      ? await this.userRepository.findById(currentUser._id.toString())
      : currentUser;

    let agentNumber = latestUser?.agent || currentUser?.agent;

    if (!agentNumber || agentNumber === 'not_available') {
      if (isVoiceHandlerRole(latestUser?.role) || isVoiceHandlerRole(currentUser?.role)) {
        agentNumber = 'agent_1';
      } else {
        return {
          username: '',
          password: '',
          streamUrl: appConfig.plivo.streamUrl,
        };
      }
    }

    const cred = await this.plivoCredentialsRepository.findByAgentNumber(agentNumber);
    const fallbackUsername = process.env.VITE_PLIVO_ENDPOINT_USERNAME || process.env.PLIVO_ENDPOINT_USERNAME || 'annamuser1293525305518427216';
    const fallbackPassword = process.env.VITE_PLIVO_ENDPOINT_PASSWORD || process.env.PLIVO_ENDPOINT_PASSWORD || 'testing@annam26';

    return {
      username: cred?.username || fallbackUsername,
      password: cred?.password || fallbackPassword,
      streamUrl: appConfig.plivo.streamUrl,
    };
  }

  @Get('/credentials/all')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Get all Plivo endpoint credentials (Call Centre Managers only)' })
  async getAllCredentials(@CurrentUser() currentUser: IUser) {
    if (currentUser?.role !== 'admin' || !currentUser?.Call_centre_manager) {
      throw new ForbiddenError('Only a Call Centre Manager can access Plivo endpoints management');
    }
    const creds = await this.plivoCredentialsRepository.getAllAgentCredentials();
    return creds;
  }

  @Get('/credentials/next-agent-number')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Get next auto-incremented agent number for Plivo endpoint creation' })
  async getNextAgentNumber(@CurrentUser() currentUser: IUser) {
    if (currentUser?.role !== 'admin' || !currentUser?.Call_centre_manager) {
      throw new ForbiddenError('Only a Call Centre Manager can access Plivo endpoints management');
    }
    const nextAgentNumber = await this.plivoCredentialsRepository.getNextAgentNumber();
    return { nextAgentNumber };
  }

  @Post('/credentials')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Create or update a Plivo endpoint credential' })
  async upsertCredential(
    @CurrentUser() currentUser: IUser,
    @Body() body: { agentNumber?: string; username: string; password: string }
  ) {
    if (currentUser?.role !== 'admin' || !currentUser?.Call_centre_manager) {
      throw new ForbiddenError('Only a Call Centre Manager can edit Plivo endpoints');
    }
    if (!body.username || !body.password) {
      throw new BadRequestError('username and password are required');
    }
    const agentNum = body.agentNumber ? body.agentNumber.trim() : await this.plivoCredentialsRepository.getNextAgentNumber();
    const result = await this.plivoCredentialsRepository.upsertAgentCredential(
      agentNum,
      body.username.trim(),
      body.password.trim()
    );
    return { success: true, credential: result };
  }

  @Put('/credentials/:agentNumber')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Update a specific Plivo endpoint credential' })
  async updateCredential(
    @CurrentUser() currentUser: IUser,
    @Param('agentNumber') agentNumber: string,
    @Body() body: { username: string; password: string }
  ) {
    if (currentUser?.role !== 'admin' || !currentUser?.Call_centre_manager) {
      throw new ForbiddenError('Only a Call Centre Manager can edit Plivo endpoints');
    }
    if (!body.username || !body.password) {
      throw new BadRequestError('username and password are required');
    }
    const result = await this.plivoCredentialsRepository.upsertAgentCredential(
      agentNumber.trim(),
      body.username.trim(),
      body.password.trim()
    );
    return { success: true, credential: result };
  }

  @Delete('/credentials/:agentNumber')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Delete a Plivo endpoint credential' })
  async deleteCredential(
    @CurrentUser() currentUser: IUser,
    @Param('agentNumber') agentNumber: string
  ) {
    if (currentUser?.role !== 'admin' || !currentUser?.Call_centre_manager) {
      throw new ForbiddenError('Only a Call Centre Manager can delete Plivo endpoints');
    }
    const deleted = await this.plivoCredentialsRepository.deleteCredential(agentNumber.trim());
    return { success: deleted };
  }

  @Post('/cron/test-email')
  @HttpCode(200)
  @Authorized()
  @OpenAPI({ summary: 'Trigger a test cron alert email to verify Zoho SMTP delivery' })
  async triggerTestCronEmail(@CurrentUser() currentUser: IUser): Promise<any> {
    if (currentUser?.role !== 'admin' && !currentUser?.Call_centre_manager) {
      throw new ForbiddenError('Only an admin or Call Centre Manager can trigger a test cron email');
    }
    const recipients = getCronNotificationEmails();
    if (!recipients || recipients.length === 0) {
      throw new BadRequestError('No cron notification email configured in .env (CRON_NOTIFICATION_EMAIL / NOTIFICATION_EMAIL)');
    }
    const template = buildCronTestEmailTemplate(recipients.join(', '));
    const sent = await sendEmailNotification(recipients, template.subject, template.text, template.html);
    return {
      success: sent,
      recipients,
      timestamp: new Date().toISOString(),
      message: sent
        ? `Test email dispatched successfully to ${recipients.join(', ')}`
        : 'Failed to dispatch test email. Check server logs for SMTP errors.',
    };
  }
}
