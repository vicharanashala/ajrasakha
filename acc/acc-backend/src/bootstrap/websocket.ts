import { WebSocketServer, WebSocket } from 'ws';
import { IncomingMessage, Server } from 'http';
import { PLIVO_TYPES } from '../modules/plivo/types.js';
import type { PlivoService, StreamSpeakerRole } from '../modules/plivo/services/PlivoService.js';
import { getContainer } from './loadModules.js';
import { GLOBAL_TYPES } from '#root/types.js';
import type { UserService } from '#root/modules/user/services/UserService.js';
import type { ICallDetailsRepository } from '#shared/database/interfaces/ICallDetailsRepository.js';
import type { IUserRepository } from '#shared/database/interfaces/IUserRepository.js';
import { getFromContainer } from 'routing-controllers';
import { FirebaseAuthService } from '#root/modules/auth/services/FirebaseAuthService.js';
import { logger, maskPhone } from '#root/utils/logger.js';

// Debounce audio transcription errors to max 1 log per 10 seconds per call
const lastAudioErrorMap = new Map<string, number>();
const AUDIO_ERROR_DEBOUNCE_MS = 20000;

export const initWebSocket = (server: Server) => {
  const wss = new WebSocketServer({
    server,
    path: '/plivo-stream',
  });

  // 30-second ping/pong heartbeat to prevent idle proxy/Cloud Run terminations
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((client: any) => {
      if (client.isAlive === false) {
        return client.terminate();
      }
      client.isAlive = false;
      client.ping();
    });
  }, 30000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  const plivoService = getContainer().get<PlivoService>(PLIVO_TYPES.PlivoService);
  const userService = getContainer().get<UserService>(GLOBAL_TYPES.UserService);
  const callDetailsRepository = getContainer().get<ICallDetailsRepository>(PLIVO_TYPES.CallDetailsRepository);
  const userRepository = getContainer().get<IUserRepository>(GLOBAL_TYPES.UserRepository);

  const sendTargeted = (targetCallId: string, payload: any, extraRecipientIds?: string[]) => {
    const recipientIds = plivoService.getCallRecipients(targetCallId);
    if (Array.isArray(extraRecipientIds)) {
      for (const id of extraRecipientIds) {
        if (id) recipientIds.add(String(id));
      }
    }
    let recipientCount = 0;

    Array.from(wss.clients).forEach((client: any) => {
      if (client.readyState === 1 && !client.isMediaStream) {
        const isTargetParticipant = Boolean(
          recipientIds.size > 0 &&
          ((client.userId && recipientIds.has(client.userId)) ||
            (client.agentNumber && recipientIds.has(client.agentNumber)))
        );

        // Deliver strictly to the active participants on this call to guarantee zero cross-talk
        if (isTargetParticipant) {
          try {
            client.send(JSON.stringify(payload));
            recipientCount++;
          } catch (sendErr) {
            console.warn('[WEBSOCKET] Error sending message to client:', sendErr);
          }
        }
      }
    });

    return recipientCount;
  };

  plivoService.registerCallEventBroadcaster((callUuid, payload, extraRecipientIds) =>
    sendTargeted(callUuid, payload, extraRecipientIds),
  );

  wss.on('connection', async (ws: WebSocket, req: IncomingMessage) => {
    console.log('🔌 Plivo stream connected');

    (ws as any).isAlive = true;
    (ws as any).isMediaStream = false;
    ws.on('pong', () => {
      (ws as any).isAlive = true;
    });

    let callId = Date.now().toString();
    let isMediaStream = false;
    let isCallEnded = false;
    let streamKey = 'inbound';
    let streamSpeaker: StreamSpeakerRole = 'caller';
    let streamSpeakerName: string | undefined = undefined;
    let isPrimaryCallStream = false;

    const parseQueryParams = (rawUrl: string): Record<string, string> => {
      const result: Record<string, string> = {};
      const qIdx = rawUrl.indexOf('?');
      if (qIdx === -1) return result;
      const params = new URLSearchParams(rawUrl.slice(qIdx + 1));
      params.forEach((v, k) => {
        result[k] = v;
      });
      return result;
    };

    const parseExtraHeaders = (rawHeaders: any): Record<string, string> => {
      const result: Record<string, string> = {};
      if (!rawHeaders) return result;
      if (typeof rawHeaders === 'string') {
        for (const pair of rawHeaders.split(',')) {
          const eqIdx = pair.indexOf('=');
          if (eqIdx > 0) {
            result[pair.slice(0, eqIdx).trim()] = pair.slice(eqIdx + 1).trim();
          }
        }
      } else if (typeof rawHeaders === 'object') {
        for (const [k, v] of Object.entries(rawHeaders)) {
          if (v !== undefined && v !== null) result[k] = String(v);
        }
      }
      return result;
    };

    // Authenticate client if token query param is provided
    try {
      const reqUrl = req.url || '';
      const qParams = parseQueryParams(reqUrl);
      if (qParams.token) {
        const firebaseAuthService = getFromContainer(FirebaseAuthService);
        const decodedUser = await firebaseAuthService.getCurrentUserFromToken(qParams.token, {
          sessionId: qParams.sessionId,
          enforceSession: true,
        });
        if (decodedUser) {
          (ws as any).userId = decodedUser._id?.toString() || null;
          (ws as any).agentNumber = decodedUser.agent || null;
          (ws as any).userRole = decodedUser.role || null;
          console.log(`[WEBSOCKET] Client authenticated: userId=${(ws as any).userId}, agent=${(ws as any).agentNumber}, role=${(ws as any).userRole}`);
        }
      }
    } catch (authError: any) {
      console.warn('[WEBSOCKET] Token/session authentication rejected:', authError.message || authError);
      try {
        ws.close(4001, 'Session invalid or expired');
      } catch {}
      return;
    }

    const handleCallEnd = async (): Promise<number> => {
      if (!isMediaStream || isCallEnded) return -1;
      isCallEnded = true;

      try {
        const res = await plivoService.finalizeTrackStream(callId.toString(), streamKey);
        if (res.originalText.trim() || res.translatedText.trim()) {
          sendTargeted(callId.toString(), {
            type: 'transcript',
            callId,
            text: res.originalText || res.translatedText || '',
            originalText: res.originalText,
            translatedText: res.translatedText,
            track: res.track,
            speaker: res.speaker,
            ...(res.speakerName ? { speakerName: res.speakerName } : {}),
            timestamp: new Date().toISOString()
          });
        }
      } catch (finalChunkError: any) {
        logger.error({
          stage: 'CALL_STREAMING',
          callUuid: callId.toString(),
          message: `Final chunk processing failed for ${streamKey}`,
          error: finalChunkError.message,
          stack: finalChunkError.stack,
        });
      }

      const remainingStreams = plivoService.decrementMediaWsCount(callId.toString());
      if (remainingStreams > 0) {
        console.log(`🔌 [WEBSOCKET] Closed secondary stream ${streamKey} for call ${callId} (${remainingStreams} streams still active)`);
        return remainingStreams;
      }

      try {
        await plivoService.processRemainingAudio(callId.toString());
      } catch (remErr: any) {
        logger.warn(`[WEBSOCKET] Residual audio finalize warning for ${callId}:`, remErr?.message || remErr);
      }

      try {
        const isOutbound = plivoService.getCallDirection(callId.toString()) === 'outbound';
        const { callerTrack, agentTrack } = plivoService.getTrackRoles(callId.toString());

        const finalCallerTranscript = plivoService.getTranscript(callId.toString(), callerTrack);
        const finalCallerTranslation = plivoService.getTranslation(callId.toString(), callerTrack);
        const finalAgentTranscript = plivoService.getTranscript(callId.toString(), agentTrack);
        const finalAgentTranslation = plivoService.getTranslation(callId.toString(), agentTrack);

        console.log(`[BACKEND LOG] Complete Call Summary (${isOutbound ? 'Outbound' : 'Inbound'}):`);
        console.log(`Farmer (${callerTrack}): ${finalCallerTranscript} [Translation: ${finalCallerTranslation}]`);
        console.log(`Expert (${agentTrack}): ${finalAgentTranscript} [Translation: ${finalAgentTranslation}]`);

        sendTargeted(callId.toString(), {
          type: 'call_end',
          callId,
          finalTranscript: `Farmer: ${finalCallerTranscript}\nExpert: ${finalAgentTranscript}`,
          originalText: `Farmer: ${finalCallerTranscript}\nExpert: ${finalAgentTranscript}`,
          translatedText: `Farmer: ${finalCallerTranslation}\nExpert: ${finalAgentTranslation}`,
          caller: {
            transcript: finalCallerTranscript,
            translation: finalCallerTranslation,
            detectedLanguage: plivoService.getDetectedLanguage(callId.toString(), callerTrack)
          },
          agent: {
            transcript: finalAgentTranscript,
            translation: finalAgentTranslation,
            detectedLanguage: plivoService.getDetectedLanguage(callId.toString(), agentTrack)
          },
          timestamp: new Date().toISOString()
        });
      } catch (finalError: any) {
        logger.error({
          stage: 'CALL_STREAMING',
          callUuid: callId.toString(),
          message: 'Final transcript failed',
          error: finalError.message,
          stack: finalError.stack,
        });
      }

      let agentUserId = plivoService.getCallAgent(callId.toString());
      const recipientIds = new Set<string>(plivoService.getCallRecipients(callId.toString()));
      if (!agentUserId) {
        // Fallback: recover agent from DB if memory had a cache miss across Cloud Run instances
        try {
          const doc = await callDetailsRepository.getByCallUuid(callId.toString());
          if (doc?.agent?.userid) {
            agentUserId = doc.agent.userid.toString();
            recipientIds.add(agentUserId);
          }
          if (doc?.currentAgent?.userid) {
            recipientIds.add(doc.currentAgent.userid.toString());
          }
          if (Array.isArray(doc?.participants)) {
            for (const p of doc.participants) {
              if (p.userId && p.status !== 'left' && p.status !== 'failed') {
                recipientIds.add(p.userId);
              }
            }
          }
          if (!agentUserId) {
            const assignedUser = await userRepository.findByCurrentCallUuid(callId.toString());
            if (assignedUser) {
              agentUserId = assignedUser._id.toString();
              recipientIds.add(agentUserId);
            }
          }
        } catch (recoverErr) {
          console.warn(`[WEBSOCKET] Failed to recover agent for call ${callId} at call end:`, recoverErr);
        }
      }

      try {
        await plivoService.saveCallDetails(callId.toString());
      } catch (saveError: any) {
        logger.error({
          stage: 'CALL_PERSISTENCE',
          callUuid: callId.toString(),
          agentUserId,
          message: 'Failed to save call details at call end',
          error: saveError.message,
          stack: saveError.stack,
        });
      } finally {
        try {
          plivoService.clearTranscript(callId.toString());
        } catch (clearError: any) {
          logger.error({
            stage: 'CALL_STREAMING',
            callUuid: callId.toString(),
            message: 'Failed to clear transcript',
            error: clearError.message,
            stack: clearError.stack,
          });
        }
        lastAudioErrorMap.delete(callId.toString());
      }

      if (recipientIds.size > 0) {
        for (const uid of recipientIds) {
          try {
            console.log(`♻️ [WEBSOCKET] Marking participant ${uid} as available if still on call ${callId}`);
            await userRepository.markAgentAsAvailableIfOnCall(uid, callId.toString(), true);
          } catch (error: any) {
            logger.error({
              stage: 'AGENT_LIFECYCLE',
              callUuid: callId.toString(),
              agentUserId: uid,
              message: `Failed to mark participant ${uid} as available (call ended)`,
              error: error.message,
              stack: error.stack,
            });
          }
        }
      } else {
        console.log(`⚠️ [WEBSOCKET] No agent mapped to call ${callId.toString()}`);
      }
      return 0;
    };

    ws.on('message', async (data: Buffer) => {
      try {
        const msg = JSON.parse(data.toString());

        if (msg.event === 'start') {
          isMediaStream = true;
          (ws as any).isMediaStream = true;
          const rawStreamCallId = msg.start.callId;
          const reqParams = parseQueryParams(req.url || '');
          const extraHdrs = parseExtraHeaders(msg.start.extraHeaders);
          const legMeta = plivoService.getLegSpeaker(rawStreamCallId);

          let resolvedCallId =
            reqParams.parentCallUuid ||
            extraHdrs.parentCallUuid ||
            legMeta?.parentCallUuid ||
            plivoService.resolveParentCallUuid(rawStreamCallId);

          let recoveredDoc: any = null;
          if (resolvedCallId === rawStreamCallId && !reqParams.parentCallUuid && !extraHdrs.parentCallUuid && !legMeta) {
            try {
              const parentByCustomerLeg = await callDetailsRepository.getByCustomerLegUuid(rawStreamCallId);
              if (parentByCustomerLeg?.callUuid) {
                resolvedCallId = parentByCustomerLeg.callUuid;
                recoveredDoc = parentByCustomerLeg;
                plivoService.mapLegToParent(rawStreamCallId, resolvedCallId);
              } else {
                const parentByParticipantLeg = await callDetailsRepository.getByParticipantLegUuid(rawStreamCallId);
                if (parentByParticipantLeg?.callUuid) {
                  resolvedCallId = parentByParticipantLeg.callUuid;
                  recoveredDoc = parentByParticipantLeg;
                  plivoService.mapLegToParent(rawStreamCallId, resolvedCallId);
                }
              }
            } catch (e) {
              // ignore lookup failure
            }
          }

          callId = resolvedCallId;

          const rawSpeaker = reqParams.speaker || extraHdrs.speaker || legMeta?.speaker;
          if (rawSpeaker === 'supervisor' || rawSpeaker === 'agent' || rawSpeaker === 'caller') {
            streamSpeaker = rawSpeaker;
          } else if (recoveredDoc?.participants) {
            const matchedP = recoveredDoc.participants.find((p: any) => p.legCallUuid === rawStreamCallId);
            if (matchedP) {
              streamSpeaker = matchedP.role === 'supervisor' ? 'supervisor' : 'agent';
              streamSpeakerName = matchedP.name;
            } else {
              streamSpeaker = 'caller';
            }
          } else {
            streamSpeaker = 'caller';
          }

          streamSpeakerName = reqParams.speakerName || extraHdrs.speakerName || legMeta?.speakerName || streamSpeakerName;
          streamKey =
            streamSpeaker === 'caller'
              ? 'inbound'
              : streamSpeaker === 'supervisor'
                ? `supervisor_${rawStreamCallId}`
                : `agent_${rawStreamCallId}`;
          isPrimaryCallStream = streamSpeaker === 'caller' || (callId === rawStreamCallId && streamKey !== `supervisor_${rawStreamCallId}`);

          plivoService.registerLegSpeaker(rawStreamCallId, {
            parentCallUuid: callId,
            speaker: streamSpeaker,
            speakerName: streamSpeakerName,
            userId: reqParams.userId || extraHdrs.userId || legMeta?.userId,
          });
          plivoService.incrementMediaWsCount(callId);
          console.log('📞 Call started:', msg.start, 'resolvedCallId:', callId, 'speaker:', streamSpeaker, 'streamKey:', streamKey);

          // Database fallback for cross-instance agent & participant mapping
          let assignedAgentId = plivoService.getCallAgent(callId);
          if (!assignedAgentId) {
            console.log(`🔍 [WEBSOCKET] Cache miss in memory for call ${callId}. Querying DB fallback...`);
            try {
              let recoveredAgentUserId: string | undefined;
              let recoveredAgentNumber: string | undefined;
              let recoveredFrom: string | undefined;
              let recoveredTo: string | undefined;
              let recoveredDirection: 'inbound' | 'outbound' = 'inbound';
              let recoveredStreamOnCustomerLeg = true;
              let recoveredStartTime = new Date();

              const callDoc = await callDetailsRepository.getByCallUuid(callId);
              if (callDoc) {
                recoveredFrom = callDoc.from;
                recoveredTo = callDoc.to;
                recoveredDirection = (callDoc.direction as any) || 'inbound';
                recoveredStreamOnCustomerLeg = recoveredDirection === 'outbound'
                  ? Boolean(callDoc.mpcName || callDoc.customerLegUuid)
                  : true;
                if (callDoc.createdAt) recoveredStartTime = new Date(callDoc.createdAt);
                if (callDoc.currentAgent?.userid) {
                  recoveredAgentUserId = callDoc.currentAgent.userid.toString();
                  recoveredAgentNumber = callDoc.currentAgent.username;
                } else if (callDoc.agent?.userid) {
                  recoveredAgentUserId = callDoc.agent.userid.toString();
                  recoveredAgentNumber = callDoc.agent.username;
                }
                if (Array.isArray(callDoc.participants)) {
                  for (const p of callDoc.participants) {
                    if (p.userId && p.status !== 'left' && p.status !== 'failed') {
                      plivoService.addCallParticipant(callId, p.userId);
                    }
                  }
                }
              }

              if (!recoveredAgentUserId) {
                const assignedUser = await userRepository.findByCurrentCallUuid(callId);
                if (assignedUser) {
                  recoveredAgentUserId = assignedUser._id.toString();
                  recoveredAgentNumber = assignedUser.agent;
                  recoveredFrom = assignedUser.currentCallPhoneNumber || recoveredFrom;
                }
              }

              if (recoveredAgentUserId) {
                console.log(`✅ [WEBSOCKET] Successfully recovered agent ${recoveredAgentUserId} (${recoveredAgentNumber || 'unknown'}) from DB for call ${callId}`);
                plivoService.registerCall(callId, {
                  from: recoveredFrom,
                  to: recoveredTo,
                  agentUserId: recoveredAgentUserId,
                  agentNumber: recoveredAgentNumber,
                  direction: recoveredDirection,
                  streamOnCustomerLeg: recoveredStreamOnCustomerLeg,
                  startTime: recoveredStartTime,
                });
                assignedAgentId = recoveredAgentUserId;
              } else {
                console.warn(`⚠️ [WEBSOCKET] Could not recover agent from DB for call ${callId}`);
              }
            } catch (dbFallbackErr: any) {
              logger.error({
                stage: 'CALL_STREAMING',
                callUuid: callId.toString(),
                message: `Error during DB fallback agent recovery for call ${callId}`,
                error: dbFallbackErr.message,
                stack: dbFallbackErr.stack,
              });
            }
          }

          plivoService.initializeLegStream(callId, streamKey, streamSpeaker, streamSpeakerName, (result) => {
            const transcriptMessage = {
              type: 'transcript',
              callId,
              text: result.originalText || result.translatedText || '',
              originalText: result.originalText,
              translatedText: result.translatedText,
              detectedLanguage: result.detectedLanguage,
              track: result.track,
              speaker: result.speaker,
              ...(result.speakerName ? { speakerName: result.speakerName } : {}),
              timestamp: new Date().toISOString()
            };

            const clientCount = sendTargeted(callId, transcriptMessage);
            console.log(`[BACKEND] Transcript (${result.speaker}) sent to ${clientCount} targeted frontend clients`);
          });

          if (isPrimaryCallStream) {
            sendTargeted(callId, {
              type: 'call_start',
              callId,
              speaker: streamSpeaker,
              data: msg.start
            });
          }
        }

        if (msg.event === 'media') {
          const track = msg.media.track || 'inbound';
          // All participant legs stream audioTrack="inbound" for true speaker isolation
          if (track !== 'inbound') return;
          const audioBuffer = Buffer.from(msg.media.payload, 'base64');
          plivoService.transcribeAudio(audioBuffer, callId, streamKey).catch((transcribeError: any) => {
            const now = Date.now();
            const lastLogTime = lastAudioErrorMap.get(callId.toString()) || 0;
            if (now - lastLogTime >= AUDIO_ERROR_DEBOUNCE_MS) {
              lastAudioErrorMap.set(callId.toString(), now);
              logger.error({
                stage: 'CALL_STREAMING',
                callUuid: callId.toString(),
                track,
                message: 'Audio transcription failed during call streaming',
                error: transcribeError.message,
                stack: transcribeError.stack,
              });
            }
            sendTargeted(callId, {
              type: 'transcription_error',
              callId,
              error: transcribeError.message
            });
          });
        }


        if (msg.event === 'stop') {
          await handleCallEnd();
        }
      } catch (err) {
        console.log('⚠️ Non-JSON message received or parsing error');
      }
    });

    ws.on('close', async () => {
      console.log('❌ Stream disconnected');

      if (isMediaStream) {
        const remaining = await handleCallEnd();
        if (remaining === 0) {
          sendTargeted(callId.toString(), {
            type: 'call_disconnected',
            callId,
            timestamp: new Date().toISOString()
          });
        }
      }
    });

    ws.on('error', (err: any) => {
      logger.error({
        stage: 'CALL_STREAMING',
        callUuid: callId.toString(),
        message: 'WebSocket stream error',
        error: err.message,
        stack: err.stack,
      });
    });
  });
};
