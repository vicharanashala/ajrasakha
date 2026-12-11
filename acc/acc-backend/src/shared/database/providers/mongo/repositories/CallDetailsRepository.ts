import { inject, injectable } from 'inversify';
import { Collection, ClientSession, ObjectId } from 'mongodb';
import { InternalServerError } from 'routing-controllers';
import { MongoDatabase } from '../MongoDatabase.js';
import { GLOBAL_TYPES } from '#root/types.js';
import type {
  ICallDetailsRepository,
  CallDetails,
  CallQuery,
  CallParticipantEntry,
  CallParticipantMatch,
  CallAtomicMutation,
  CallTimelineEvent,
  AgentAnalytics,
  ACCAnalytics,
} from '#shared/database/interfaces/ICallDetailsRepository.js';

const LIVE_STATUS_PROJECTION = {
  callUuid: 1,
  mpcName: 1,
  status: 1,
  direction: 1,
  participants: 1,
  pendingAction: 1,
  currentAgent: 1,
  'agent.userid': 1,
  'agent.username': 1,
  'agent.email': 1,
  wasEscalated: 1,
  wasDiverted: 1,
  supervisorJoined: 1,
};

function stripUndefined<T>(value: T): T {
  if (value === null || value === undefined || value instanceof Date || value instanceof ObjectId) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.filter((item) => item !== undefined).map(stripUndefined) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function toPipelineLiteral(value: any): any {
  const clean = stripUndefined(value);
  if (clean === null || typeof clean !== 'object' || clean instanceof Date || clean instanceof ObjectId) {
    return clean;
  }
  return { $literal: clean };
}

function buildParticipantElemMatch(match: CallParticipantMatch): Record<string, any> | null {
  const orClauses: Record<string, any>[] = [];
  if (match.participantUuid) orClauses.push({ participantUuid: match.participantUuid });
  if (match.legCallUuid) orClauses.push({ legCallUuid: match.legCallUuid });
  if (match.userId) orClauses.push({ userId: match.userId });
  if (orClauses.length === 0) return null;
  return {
    status: match.status ? match.status : { $nin: ['left', 'failed'] },
    ...(orClauses.length === 1 ? orClauses[0] : { $or: orClauses }),
  };
}

function buildParticipantPipelineCond(match: CallParticipantMatch): any {
  const idClauses: any[] = [];
  if (match.participantUuid) idClauses.push({ $eq: ['$$p.participantUuid', match.participantUuid] });
  if (match.legCallUuid) idClauses.push({ $eq: ['$$p.legCallUuid', match.legCallUuid] });
  if (match.userId) idClauses.push({ $eq: ['$$p.userId', match.userId] });
  if (idClauses.length === 0) return false;
  const statusCond = match.status
    ? { $eq: ['$$p.status', match.status] }
    : { $not: [{ $in: ['$$p.status', ['left', 'failed']] }] };
  return {
    $and: [
      statusCond,
      idClauses.length === 1 ? idClauses[0] : { $or: idClauses },
    ],
  };
}

function getPhoneVariations(raw: string): string[] {
  if (!raw) return [];
  const clean = raw.trim();
  const digits = clean.replace(/\D/g, '');
  const variations = new Set<string>();
  variations.add(clean);
  if (digits) variations.add(digits);
  const last10 = digits.length >= 10 ? digits.slice(-10) : (digits.length > 0 ? digits : '');
  if (last10) {
    variations.add(last10);
    variations.add(`+91${last10}`);
    variations.add(`91${last10}`);
    variations.add(`0${last10}`);
  }
  return [...variations].filter(Boolean);
}

@injectable()
export class CallDetailsRepository implements ICallDetailsRepository {
  private callDetailsCollection!: Collection<CallDetails>;
  private callQueriesCollection!: Collection<CallQuery>;
  private indexesEnsured = false;

  constructor(
    @inject(GLOBAL_TYPES.Database)
    private db: MongoDatabase,
  ) { }

  private async init() {
    this.callDetailsCollection = await this.db.getCollection<CallDetails>(
      'call_details',
    );
    this.callQueriesCollection = await this.db.getCollection<CallQuery>(
      'call_queries',
    );
    if (!this.indexesEnsured) {
      this.indexesEnsured = true;
      this.callDetailsCollection
        .createIndex({ callUuid: 1 })
        .catch(() => {});
      this.callDetailsCollection
        .createIndex({ createdAt: -1 })
        .catch(() => {});
      this.callDetailsCollection
        .createIndex({ 'supervisorComments.notifiedUserIds': 1, 'supervisorComments.createdAt': -1 })
        .catch(() => {});
      this.callQueriesCollection
        .createIndex({ reviewQuestionId: 1 })
        .catch(() => {});
      this.callQueriesCollection
        .createIndex({ type: 1, reviewNotifiedUserIds: 1, createdAt: -1 })
        .catch(() => {});
      this.callQueriesCollection
        .createIndex({ type: 1, 'metadata.submittedByAgentId': 1, createdAt: -1 })
        .catch(() => {});
    }
  }

  async create(
    details: CallDetails,
    session?: ClientSession,
  ): Promise<string> {
    try {
      await this.init();
      const now = new Date();
      const doc = {
        ...details,
        createdAt: now,
        updatedAt: now,
      };
      const result = await this.callDetailsCollection.updateOne(
        { callUuid: details.callUuid },
        { $setOnInsert: doc },
        { upsert: true, session }
      );
      return result.upsertedId ? result.upsertedId.toString() : details.callUuid;
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.create: Error creating call details record:`, error.stack || error);
      throw new InternalServerError(`Failed to create call details: ${error}`);
    }
  }

  async getQueriesByCallUuid(callUuid: string, session?: ClientSession): Promise<CallQuery[]> {
    try {
      await this.init();
      return await this.callQueriesCollection
        .find({ callUuid }, { session })
        .sort({ createdAt: 1 })
        .toArray();
    } catch (error: any) {
      console.error(`[CallDetailsRepository] getQueriesByCallUuid error for ${callUuid}:`, error.stack || error);
      return [];
    }
  }

  async getQueriesByIds(
    queryIds?: (string | ObjectId)[],
    fallbackCallUuid?: string,
    session?: ClientSession,
  ): Promise<CallQuery[]> {
    try {
      await this.init();
      const objectIds: ObjectId[] = [];
      const stringIds: string[] = [];

      if (queryIds && Array.isArray(queryIds) && queryIds.length > 0) {
        for (const id of queryIds) {
          if (!id) continue;
          const idStr = typeof id === 'object' && (id as any).toString ? (id as any).toString() : String(id);
          stringIds.push(idStr);
          if (ObjectId.isValid(idStr)) {
            try {
              objectIds.push(new ObjectId(idStr));
            } catch (e) {
              // Ignore parse error
            }
          }
        }
      }

      const matchConditions: any[] = [];
      if (objectIds.length > 0) {
        matchConditions.push({ _id: { $in: objectIds } });
      }
      if (stringIds.length > 0) {
        matchConditions.push({ _id: { $in: stringIds } });
      }
      if (fallbackCallUuid) {
        matchConditions.push({ callUuid: fallbackCallUuid });
      }

      if (matchConditions.length === 0) {
        return [];
      }

      const queries = await this.callQueriesCollection
        .find({ $or: matchConditions }, { session })
        .sort({ createdAt: 1 })
        .toArray();

      // Deduplicate by string ID
      const seen = new Set<string>();
      const uniqueQueries: CallQuery[] = [];
      for (const q of queries) {
        const qId = q._id ? q._id.toString() : `${q.callUuid}-${q.question}`;
        if (!seen.has(qId)) {
          seen.add(qId);
          uniqueQueries.push(q);
        }
      }

      return uniqueQueries;
    } catch (error: any) {
      console.error(
        `[CallDetailsRepository] getQueriesByIds error for fallbackCallUuid ${fallbackCallUuid}:`,
        error.stack || error,
      );
      return [];
    }
  }

  async addQueryToCall(callUuid: string, queryData: Partial<CallQuery>, session?: ClientSession): Promise<string> {
    try {
      await this.init();
      const now = new Date();
      const queryDoc: CallQuery = {
        callUuid,
        type: queryData.type || 'GDB',
        metadata: queryData.metadata || {
          extracted_query: '',
          extracted_crop: '',
          extracted_state: '',
          extracted_district: '',
          extracted_block: '',
          extracted_village: '',
          extracted_domain: '',
          extracted_season: '',
        },
        question: queryData.question || '',
        answer: queryData.answer || '',
        citations: queryData.citations || [],
        agri_specialist: queryData.agri_specialist || 'ACC_AGENT',
        referenceSource: queryData.referenceSource || (queryData.type === 'AI-drafted' ? 'anara_pop_library' : 'acc_agent_hitl'),
        authorName: queryData.authorName || '',
        sourceName: queryData.sourceName || '',
        sourceLink: queryData.sourceLink || '',
        weather: queryData.weather || null,
        reviewQuestionId: queryData.reviewQuestionId,
        reviewStatus: queryData.reviewStatus || (queryData.type === 'AI-drafted' ? 'pending_review' : 'not_submitted'),
        reviewSlaExpiresAt: queryData.reviewSlaExpiresAt,
        reviewedAnswer: queryData.reviewedAnswer,
        reviewedSources: queryData.reviewedSources,
        reviewedBy: queryData.reviewedBy,
        reviewedAt: queryData.reviewedAt,
        ...(queryData.reviewNotifiedUserIds ? { reviewNotifiedUserIds: queryData.reviewNotifiedUserIds } : {}),
        farmerFollowUpStatus: queryData.farmerFollowUpStatus || (queryData.type === 'AI-drafted' ? 'pending' : undefined),
        farmerFollowUpAt: queryData.farmerFollowUpAt,
        farmerFollowUpNotes: queryData.farmerFollowUpNotes,
        createdAt: queryData.createdAt || now,
        updatedAt: now,
      };

      const result = await this.callQueriesCollection.insertOne(queryDoc, { session });
      const queryId = result.insertedId;

      await this.callDetailsCollection.updateOne(
        { callUuid },
        {
          $addToSet: { queryIds: queryId as any },
          $set: { updatedAt: now },
          $setOnInsert: {
            callUuid,
            createdAt: now,
            status: 'completed',
            direction: 'inbound',
            caller: { transcript: '', translation: '', detectedLanguage: 'unknown' },
            agent: { transcript: '', translation: '', detectedLanguage: 'unknown' },
          }
        },
        { upsert: true, session }
      );

      return queryId.toString();
    } catch (error: any) {
      console.error(`[CallDetailsRepository] addQueryToCall error for ${callUuid}:`, error.stack || error);
      throw new InternalServerError(`Failed to add query to call: ${error}`);
    }
  }

  async getByCallUuid(
    callUuid: string,
    session?: ClientSession,
  ): Promise<CallDetails | null> {
    try {
      await this.init();
      const result = await this.callDetailsCollection.findOne(
        { callUuid },
        { session },
      );
      if (result) {
        const queries = await this.getQueriesByIds(result.queryIds, callUuid, session);
        result.queries = queries;
        const effectivePhone = result.direction === 'outbound' ? (result.to || result.from) : (result.from || result.to);
        if (effectivePhone) {
          try {
            const phoneVariants = getPhoneVariations(effectivePhone);
            const queryMatch = {
              $or: [
                { phoneNo: { $in: phoneVariants } },
                { "profile.phoneNo": { $in: phoneVariants } },
                { phoneNumber: { $in: phoneVariants } },
                { "profile.phoneNumber": { $in: phoneVariants } },
                { phone: { $in: phoneVariants } },
                { mobile: { $in: phoneVariants } }
              ]
            };
            const farmersColl = await this.db.getCollection('Farmers_info');
            let farmerDoc: any = await farmersColl.findOne(queryMatch, { session });
            if (!farmerDoc) {
              const fallbackColl = await this.db.getCollection('farmer_details');
              farmerDoc = await fallbackColl.findOne(queryMatch, { session });
            }
            if (farmerDoc) {
              (result as any).farmerProfile = farmerDoc.profile || farmerDoc;
            }
          } catch (fErr) {
            // ignore
          }
        }
      }
      return result;
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.getByCallUuid: Error querying callUuid ${callUuid}:`, error.stack || error);
      throw new InternalServerError(
        `Failed to find call details by UUID: ${error}`,
      );
    }
  }

  async getAll(session?: ClientSession): Promise<CallDetails[]> {
    try {
      await this.init();
      const result = await this.callDetailsCollection
        .find(
          {
            callUuid: { $not: /^testing_/ },
            $or: [
              { from: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } },
              { to: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } }
            ]
          },
          { session }
        )
        .sort({ createdAt: -1 })
        .toArray();

      const phoneNumbers = [...new Set(result.map(c => (c.direction === 'outbound' ? (c.to || c.from) : (c.from || c.to))).filter(Boolean))];
      const allPhoneVariants = [...new Set(phoneNumbers.flatMap(p => getPhoneVariations(p)))];
      const farmersMap = new Map<string, any>();

      if (allPhoneVariants.length > 0) {
        try {
          const matchQuery = {
            $or: [
              { phoneNo: { $in: allPhoneVariants } },
              { "profile.phoneNo": { $in: allPhoneVariants } },
              { phoneNumber: { $in: allPhoneVariants } },
              { "profile.phoneNumber": { $in: allPhoneVariants } },
              { phone: { $in: allPhoneVariants } },
              { mobile: { $in: allPhoneVariants } }
            ]
          };

          const farmersColl = await this.db.getCollection('Farmers_info');
          const farmerDocs = await farmersColl.find(matchQuery, { session }).toArray();

          for (const doc of farmerDocs) {
            const profile = doc.profile || doc;
            const docPhone = doc.phoneNo || profile.phoneNo || doc.phoneNumber || profile.phoneNumber || doc.phone || doc.mobile;
            if (docPhone) {
              for (const variant of getPhoneVariations(docPhone)) {
                farmersMap.set(variant, profile);
              }
            }
          }

          // Fallback to farmer_details collection for missing phones
          const missingVariants = allPhoneVariants.filter(p => !farmersMap.has(p));
          if (missingVariants.length > 0) {
            const fallbackColl = await this.db.getCollection('farmer_details');
            const fallbackDocs = await fallbackColl.find({
              $or: [
                { phoneNo: { $in: missingVariants } },
                { "profile.phoneNo": { $in: missingVariants } },
                { phoneNumber: { $in: missingVariants } },
                { "profile.phoneNumber": { $in: missingVariants } },
                { phone: { $in: missingVariants } },
                { mobile: { $in: missingVariants } }
              ]
            }, { session }).toArray();

            for (const doc of fallbackDocs) {
              const profile = doc.profile || doc;
              const docPhone = doc.phoneNo || profile.phoneNo || doc.phoneNumber || profile.phoneNumber || doc.phone || doc.mobile;
              if (docPhone) {
                for (const variant of getPhoneVariations(docPhone)) {
                  if (!farmersMap.has(variant)) {
                    farmersMap.set(variant, profile);
                  }
                }
              }
            }
          }
        } catch (e) {
          console.warn('[CallDetailsRepository] Error populating farmer profiles in call history:', e);
        }
      }

      for (const call of result) {
        call.queries = await this.getQueriesByIds(call.queryIds, call.callUuid, session);
        const effectivePhone = call.direction === 'outbound' ? (call.to || call.from) : (call.from || call.to);
        if (effectivePhone) {
          const variants = getPhoneVariations(effectivePhone);
          for (const variant of variants) {
            if (farmersMap.has(variant)) {
              (call as any).farmerProfile = farmersMap.get(variant);
              break;
            }
          }
        }
      }
      return result;
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.getAll: Error retrieving all records:`, error.stack || error);
      throw new InternalServerError(`Failed to get all call details: ${error}`);
    }
  }

  async getHistory(
    params: {
      limit?: number;
      offset?: number;
      startDate?: string;
      endDate?: string;
      status?: string;
      direction?: string;
      agentId?: string;
      escalatedOnly?: boolean;
      divertedOnly?: boolean;
      callUuid?: string;
    },
    session?: ClientSession
  ): Promise<CallDetails[]> {
    try {
      await this.init();
      const filter: any = {
        callUuid: params.callUuid ? params.callUuid : { $not: /^testing_/ },
        $or: [
          { from: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } },
          { to: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } }
        ]
      };

      if (params.direction) {
        filter.direction = { $regex: new RegExp(`^${params.direction.trim()}$`, 'i') };
      }

      if (params.status) {
        const s = params.status.trim().toLowerCase();
        if (s === 'canceled' || s === 'cancelled') {
          filter.status = { $in: ['canceled', 'cancelled'] };
        } else if (s === 'no-answer' || s === 'no answer') {
          filter.status = { $in: ['no-answer', 'no answer', 'No Answer'] };
        } else {
          filter.status = { $regex: new RegExp(`^${s}$`, 'i') };
        }
      }

      if (params.escalatedOnly) {
        filter.wasEscalated = true;
      }
      if (params.divertedOnly) {
        filter.wasDiverted = true;
      }

      if (params.agentId) {
        const idStr = String(params.agentId);
        const orClauses: any[] = [
          { 'agent.userid': idStr },
          { 'currentAgent.userid': idStr },
          { 'participants.userId': idStr },
        ];
        if (ObjectId.isValid(idStr)) {
          const objId = new ObjectId(idStr);
          orClauses.push(
            { 'agent.userid': objId },
            { 'currentAgent.userid': objId },
          );
        }
        filter.$and = filter.$and || [];
        filter.$and.push({ $or: orClauses });
      }

      if (params.startDate || params.endDate) {
        const dateFilter: any = {};
        if (params.startDate) {
          dateFilter.$gte = new Date(params.startDate);
        }
        if (params.endDate) {
          const end = new Date(params.endDate);
          end.setHours(23, 59, 59, 999);
          dateFilter.$lte = end;
        }
        filter.createdAt = dateFilter;
      }

      const limit = Number(params.limit) || 20;
      const offset = Number(params.offset) || 0;

      const result = await this.callDetailsCollection
        .find(filter, { session })
        .sort({ createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .toArray();

      const phoneNumbers = [...new Set(result.map(c => (c.direction === 'outbound' ? (c.to || c.from) : (c.from || c.to))).filter(Boolean))];
      const allPhoneVariants = [...new Set(phoneNumbers.flatMap(p => getPhoneVariations(p)))];
      const farmersMap = new Map<string, any>();

      if (allPhoneVariants.length > 0) {
        try {
          const matchQuery = {
            $or: [
              { phoneNo: { $in: allPhoneVariants } },
              { "profile.phoneNo": { $in: allPhoneVariants } },
              { phoneNumber: { $in: allPhoneVariants } },
              { "profile.phoneNumber": { $in: allPhoneVariants } },
              { phone: { $in: allPhoneVariants } },
              { mobile: { $in: allPhoneVariants } }
            ]
          };

          const farmersColl = await this.db.getCollection('Farmers_info');
          const farmerDocs = await farmersColl.find(matchQuery, { session }).toArray();

          for (const doc of farmerDocs) {
            const profile = doc.profile || doc;
            const docPhone = doc.phoneNo || profile.phoneNo || doc.phoneNumber || profile.phoneNumber || doc.phone || doc.mobile;
            if (docPhone) {
              for (const variant of getPhoneVariations(docPhone)) {
                farmersMap.set(variant, profile);
              }
            }
          }

          const missingVariants = allPhoneVariants.filter(p => !farmersMap.has(p));
          if (missingVariants.length > 0) {
            const fallbackColl = await this.db.getCollection('farmer_details');
            const fallbackDocs = await fallbackColl.find({
              $or: [
                { phoneNo: { $in: missingVariants } },
                { "profile.phoneNo": { $in: missingVariants } },
                { phoneNumber: { $in: missingVariants } },
                { "profile.phoneNumber": { $in: missingVariants } },
                { phone: { $in: missingVariants } },
                { mobile: { $in: missingVariants } }
              ]
            }, { session }).toArray();

            for (const doc of fallbackDocs) {
              const profile = doc.profile || doc;
              const docPhone = doc.phoneNo || profile.phoneNo || doc.phoneNumber || profile.phoneNumber || doc.phone || doc.mobile;
              if (docPhone) {
                for (const variant of getPhoneVariations(docPhone)) {
                  if (!farmersMap.has(variant)) {
                    farmersMap.set(variant, profile);
                  }
                }
              }
            }
          }
        } catch (e) {
          console.warn('[CallDetailsRepository] Error populating farmer profiles in getHistory:', e);
        }
      }

      for (const call of result) {
        call.queries = await this.getQueriesByIds(call.queryIds, call.callUuid, session);
        const effectivePhone = call.direction === 'outbound' ? (call.to || call.from) : (call.from || call.to);
        if (effectivePhone) {
          const variants = getPhoneVariations(effectivePhone);
          for (const variant of variants) {
            if (farmersMap.has(variant)) {
              (call as any).farmerProfile = farmersMap.get(variant);
              break;
            }
          }
        }
      }

      return result;
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.getHistory: Error retrieving history:`, error.stack || error);
      throw new InternalServerError(`Failed to get call history: ${error}`);
    }
  }

  async updateCallDetails(callUuid: string, details: Partial<CallDetails>, session?: ClientSession): Promise<void> {
    try {
      await this.init();
      const updateDoc: any = {
        updatedAt: new Date(),
      };
      if (details.from !== undefined) updateDoc.from = details.from;
      if (details.to !== undefined) updateDoc.to = details.to;
      if (details.duration !== undefined) updateDoc.duration = details.duration;
      if (details.status !== undefined) {
        const normalizedNewStatus = String(details.status).toLowerCase();
        // Prevent lower-priority statuses from downgrading high-priority terminal outcomes
        if (['canceled', 'cancelled', 'failed', 'ringing'].includes(normalizedNewStatus)) {
          const existing = await this.callDetailsCollection.findOne(
            { callUuid },
            { projection: { status: 1 }, session }
          );
          const existingStatus = existing?.status?.toLowerCase();
          if (existingStatus && ['completed', 'rejected', 'no-answer'].includes(existingStatus)) {
            console.log(`🛡️ [CallDetailsRepository] Preserving terminal status '${existingStatus}' for ${callUuid}; ignoring update to '${normalizedNewStatus}'`);
          } else {
            updateDoc.status = normalizedNewStatus === 'cancelled' ? 'canceled' : normalizedNewStatus;
          }
        } else {
          updateDoc.status = normalizedNewStatus === 'cancelled' ? 'canceled' : normalizedNewStatus;
        }
      }
      if (details.direction !== undefined) updateDoc.direction = details.direction;
      if (details.caller !== undefined) {
        if (!details.caller.detectedLanguage || details.caller.detectedLanguage === 'unknown') {
          const existingCaller = await this.callDetailsCollection.findOne(
            { callUuid },
            { projection: { 'caller.detectedLanguage': 1 }, session }
          );
          if (existingCaller?.caller?.detectedLanguage && existingCaller.caller.detectedLanguage !== 'unknown') {
            details.caller.detectedLanguage = existingCaller.caller.detectedLanguage;
          }
        }
        updateDoc.caller = details.caller;
      }
      if (details.agent !== undefined) {
        if (!details.agent.userid || !details.agent.username || !details.agent.email) {
          const existing = await this.callDetailsCollection.findOne(
            { callUuid },
            { projection: { 'agent.userid': 1, 'agent.username': 1, 'agent.email': 1 }, session }
          );
          if (!details.agent.userid && existing?.agent?.userid) {
            details.agent.userid = existing.agent.userid;
          }
          if (!details.agent.username && existing?.agent?.username) {
            details.agent.username = existing.agent.username;
          }
          if (!details.agent.email && existing?.agent?.email) {
            details.agent.email = existing.agent.email;
          }
        }
        updateDoc.agent = details.agent;
      }

      if (details.mpcName !== undefined) updateDoc.mpcName = details.mpcName;
      if (details.customerLegUuid !== undefined) updateDoc.customerLegUuid = details.customerLegUuid;
      if (details.currentAgent !== undefined) updateDoc.currentAgent = details.currentAgent;
      if (details.wasEscalated !== undefined) updateDoc.wasEscalated = details.wasEscalated;
      if (details.wasDiverted !== undefined) updateDoc.wasDiverted = details.wasDiverted;
      if (details.supervisorJoined !== undefined) updateDoc.supervisorJoined = details.supervisorJoined;
      if (details.escalationType !== undefined) updateDoc.escalationType = details.escalationType;
      if (details.escalatedAt !== undefined) updateDoc.escalatedAt = details.escalatedAt;
      if (details.escalatedBy !== undefined) updateDoc.escalatedBy = details.escalatedBy;
      if (details.escalatedTo !== undefined) updateDoc.escalatedTo = details.escalatedTo;
      if (details.pendingAction !== undefined) updateDoc.pendingAction = details.pendingAction;

      if (details.conversations !== undefined) updateDoc.conversations = details.conversations;
      if (details.recording !== undefined) updateDoc.recording = details.recording;

      await this.callDetailsCollection.updateOne(
        { callUuid },
        { $set: updateDoc },
        { session }
      );
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.updateCallDetails: Error updating call details record for callUuid ${callUuid}:`, error.stack || error);
      throw new InternalServerError(`Failed to update call details: ${error}`);
    }
  }

  async applyAtomicCallUpdate(
    callUuid: string,
    mutation: CallAtomicMutation,
    options?: {
      requireParticipantMatch?: CallParticipantMatch;
      session?: ClientSession;
    }
  ): Promise<Partial<CallDetails> | null> {
    await this.init();
    const now = new Date();
    const filter: Record<string, any> = { callUuid };

    if (options?.requireParticipantMatch) {
      const elemMatch = buildParticipantElemMatch(options.requireParticipantMatch);
      if (!elemMatch) return null;
      filter.participants = { $elemMatch: elemMatch };
    }

    const stages: any[] = [];
    const stage1Set: Record<string, any> = { updatedAt: now };

    if (mutation.setFields) {
      const s = mutation.setFields;
      if (s.from !== undefined) stage1Set.from = s.from;
      if (s.to !== undefined) stage1Set.to = s.to;
      if (s.duration !== undefined) stage1Set.duration = s.duration;
      if (s.direction !== undefined) stage1Set.direction = s.direction;
      if (s.mpcName !== undefined) stage1Set.mpcName = s.mpcName;
      if (s.customerLegUuid !== undefined) stage1Set.customerLegUuid = s.customerLegUuid;
      if (s.agent !== undefined) stage1Set.agent = toPipelineLiteral(s.agent);
      if (s.currentAgent !== undefined) stage1Set.currentAgent = toPipelineLiteral(s.currentAgent);
      if (s.wasEscalated !== undefined) stage1Set.wasEscalated = s.wasEscalated;
      if (s.wasDiverted !== undefined) stage1Set.wasDiverted = s.wasDiverted;
      if (s.supervisorJoined !== undefined) stage1Set.supervisorJoined = s.supervisorJoined;
      if (s.escalationType !== undefined) stage1Set.escalationType = s.escalationType;
      if (s.escalatedAt !== undefined) stage1Set.escalatedAt = s.escalatedAt;
      if (s.escalatedBy !== undefined) stage1Set.escalatedBy = s.escalatedBy;
      if (s.escalatedTo !== undefined) stage1Set.escalatedTo = s.escalatedTo;
      if (s.pendingAction !== undefined) stage1Set.pendingAction = toPipelineLiteral(s.pendingAction);
      if (s.status !== undefined) {
        const raw = String(s.status).toLowerCase();
        const normalized = raw === 'cancelled' ? 'canceled' : raw;
        if (['canceled', 'failed', 'ringing'].includes(normalized)) {
          stage1Set.status = {
            $cond: [
              { $in: [{ $toLower: { $ifNull: ['$status', ''] } }, ['completed', 'rejected', 'no-answer']] },
              '$status',
              normalized,
            ],
          };
        } else {
          stage1Set.status = normalized;
        }
      }
    }

    if (mutation.upsertParticipant) {
      const cleanUp = stripUndefined(mutation.upsertParticipant);
      const activeMatchExpr = {
        $and: [
          { $eq: ['$$p.userId', cleanUp.userId] },
          { $not: [{ $in: ['$$p.status', ['left', 'failed']] }] },
        ],
      };
      const hasActiveExpr = {
        $gt: [
          {
            $size: {
              $filter: {
                input: { $ifNull: ['$participants', []] },
                as: 'p',
                cond: activeMatchExpr,
              },
            },
          },
          0,
        ],
      };
      const mergedObjExpr = cleanUp.joinedAt
        ? {
            $mergeObjects: [
              '$$p',
              { $literal: cleanUp },
              { joinedAt: { $ifNull: ['$$p.joinedAt', cleanUp.joinedAt] } },
            ],
          }
        : {
            $mergeObjects: ['$$p', { $literal: cleanUp }],
          };

      stage1Set.participants = {
        $cond: [
          hasActiveExpr,
          {
            $map: {
              input: { $ifNull: ['$participants', []] },
              as: 'p',
              in: { $cond: [activeMatchExpr, mergedObjExpr, '$$p'] },
            },
          },
          {
            $concatArrays: [{ $ifNull: ['$participants', []] }, [{ $literal: cleanUp }]],
          },
        ],
      };
    }

    stages.push({ $set: stage1Set });

    if (mutation.markAllActiveLeft || mutation.markLeftMatch || mutation.markFailedMatch) {
      const stage2Set: Record<string, any> = {};
      if (mutation.markAllActiveLeft || mutation.markLeftMatch) {
        const condExpr = mutation.markAllActiveLeft
          ? { $not: [{ $in: ['$$p.status', ['left', 'failed']] }] }
          : buildParticipantPipelineCond(mutation.markLeftMatch!);
        stage2Set.participants = {
          $map: {
            input: { $ifNull: ['$participants', []] },
            as: 'p',
            in: {
              $cond: [
                condExpr,
                {
                  $mergeObjects: [
                    '$$p',
                    {
                      status: 'left',
                      leftAt: now,
                      durationSeconds: {
                        $max: [
                          0,
                          {
                            $round: [
                              { $divide: [{ $subtract: [now, { $ifNull: ['$$p.joinedAt', now] }] }, 1000] },
                              0,
                            ],
                          },
                        ],
                      },
                    },
                  ],
                },
                '$$p',
              ],
            },
          },
        };
      } else if (mutation.markFailedMatch) {
        const condExpr = buildParticipantPipelineCond(mutation.markFailedMatch.match);
        const reason = mutation.markFailedMatch.failureReason;
        stage2Set.participants = {
          $map: {
            input: { $ifNull: ['$participants', []] },
            as: 'p',
            in: {
              $cond: [
                condExpr,
                {
                  $mergeObjects: [
                    '$$p',
                    {
                      status: 'failed',
                      failureReason: reason ? reason : { $ifNull: ['$$p.failureReason', 'no-answer'] },
                      leftAt: now,
                    },
                  ],
                },
                '$$p',
              ],
            },
          },
        };
      }
      stages.push({ $set: stage2Set });
    }

    if (mutation.timelineEvent || mutation.timelineEventIfMissingType) {
      const ev = stripUndefined(mutation.timelineEvent || mutation.timelineEventIfMissingType!);
      if (mutation.timelineEventIfMissingType && !mutation.timelineEvent) {
        stages.push({
          $set: {
            timelineEvents: {
              $cond: [
                {
                  $in: [
                    ev.type,
                    { $map: { input: { $ifNull: ['$timelineEvents', []] }, as: 'ev', in: '$$ev.type' } },
                  ],
                },
                { $ifNull: ['$timelineEvents', []] },
                { $concatArrays: [{ $ifNull: ['$timelineEvents', []] }, [{ $literal: ev }]] },
              ],
            },
          },
        });
      } else {
        stages.push({
          $set: {
            timelineEvents: {
              $concatArrays: [{ $ifNull: ['$timelineEvents', []] }, [{ $literal: ev }]],
            },
          },
        });
      }
    }

    const updated = await this.callDetailsCollection.findOneAndUpdate(
      filter,
      stages as any,
      {
        returnDocument: 'after',
        projection: LIVE_STATUS_PROJECTION,
        session: options?.session,
      }
    );
    return (updated as unknown as Partial<CallDetails>) || null;
  }

  async appendTimelineEvent(
    callUuid: string,
    event: CallTimelineEvent,
    session?: ClientSession
  ): Promise<void> {
    await this.init();
    await this.callDetailsCollection.updateOne(
      { callUuid },
      {
        $push: { timelineEvents: stripUndefined(event) as any },
        $set: { updatedAt: new Date() },
      },
      { session }
    );
  }

  async upsertParticipant(
    callUuid: string,
    participant: CallParticipantEntry,
    session?: ClientSession
  ): Promise<void> {
    await this.applyAtomicCallUpdate(
      callUuid,
      { upsertParticipant: participant },
      { session }
    );
  }

  private findLatestMatchedParticipant(
    participants: CallParticipantEntry[] | undefined,
    match: CallParticipantMatch,
    expectedStatus: 'left' | 'failed'
  ): CallParticipantEntry | null {
    if (!Array.isArray(participants)) return null;
    for (let i = participants.length - 1; i >= 0; i--) {
      const p = participants[i];
      if (p.status !== expectedStatus) continue;
      const isMatch =
        (match.participantUuid && p.participantUuid === match.participantUuid) ||
        (match.legCallUuid && p.legCallUuid === match.legCallUuid) ||
        (match.userId && p.userId === match.userId);
      if (isMatch) return p;
    }
    return null;
  }

  async markParticipantLeft(
    callUuid: string,
    match: CallParticipantMatch,
    session?: ClientSession
  ): Promise<CallParticipantEntry | null> {
    const updated = await this.applyAtomicCallUpdate(
      callUuid,
      { markLeftMatch: match },
      { requireParticipantMatch: match, session }
    );
    return this.findLatestMatchedParticipant(updated?.participants, match, 'left');
  }

  async markParticipantFailed(
    callUuid: string,
    match: CallParticipantMatch,
    failureReason?: string,
    session?: ClientSession
  ): Promise<CallParticipantEntry | null> {
    const updated = await this.applyAtomicCallUpdate(
      callUuid,
      { markFailedMatch: { match, failureReason } },
      { requireParticipantMatch: match, session }
    );
    return this.findLatestMatchedParticipant(updated?.participants, match, 'failed');
  }

  async getLiveStatusByCallUuid(
    callUuid: string,
    session?: ClientSession
  ): Promise<Partial<CallDetails> | null> {
    await this.init();
    const doc = await this.callDetailsCollection.findOne(
      { callUuid },
      {
        projection: LIVE_STATUS_PROJECTION,
        session,
      }
    );
    return (doc as unknown as Partial<CallDetails>) || null;
  }

  async getByCustomerLegUuid(customerLegUuid: string, session?: ClientSession): Promise<CallDetails | null> {
    await this.init();
    const doc = await this.callDetailsCollection.findOne({ customerLegUuid }, { session });
    return (doc as unknown as CallDetails) || null;
  }

  async getByParticipantLegUuid(legCallUuid: string, session?: ClientSession): Promise<CallDetails | null> {
    await this.init();
    const doc = await this.callDetailsCollection.findOne(
      {
        $or: [
          { callUuid: legCallUuid },
          { customerLegUuid: legCallUuid },
          { 'participants.legCallUuid': legCallUuid },
        ],
      },
      { session }
    );
    return (doc as unknown as CallDetails) || null;
  }

  async getActiveCalls(session?: ClientSession): Promise<CallDetails[]> {
    await this.init();
    const recentCutoff = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const docs = await this.callDetailsCollection
      .find(
        {
          callUuid: { $not: /^testing_/ },
          status: { $in: ['ringing', 'connected', 'in-progress', 'held'] },
          createdAt: { $gte: recentCutoff },
        },
        { session }
      )
      .sort({ createdAt: -1 })
      .toArray();
    return docs as unknown as CallDetails[];
  }

  async getTeamAnalyticsData(
    params: { startDate?: Date; endDate?: Date; agentId?: string },
    session?: ClientSession
  ): Promise<{ calls: CallDetails[]; queries: CallQuery[] }> {
    await this.init();
    const filter: any = {
      callUuid: { $not: /^testing_/ },
      $or: [
        { from: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } },
        { to: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } },
      ],
    };

    if (params.startDate || params.endDate) {
      filter.createdAt = {};
      if (params.startDate) filter.createdAt.$gte = params.startDate;
      if (params.endDate) filter.createdAt.$lte = params.endDate;
    }

    if (params.agentId) {
      const idStr = String(params.agentId);
      const orClauses: any[] = [
        { 'agent.userid': idStr },
        { 'currentAgent.userid': idStr },
        { 'participants.userId': idStr },
      ];
      if (ObjectId.isValid(idStr)) {
        const objId = new ObjectId(idStr);
        orClauses.push({ 'agent.userid': objId }, { 'currentAgent.userid': objId });
      }
      filter.$and = [{ $or: orClauses }];
    }

    const calls = (await this.callDetailsCollection
      .find(filter, {
        projection: {
          callUuid: 1,
          from: 1,
          to: 1,
          duration: 1,
          status: 1,
          direction: 1,
          agent: 1,
          currentAgent: 1,
          participants: 1,
          timelineEvents: 1,
          wasEscalated: 1,
          wasDiverted: 1,
          supervisorJoined: 1,
          escalationType: 1,
          escalatedBy: 1,
          escalatedTo: 1,
          queryIds: 1,
          createdAt: 1,
          updatedAt: 1,
        },
        session,
      })
      .sort({ createdAt: -1 })
      .toArray()) as unknown as CallDetails[];

    const callUuids = calls.map((c) => c.callUuid).filter(Boolean);
    const queries =
      callUuids.length > 0
        ? ((await this.callQueriesCollection
            .find(
              { callUuid: { $in: callUuids } },
              {
                projection: {
                  _id: 1,
                  callUuid: 1,
                  type: 1,
                  reviewStatus: 1,
                  farmerFollowUpStatus: 1,
                  'metadata.extracted_domain': 1,
                  'metadata.standardized_domains': 1,
                  createdAt: 1,
                },
                session,
              }
            )
            .toArray()) as unknown as CallQuery[])
        : [];

    return { calls, queries };
  }

  async addRecordingToCall(
    callUuid: string,
    recording: import('#shared/database/interfaces/ICallDetailsRepository.js').CallRecording,
    session?: ClientSession
  ): Promise<void> {
    try {
      await this.init();
      const now = new Date();

      await this.callDetailsCollection.updateOne(
        { callUuid },
        {
          $set: {
            recording: recording,
            updatedAt: now,
          },
          $setOnInsert: {
            callUuid,
            createdAt: now,
            status: 'completed',
            caller: { transcript: '', translation: '', detectedLanguage: 'unknown' },
            agent: { transcript: '', translation: '', detectedLanguage: 'unknown' },
          }
        },
        { upsert: true, session }
      );
    } catch (error: any) {
      console.error(`[CallDetailsRepository] addRecordingToCall error for ${callUuid}:`, error.stack || error);
      throw new InternalServerError(`Failed to add recording to call: ${error}`);
    }
  }

  async findRecordingsForPlivoCleanup(
    olderThanDate: Date,
    session?: ClientSession
  ): Promise<{ callUuid: string; recording: import('#shared/database/interfaces/ICallDetailsRepository.js').CallRecording }[]> {
    try {
      await this.init();
      const docs = await this.callDetailsCollection.find(
        {
          'recording.plivoDeleted': { $ne: true },
          'recording.recordingId': { $exists: true, $ne: null },
          $or: [
            { 'recording.createdAt': { $lte: olderThanDate } },
            { 'recording.createdAt': { $exists: false }, createdAt: { $lte: olderThanDate } }
          ]
        },
        { projection: { callUuid: 1, recording: 1 }, session }
      ).toArray();

      const results: { callUuid: string; recording: import('#shared/database/interfaces/ICallDetailsRepository.js').CallRecording }[] = [];
      for (const doc of docs) {
        if (doc.recording?.recordingId && !doc.recording.plivoDeleted) {
          results.push({ callUuid: doc.callUuid, recording: doc.recording });
        }
      }
      return results;
    } catch (error: any) {
      console.error(`[CallDetailsRepository] findRecordingsForPlivoCleanup error:`, error.stack || error);
      return [];
    }
  }

  async findCallsMissingRecordings(
    sinceDate: Date,
    session?: ClientSession
  ): Promise<CallDetails[]> {
    try {
      await this.init();
      const thirtySecondsAgo = new Date(Date.now() - 30 * 1000);

      const docs = await this.callDetailsCollection
        .find(
          {
            callUuid: { $exists: true, $ne: null, $not: /^testing_/ },
            createdAt: { $gte: sinceDate, $lte: thirtySecondsAgo },
            $or: [
              { recording: { $exists: false } },
              { recording: null },
              { 'recording.status': { $in: ['failed', 'processing', 'recording'] } },
              { 'recording.storagePath': { $in: [null, ''] } },
            ],
          },
          { session }
        )
        .sort({ createdAt: -1 })
        .toArray();

      return docs as unknown as CallDetails[];
    } catch (error: any) {
      console.error('[CallDetailsRepository] findCallsMissingRecordings error:', error.stack || error);
      return [];
    }
  }

  async markPlivoRecordingDeleted(
    callUuid: string,
    recordingId: string,
    session?: ClientSession
  ): Promise<void> {
    try {
      await this.init();
      await this.callDetailsCollection.updateOne(
        { callUuid },
        {
          $set: {
            'recording.plivoDeleted': true,
            'recording.plivoDeletedAt': new Date(),
            updatedAt: new Date()
          }
        },
        { session }
      );
    } catch (error: any) {
      console.error(`[CallDetailsRepository] markPlivoRecordingDeleted error for ${callUuid} (${recordingId}):`, error.stack || error);
    }
  }



  async getAgentAnalytics(
    agentUserId: string,
    startDate?: Date,
    endDate?: Date,
    session?: ClientSession
  ): Promise<AgentAnalytics> {
    try {
      await this.init();

      const agentObjectId = new ObjectId(agentUserId);
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const weekAgo = new Date(today);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const monthAgo = new Date(today);
      monthAgo.setMonth(monthAgo.getMonth() - 1);

      const dateFilter: any = {};
      if (startDate || endDate) {
        dateFilter.createdAt = {};
        if (startDate) dateFilter.createdAt.$gte = startDate;
        if (endDate) dateFilter.createdAt.$lte = endDate;
      }

      const baseMatch = {
        'agent.userid': agentObjectId,
        ...dateFilter
      };

      const totalCallsResult = await this.callDetailsCollection.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: null,
            totalCalls: { $sum: 1 },
            totalDuration: { $sum: { $ifNull: ['$duration', 0] } }
          }
        }
      ], { session }).toArray();

      const totalCalls = totalCallsResult[0]?.totalCalls || 0;
      const totalDuration = totalCallsResult[0]?.totalDuration || 0;
      const averageDuration = totalCalls > 0 ? Math.round(totalDuration / totalCalls) : 0;

      const todayMatch = {
        'agent.userid': agentObjectId,
        createdAt: { $gte: today }
      };
      const callsToday = await this.callDetailsCollection.countDocuments(todayMatch, { session });

      const weekMatch = {
        'agent.userid': agentObjectId,
        createdAt: { $gte: weekAgo }
      };
      const callsThisWeek = await this.callDetailsCollection.countDocuments(weekMatch, { session });

      const monthMatch = {
        'agent.userid': agentObjectId,
        createdAt: { $gte: monthAgo }
      };
      const callsThisMonth = await this.callDetailsCollection.countDocuments(monthMatch, { session });

      const agentCallDocs = await this.callDetailsCollection
        .find(baseMatch, { projection: { callUuid: 1 }, session })
        .toArray();
      const agentCallUuids = agentCallDocs.map(c => c.callUuid).filter(Boolean);

      const domainsResult = await this.callQueriesCollection.aggregate([
        { $match: { callUuid: { $in: agentCallUuids }, ...dateFilter } },
        {
          $group: {
            _id: '$metadata.extracted_domain',
            count: { $sum: 1 }
          }
        },
        { $sort: { count: -1 } },
        { $limit: 10 }
      ], { session }).toArray();

      const domains = domainsResult
        .filter(d => d._id && d._id !== '')
        .map(d => ({ domain: d._id, count: d.count }));

      const statusResult = await this.callDetailsCollection.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 }
          }
        },
        { $sort: { count: -1 } }
      ], { session }).toArray();

      const callsByStatus = statusResult
        .filter(s => s._id)
        .map(s => ({ status: s._id, count: s.count }));

      const thirtyDaysAgo = new Date(today);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      const dailyTrendResult = await this.callDetailsCollection.aggregate([
        {
          $match: {
            'agent.userid': agentObjectId,
            createdAt: { $gte: thirtyDaysAgo, ...dateFilter.createdAt }
          }
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: '$createdAt'
              }
            },
            count: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ], { session }).toArray();

      const dailyCallTrend = dailyTrendResult.map(d => ({
        date: d._id,
        count: d.count
      }));

      return {
        totalCalls,
        callsToday,
        callsThisWeek,
        callsThisMonth,
        averageDuration,
        domains,
        callsByStatus,
        dailyCallTrend
      };
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.getAgentAnalytics: Error getting analytics for agent ${agentUserId}:`, error.stack || error);
      throw new InternalServerError(`Failed to get agent analytics: ${error}`);
    }
  }

  async getACCAnalytics(
    startDate?: Date,
    endDate?: Date,
    session?: ClientSession
  ): Promise<ACCAnalytics> {
    try {
      await this.init();

      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const weekAgo = new Date(today);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const monthAgo = new Date(today);
      monthAgo.setMonth(monthAgo.getMonth() - 1);

      const dateFilter: any = {};
      if (startDate || endDate) {
        dateFilter.createdAt = {};
        if (startDate) dateFilter.createdAt.$gte = startDate;
        if (endDate) dateFilter.createdAt.$lte = endDate;
      }

      const baseMatch = dateFilter;

      const totalCalls = await this.callDetailsCollection.countDocuments(baseMatch, { session });

      const todayMatch = { createdAt: { $gte: today }, ...dateFilter.createdAt };
      const callsToday = await this.callDetailsCollection.countDocuments(todayMatch, { session });

      const weekMatch = { createdAt: { $gte: weekAgo }, ...dateFilter.createdAt };
      const callsThisWeek = await this.callDetailsCollection.countDocuments(weekMatch, { session });

      const monthMatch = { createdAt: { $gte: monthAgo }, ...dateFilter.createdAt };
      const callsThisMonth = await this.callDetailsCollection.countDocuments(monthMatch, { session });

      const domainsResult = await this.callQueriesCollection.aggregate([
        { $match: baseMatch },
        {
          $group: {
            _id: '$metadata.extracted_domain',
            count: { $sum: 1 },
            today: {
              $sum: {
                $cond: [
                  { $gte: ['$createdAt', today] },
                  1,
                  0
                ]
              }
            },
            thisWeek: {
              $sum: {
                $cond: [
                  { $gte: ['$createdAt', weekAgo] },
                  1,
                  0
                ]
              }
            },
            thisMonth: {
              $sum: {
                $cond: [
                  { $gte: ['$createdAt', monthAgo] },
                  1,
                  0
                ]
              }
            }
          }
        },
        { $sort: { count: -1 } },
        { $limit: 20 }
      ], { session }).toArray();

      const domains = domainsResult
        .filter(d => d._id && d._id !== '')
        .map(d => ({
          domain: Array.isArray(d._id) ? d._id.join('; ') : d._id,
          count: d.count,
          today: d.today,
          thisWeek: d.thisWeek,
          thisMonth: d.thisMonth
        }));

      const twelveMonthsAgo = new Date(today);
      twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);

      const monthlyTrendResult = await this.callDetailsCollection.aggregate([
        {
          $match: {
            createdAt: { $gte: twelveMonthsAgo, ...dateFilter.createdAt }
          }
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m',
                date: '$createdAt'
              }
            },
            count: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ], { session }).toArray();

      const monthlyTrend = monthlyTrendResult.map(d => ({
        month: d._id,
        count: d.count
      }));

      const thirtyDaysAgo = new Date(today);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

      const dailyTrendResult = await this.callDetailsCollection.aggregate([
        {
          $match: {
            createdAt: { $gte: thirtyDaysAgo, ...dateFilter.createdAt }
          }
        },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m-%d',
                date: '$createdAt'
              }
            },
            count: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ], { session }).toArray();

      const dailyTrend = dailyTrendResult.map(d => ({
        date: d._id,
        count: d.count
      }));

      return {
        totalCalls,
        callsToday,
        callsThisWeek,
        callsThisMonth,
        domains,
        monthlyTrend,
        dailyTrend
      };
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.getACCAnalytics: Error getting ACC analytics:`, error.stack || error);
      throw new InternalServerError(`Failed to get ACC analytics: ${error}`);
    }
  }

  async getQueriesByPeriod(
    params: {
      startDate?: Date;
      endDate?: Date;
      search?: string;
      domain?: string;
      state?: string;
      district?: string;
      block?: string;
      crop?: string;
      season?: string;
      limit?: number;
      offset?: number;
    },
    session?: ClientSession
  ): Promise<{ queries: any[]; total: number }> {
    try {
      await this.init();
      const { startDate, endDate, search, domain, state, district, block, crop, season, limit, offset } = params;

      // Find all call UUIDs that have valid phone numbers and are not test calls
      const validCallDocs = await this.callDetailsCollection.find(
        {
          callUuid: { $not: /^testing_/ },
          $or: [
            { from: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } },
            { to: { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } }
          ]
        },
        { projection: { callUuid: 1 }, session }
      ).toArray();
      const validCallUuidList = validCallDocs.map(c => c.callUuid).filter(Boolean);

      const matchCriteria: any = {
        callUuid: { $not: /^testing_/ },
        $or: [
          { callUuid: { $in: validCallUuidList } },
          { 'metadata.farmerPhone': { $exists: true, $nin: [null, '', 'unknown', 'undefined', 'Unknown'] } }
        ]
      };
      if (startDate || endDate) {
        matchCriteria.createdAt = {};
        if (startDate) matchCriteria.createdAt.$gte = startDate;
        if (endDate) matchCriteria.createdAt.$lte = endDate;
      }

      if (domain && domain.trim() && domain !== 'All') {
        matchCriteria.$and = matchCriteria.$and || [];
        matchCriteria.$and.push({
          $or: [
            { 'metadata.extracted_domain': domain },
            { 'metadata.standardized_domains': domain }
          ]
        });
      }

      const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

      if (state && state.trim() && state !== 'All') {
        matchCriteria['metadata.extracted_state'] = new RegExp(escapeRegExp(state.trim()), 'i');
      }

      if (district && district.trim() && district !== 'All') {
        matchCriteria['metadata.extracted_district'] = new RegExp(escapeRegExp(district.trim()), 'i');
      }

      if (block && block.trim() && block !== 'All') {
        const blockRegex = new RegExp(escapeRegExp(block.trim()), 'i');
        let matchingCallUuids: string[] = [];
        try {
          const farmersColl = await this.db.getCollection('Farmers_info');
          let matchingFarmers = await farmersColl.find(
            { $or: [{ 'profile.blockName': blockRegex }, { blockName: blockRegex }] },
            { projection: { phoneNo: 1 } }
          ).toArray();

          if (matchingFarmers.length === 0) {
            const fallbackColl = await this.db.getCollection('farmer_details');
            matchingFarmers = await fallbackColl.find(
              { $or: [{ 'profile.blockName': blockRegex }, { blockName: blockRegex }] },
              { projection: { phoneNo: 1 } }
            ).toArray();
          }
          const matchingFarmerPhones = matchingFarmers.map(f => f.phoneNo).filter(Boolean);

          if (matchingFarmerPhones.length > 0) {
            const matchingCalls = await this.callDetailsCollection.find(
              { from: { $in: matchingFarmerPhones } },
              { projection: { callUuid: 1 } }
            ).toArray();
            matchingCallUuids = matchingCalls.map(c => c.callUuid).filter(Boolean);
          }
        } catch (e) {
          console.warn('[CallDetailsRepository] Error looking up farmers by block:', e);
        }

        matchCriteria.$and = matchCriteria.$and || [];
        if (matchingCallUuids.length > 0) {
          matchCriteria.$and.push({
            $or: [
              { 'metadata.extracted_block': blockRegex },
              { callUuid: { $in: matchingCallUuids } }
            ]
          });
        } else {
          matchCriteria.$and.push({
            'metadata.extracted_block': blockRegex
          });
        }
      }

      if (crop && crop.trim() && crop !== 'All') {
        matchCriteria['metadata.extracted_crop'] = new RegExp(escapeRegExp(crop.trim()), 'i');
      }

      if (season && season.trim() && season !== 'All') {
        matchCriteria['metadata.extracted_season'] = new RegExp(escapeRegExp(season.trim()), 'i');
      }

      if (search && search.trim()) {
        const escapedSearch = escapeRegExp(search.trim());
        const searchRegex = new RegExp(escapedSearch, 'i');

        const orConditions: any[] = [
          { callUuid: searchRegex },
          { question: searchRegex },
          { answer: searchRegex },
          { 'metadata.extracted_crop': searchRegex },
          { 'metadata.extracted_domain': searchRegex },
          { 'metadata.extracted_state': searchRegex },
          { 'metadata.extracted_district': searchRegex },
          { 'metadata.extracted_block': searchRegex }
        ];

        if (matchCriteria.$and) {
          matchCriteria.$and.push({ $or: orConditions });
        } else {
          matchCriteria.$or = orConditions;
        }
      }

      const total = await this.callQueriesCollection.countDocuments(matchCriteria, { session });

      let cursor = this.callQueriesCollection.find(matchCriteria, { session }).sort({ createdAt: -1 });

      if (offset !== undefined) cursor = cursor.skip(offset);
      if (limit !== undefined) cursor = cursor.limit(limit);

      const queryDocs = await cursor.toArray();

      const callUuidSet = [...new Set(queryDocs.map(q => q.callUuid).filter(Boolean))];
      const callDocs = await this.callDetailsCollection.find(
        { callUuid: { $in: callUuidSet } },
        { projection: { callUuid: 1, from: 1, to: 1, direction: 1, createdAt: 1 }, session }
      ).toArray();

      const callMap = new Map<string, any>();
      for (const call of callDocs) {
        callMap.set(call.callUuid, call);
      }

      const enrichedQueries = queryDocs.map(qDoc => {
        const parentCall = callMap.get(qDoc.callUuid);
        const isOutbound = parentCall?.direction === 'outbound';
        const effectivePhone = isOutbound
          ? (parentCall?.to || parentCall?.from || '')
          : (parentCall?.from || parentCall?.to || '');

        return {
          ...qDoc,
          from: effectivePhone || (qDoc.metadata as any)?.farmerPhone || '',
          createdAt: qDoc.createdAt || parentCall?.createdAt
        };
      });

      return { queries: enrichedQueries, total };
    } catch (error: any) {
      console.error(`[CALL_DETAILS_FLOW] CallDetailsRepository.getQueriesByPeriod: Error retrieving queries:`, error.stack || error);
      throw new InternalServerError(`Failed to get queries by period: ${error}`);
    }
  }

  async getQueryByReviewQuestionId(
    reviewQuestionId: string,
    session?: ClientSession
  ): Promise<CallQuery | null> {
    try {
      await this.init();
      const doc = await this.callQueriesCollection.findOne({ reviewQuestionId }, { session });
      return (doc as any) || null;
    } catch (error: any) {
      console.error(`[CallDetailsRepository] getQueryByReviewQuestionId error for ${reviewQuestionId}:`, error.stack || error);
      throw new InternalServerError(`Failed to get query by reviewQuestionId: ${error}`);
    }
  }

  async updateQueryByReviewQuestionId(
    reviewQuestionId: string,
    updateData: Partial<CallQuery>,
    session?: ClientSession
  ): Promise<CallQuery | null> {
    try {
      await this.init();
      const now = new Date();
      const result = await this.callQueriesCollection.findOneAndUpdate(
        { reviewQuestionId },
        {
          $set: {
            ...updateData,
            updatedAt: now,
          },
        },
        { session, returnDocument: 'after' }
      );
      return (result as any) || null;
    } catch (error: any) {
      console.error(`[CallDetailsRepository] updateQueryByReviewQuestionId error for ${reviewQuestionId}:`, error.stack || error);
      throw new InternalServerError(`Failed to update query by reviewQuestionId: ${error}`);
    }
  }

  async updateQueryById(
    queryId: string | ObjectId,
    updateData: Partial<CallQuery>,
    session?: ClientSession
  ): Promise<CallQuery | null> {
    try {
      await this.init();
      const now = new Date();
      const objectId = typeof queryId === 'string' && ObjectId.isValid(queryId) ? new ObjectId(queryId) : queryId;
      const result = await this.callQueriesCollection.findOneAndUpdate(
        { _id: objectId as any },
        {
          $set: {
            ...updateData,
            updatedAt: now,
          },
        },
        { session, returnDocument: 'after' }
      );
      return (result as any) || null;
    } catch (error: any) {
      console.error(`[CallDetailsRepository] updateQueryById error for ${queryId}:`, error.stack || error);
      throw new InternalServerError(`Failed to update query by ID: ${error}`);
    }
  }

  async getFollowUps(
    filter?: {
      reviewStatus?: any;
      farmerFollowUpStatus?: any;
      forUserId?: string;
      limit?: number;
      offset?: number;
    },
    session?: ClientSession
  ): Promise<{ queries: CallQuery[]; total: number }> {
    try {
      await this.init();
      const matchCriteria: any = {
        type: 'AI-drafted',
        callUuid: { $exists: true, $ne: null, $not: /^testing_/ },
      };

      if (filter?.reviewStatus) {
        matchCriteria.reviewStatus = Array.isArray(filter.reviewStatus)
          ? { $in: filter.reviewStatus }
          : filter.reviewStatus;
      }

      if (filter?.farmerFollowUpStatus) {
        matchCriteria.farmerFollowUpStatus = Array.isArray(filter.farmerFollowUpStatus)
          ? { $in: filter.farmerFollowUpStatus }
          : filter.farmerFollowUpStatus;
      }

      if (filter?.forUserId) {
        matchCriteria.$or = [
          // Pre-review / failed states are visible only to the submitting user
          {
            reviewStatus: { $in: ['pending_review', 'submission_failed', 'not_submitted'] },
            'metadata.submittedByAgentId': filter.forUserId,
          },
          // Reviewed states (approved / rejected) are visible only to webhook snapshot recipients
          {
            reviewStatus: { $in: ['approved', 'rejected'] },
            reviewNotifiedUserIds: filter.forUserId,
          },
          // Legacy reviewed docs without reviewNotifiedUserIds fall back to submitting agent only
          {
            reviewStatus: { $in: ['approved', 'rejected'] },
            reviewNotifiedUserIds: { $exists: false },
            'metadata.submittedByAgentId': filter.forUserId,
          },
        ];
      }

      const total = await this.callQueriesCollection.countDocuments(matchCriteria, { session });
      let cursor = this.callQueriesCollection.find(matchCriteria, { session }).sort({ createdAt: -1 });

      if (filter?.offset !== undefined) cursor = cursor.skip(filter.offset);
      if (filter?.limit !== undefined) cursor = cursor.limit(filter.limit);

      const queryDocs = await cursor.toArray();

      // Enrich with call phone numbers
      const callUuidSet = [...new Set(queryDocs.map(q => q.callUuid).filter(Boolean))];
      const callDocs = await this.callDetailsCollection.find(
        { callUuid: { $in: callUuidSet } },
        { projection: { callUuid: 1, from: 1, to: 1, direction: 1, createdAt: 1 }, session }
      ).toArray();

      const callMap = new Map<string, any>();
      for (const call of callDocs) {
        callMap.set(call.callUuid, call);
      }

      const enrichedQueries = queryDocs.map(qDoc => {
        const parentCall = callMap.get(qDoc.callUuid);
        const isOutbound = parentCall?.direction === 'outbound';
        const effectivePhone = isOutbound
          ? (parentCall?.to || parentCall?.from || '')
          : (parentCall?.from || parentCall?.to || '');

        return {
          ...qDoc,
          from: effectivePhone || (qDoc.metadata as any)?.farmerPhone || '',
        };
      });

      return { queries: enrichedQueries, total };
    } catch (error: any) {
      console.error(`[CallDetailsRepository] getFollowUps error:`, error.stack || error);
      throw new InternalServerError(`Failed to get follow-ups: ${error}`);
    }
  }

  async addSupervisorComment(
    callUuid: string,
    commentEntry: import('#shared/database/interfaces/ICallDetailsRepository.js').CallSupervisorComment,
    session?: ClientSession
  ): Promise<import('#shared/database/interfaces/ICallDetailsRepository.js').CallSupervisorComment[]> {
    try {
      await this.init();
      const updated = await this.callDetailsCollection.findOneAndUpdate(
        { callUuid },
        {
          $push: { supervisorComments: commentEntry as any },
          $set: { updatedAt: new Date() },
        },
        {
          returnDocument: 'after',
          projection: { supervisorComments: 1 },
          session,
        }
      );
      return (updated as any)?.supervisorComments || [commentEntry];
    } catch (error: any) {
      console.error(`[CallDetailsRepository] addSupervisorComment error for ${callUuid}:`, error.stack || error);
      throw new InternalServerError(`Failed to add supervisor comment: ${error}`);
    }
  }

  async getSupervisorCommentNotifications(
    userId: string,
    limit: number = 50,
    session?: ClientSession
  ): Promise<{
    notifications: import('#shared/database/interfaces/ICallDetailsRepository.js').SupervisorCommentNotificationItem[];
    unreadCount: number;
  }> {
    try {
      await this.init();
      const docs = await this.callDetailsCollection
        .find(
          {
            callUuid: { $not: /^testing_/ },
            'supervisorComments.notifiedUserIds': userId,
          },
          {
            projection: {
              callUuid: 1,
              from: 1,
              to: 1,
              direction: 1,
              createdAt: 1,
              supervisorComments: 1,
            },
            session,
          }
        )
        .sort({ updatedAt: -1 })
        .limit(Math.max(limit * 2, 100))
        .toArray();

      const flattened: import('#shared/database/interfaces/ICallDetailsRepository.js').SupervisorCommentNotificationItem[] = [];
      let unreadCount = 0;

      for (const doc of docs) {
        const comments = Array.isArray(doc.supervisorComments) ? doc.supervisorComments : [];
        for (const c of comments) {
          if (!Array.isArray(c.notifiedUserIds) || !c.notifiedUserIds.includes(userId)) {
            continue;
          }
          const isRead = Array.isArray(c.readByUserIds) && c.readByUserIds.includes(userId);
          if (!isRead) unreadCount++;
          flattened.push({
            callUuid: doc.callUuid,
            commentId: c.commentId,
            comment: c.comment,
            authorUserId: c.authorUserId,
            authorName: c.authorName,
            authorEmail: c.authorEmail,
            direction: doc.direction,
            from: doc.from,
            to: doc.to,
            createdAt: c.createdAt ? new Date(c.createdAt) : new Date(doc.createdAt || Date.now()),
            isRead,
          });
        }
      }

      flattened.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      return {
        notifications: flattened.slice(0, limit),
        unreadCount,
      };
    } catch (error: any) {
      console.error(`[CallDetailsRepository] getSupervisorCommentNotifications error:`, error.stack || error);
      throw new InternalServerError(`Failed to get supervisor comment notifications: ${error}`);
    }
  }

  async markSupervisorCommentRead(
    userId: string,
    params: { callUuid?: string; commentId?: string; markAll?: boolean },
    session?: ClientSession
  ): Promise<void> {
    try {
      await this.init();
      if (params.markAll) {
        await this.callDetailsCollection.updateMany(
          { 'supervisorComments.notifiedUserIds': userId },
          { $addToSet: { 'supervisorComments.$[c].readByUserIds': userId } as any },
          { arrayFilters: [{ 'c.notifiedUserIds': userId }], session }
        );
        return;
      }

      if (params.callUuid && params.commentId) {
        await this.callDetailsCollection.updateOne(
          {
            callUuid: params.callUuid,
            'supervisorComments.commentId': params.commentId,
          },
          { $addToSet: { 'supervisorComments.$[c].readByUserIds': userId } as any },
          { arrayFilters: [{ 'c.commentId': params.commentId }], session }
        );
        return;
      }

      if (params.callUuid) {
        await this.callDetailsCollection.updateOne(
          { callUuid: params.callUuid },
          { $addToSet: { 'supervisorComments.$[c].readByUserIds': userId } as any },
          { arrayFilters: [{ 'c.notifiedUserIds': userId }], session }
        );
      }
    } catch (error: any) {
      console.error(`[CallDetailsRepository] markSupervisorCommentRead error:`, error.stack || error);
      throw new InternalServerError(`Failed to mark supervisor comment read: ${error}`);
    }
  }
}
