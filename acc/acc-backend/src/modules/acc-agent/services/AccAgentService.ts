import { injectable } from 'inversify';
import axios, { AxiosInstance } from 'axios';
import { InternalServerError } from 'routing-controllers';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { aiConfig } from '../../../config/ai.js';
import { logger } from '#root/utils/logger.js';

@injectable()
export class AccAgentService {
  private readonly BASE_URL = aiConfig.accAgentBaseUrl;
  private readonly ASSISTANT_ID = aiConfig.accAgentAssistantId;
  private readonly TIMEOUT = aiConfig.accAgentTimeout;
  private readonly checkpointCache = new Map<string, string>();

  // SOCKS5 proxy agent for Tailscale network (127.0.0.1:1055) in Cloud Run userspace networking
  private readonly httpAgent = new SocksProxyAgent('socks5://127.0.0.1:1055', {
    keepAlive: true,
    maxSockets: 50,
  });
  private readonly directClient = axios.create();
  private socksProxyUnavailable = false;

  private isSocksProxyRefused(error: any): boolean {
    if (!error) return false;
    const msg = typeof error.message === 'string' ? error.message : '';
    if (msg.includes('ECONNREFUSED') && msg.includes('1055')) return true;
    if (error.code === 'ECONNREFUSED' && error.port === 1055) return true;
    if (error.cause?.code === 'ECONNREFUSED' && error.cause?.port === 1055) return true;
    return false;
  }

  private createAxiosInstance(targetUrl: string | undefined = this.BASE_URL): AxiosInstance {
    const isTailscale = !!targetUrl && /^https?:\/\/100\./.test(targetUrl);
    if (!isTailscale || this.socksProxyUnavailable) {
      return this.directClient;
    }

    const client = axios.create({
      httpAgent: this.httpAgent,
      httpsAgent: this.httpAgent,
    });

    client.interceptors.response.use(undefined, async (error) => {
      // If SOCKS5 proxy on 127.0.0.1:1055 is not running (e.g. local dev with native Tailscale), fall back to direct
      if (this.isSocksProxyRefused(error) && error.config && !error.config._retriedDirect) {
        this.socksProxyUnavailable = true;
        const retryConfig = { ...error.config, _retriedDirect: true } as any;
        delete retryConfig.httpAgent;
        delete retryConfig.httpsAgent;
        return this.directClient.request(retryConfig);
      }
      return Promise.reject(error);
    });

    return client;
  }

  /**
   * Step 1: Create a new thread/session
   */
  async createThread(): Promise<{ thread_id: string }> {
    const startTime = Date.now();
    const api = this.createAxiosInstance();
    try {
      const response = await api.post(
        `${this.BASE_URL}/threads`,
        {},
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );

      if (!response.data || !response.data.thread_id) {
        throw new InternalServerError('Invalid response from ACC Agent API: missing thread_id');
      }

      // console.log(`[AccAgentService] Thread created: ${response.data.thread_id} (${Date.now() - startTime}ms)`);
      return response.data;
    } catch (error: any) {
      const detail = error.message || error.cause?.message || error.cause?.errors?.map((e: any) => `${e.code}:${e.address}:${e.port}`).join(', ');
      logger.error({
        stage: 'AI_EXTRACTION',
        durationMs: Date.now() - startTime,
        message: `createThread failed: ${detail}`,
        statusCode: error.response?.status,
        code: error.code || error.cause?.code,
        stack: error.stack,
      });
      throw new InternalServerError('Failed to create ACC Agent thread');
    }
  }

  /**
   * Step 2: Extract data from transcript (auto-pauses after extraction)
   */
  async extractData(
    threadId: string,
    transcript: string,
    extractionType?: 'farmer_details' | 'query_details'
  ): Promise<{
    extracted_queries?: Array<{
      query: string;
      crop: string | null;
      standardized_domains: string[];
    }>;
    extracted_query: string;
    extracted_crop: string;
    extracted_state: string;
    extracted_district: string;
    extracted_domain?: string | string[];
    standardized_domains?: string[];
    extracted_name?: string;
    extracted_phone?: string;
    extracted_age?: number;
    extracted_gender?: string;
    extracted_village?: string;
    extracted_block?: string;
    extracted_primary_crop?: string;
    extracted_secondary_crops?: string[] | string;
    extracted_language_preference?: string;
    extracted_years_of_experience?: number;
    extracted_highest_education?: string;
    extracted_smartphones_at_home?: number;
  }> {
    const startTime = Date.now();
    const api = this.createAxiosInstance();
    try {
      // console.log(`[AccAgentService] Extracting data (${extractionType || 'all'}) from transcript for thread ${threadId} (transcript length: ${transcript.length})`);
      const response = await api.post(
        `${this.BASE_URL}/threads/${threadId}/runs/wait`,
        {
          assistant_id: this.ASSISTANT_ID,
          input: {
            transcript: transcript,
            ...(extractionType ? { extraction_type: extractionType } : {}),
          },
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );

      const data = response.data;

      if (!data && typeof data !== 'object') {
        throw new InternalServerError('Invalid response from ACC Agent API: empty response');
      }

      // Check standardized_domains array from server, fall back to extracted_domain
      const domainVal = data.standardized_domains || data.extracted_domain || '';

      // Normalize extracted_queries array from server
      let extractedQueries: Array<{ query: string; crop: string | null; standardized_domains: string[] }> | undefined = undefined;
      if (Array.isArray(data.extracted_queries)) {
        extractedQueries = data.extracted_queries.map((q: any) => ({
          query: q.query || q.extracted_query || '',
          crop: q.crop || q.extracted_crop || null,
          standardized_domains: Array.isArray(q.standardized_domains)
            ? q.standardized_domains
            : q.standardized_domains
              ? [q.standardized_domains]
              : Array.isArray(q.extracted_domain)
                ? q.extracted_domain
                : q.extracted_domain
                  ? [q.extracted_domain]
                  : [],
        }));
      } else if (data.extracted_query) {
        const doms = Array.isArray(domainVal) ? domainVal : domainVal ? [domainVal] : [];
        extractedQueries = [
          {
            query: data.extracted_query,
            crop: data.extracted_crop || null,
            standardized_domains: doms,
          },
        ];
      }

      const firstQuery = extractedQueries && extractedQueries.length > 0 ? extractedQueries[0] : null;

      const result = {
        extracted_queries: extractedQueries,
        extracted_query: data.extracted_query || firstQuery?.query || '',
        extracted_crop: data.extracted_crop || firstQuery?.crop || '',
        extracted_state: data.extracted_state || '',
        extracted_district: data.extracted_district || '',
        extracted_domain: domainVal || firstQuery?.standardized_domains || '',
        standardized_domains: Array.isArray(domainVal) ? domainVal : (domainVal ? [domainVal] : (firstQuery?.standardized_domains || [])),
        extracted_name: data.extracted_name || '',
        extracted_phone: data.extracted_phone || '',
        extracted_age: data.extracted_age !== undefined && data.extracted_age !== null ? Number(data.extracted_age) : undefined,
        extracted_gender: data.extracted_gender || '',
        extracted_village: data.extracted_village || '',
        extracted_block: data.extracted_block || '',
        extracted_primary_crop: data.extracted_primary_crop || '',
        extracted_secondary_crops: data.extracted_secondary_crops || data.extracted_secondary_crop || [],
        extracted_language_preference: data.extracted_language_preference || data.extracted_language || '',
        extracted_years_of_experience: data.extracted_years_of_experience !== undefined && data.extracted_years_of_experience !== null ? Number(data.extracted_years_of_experience) : undefined,
        extracted_highest_education: data.extracted_highest_education || data.extracted_highest_educated || '',
        extracted_smartphones_at_home: data.extracted_smartphones_at_home !== undefined && data.extracted_smartphones_at_home !== null ? Number(data.extracted_smartphones_at_home) : undefined,
      };
      // console.log(`📋 [EXTRACTION_DATA] (AccAgentService) Raw extraction output for thread ${threadId}:`, data);
      // console.log(`✅ [AccAgentService] Data extracted for thread ${threadId} (${Date.now() - startTime}ms): queries=${extractedQueries?.length || 0}, query="${result.extracted_query}", crop="${result.extracted_crop}", domain="${JSON.stringify(result.extracted_domain)}"`);
      return result;
    } catch (error: any) {
      logger.error({
        stage: 'AI_EXTRACTION',
        threadId,
        durationMs: Date.now() - startTime,
        message: `extractData failed: ${error.message}`,
        statusCode: error.response?.status,
        code: error.code,
        stack: error.stack,
      });
      throw new InternalServerError('Failed to extract data from transcript using ACC Agent');
    }
  }

  /**
   * Step 3: Update state if human edits the extracted data
   */
  async updateState(
    threadId: string,
    correctedData: {
      query: string;
      crop: string;
      state: string;
      district: string;
      block?: string;
      village?: string;
      domain: string | string[];
      season: string;
      farmerName?: string;
      farmerPhone?: string;
      farmerAge?: number;
      farmerGender?: string;
      farmerVillage?: string;
      farmerBlock?: string;
      farmerPrimaryCrop?: string;
      farmerSecondaryCrops?: string[] | string;
      farmerLanguagePreference?: string;
      farmerYearsOfExperience?: number;
      farmerHighestEducation?: string;
      farmerSmartphonesAtHome?: number;
      queries?: Array<{
        query: string;
        crop?: string | null;
        standardized_domains?: string[];
      }>;
    }
  ): Promise<void> {

    const startTime = Date.now();
    const api = this.createAxiosInstance();
    try {
      // console.log(`🔄 [AccAgentService] Updating state for thread ${threadId}: query="${correctedData.query}", crop="${correctedData.crop}", domain="${JSON.stringify(correctedData.domain)}"`);
      const domainsArray = Array.isArray(correctedData.domain)
        ? correctedData.domain
        : typeof correctedData.domain === 'string' && correctedData.domain
          ? [correctedData.domain]
          : [];

      const extractedQueries = correctedData.queries && correctedData.queries.length > 0
        ? correctedData.queries.map(q => ({
          query: q.query,
          crop: q.crop !== undefined ? q.crop : (correctedData.crop || null),
          standardized_domains: Array.isArray(q.standardized_domains) ? q.standardized_domains : domainsArray,
        }))
        : [
          {
            query: correctedData.query,
            crop: correctedData.crop || null,
            standardized_domains: domainsArray,
          },
        ];

      const response = await api.post(
        `${this.BASE_URL}/threads/${threadId}/state`,
        {
          as_node: 'extract',
          values: {
            extracted_query: correctedData.query,
            extracted_queries: extractedQueries,
            extracted_crop: correctedData.crop,
            extracted_state: correctedData.state,
            extracted_district: correctedData.district,
            standardized_domains: domainsArray,
            extracted_season: correctedData.season,
            extracted_name: correctedData.farmerName,
            extracted_phone: correctedData.farmerPhone,
            extracted_age: correctedData.farmerAge,
            extracted_gender: correctedData.farmerGender,
            extracted_village: correctedData.farmerVillage,
            extracted_block: correctedData.farmerBlock,
            extracted_primary_crop: correctedData.farmerPrimaryCrop,
            extracted_secondary_crops: correctedData.farmerSecondaryCrops,
            extracted_language_preference: correctedData.farmerLanguagePreference,
            extracted_years_of_experience: correctedData.farmerYearsOfExperience,
            extracted_highest_education: correctedData.farmerHighestEducation,
            extracted_smartphones_at_home: correctedData.farmerSmartphonesAtHome,
          },
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );

      const checkpointId = response.data?.checkpoint?.checkpoint_id || response.data?.checkpoint_id;
      if (checkpointId) {
        this.checkpointCache.set(threadId, checkpointId);
        // console.log(`💾 [AccAgentService] Cached checkpoint ${checkpointId} for thread ${threadId}`);
      }

      // console.log(`✅ [AccAgentService] State updated for thread ${threadId} (${Date.now() - startTime}ms)`);
    } catch (error: any) {
      logger.error({
        stage: 'AI_EXTRACTION',
        threadId,
        durationMs: Date.now() - startTime,
        message: `updateState failed: ${error.message}`,
        statusCode: error.response?.status,
        code: error.code,
        stack: error.stack,
      });
      throw new InternalServerError('Failed to update ACC Agent thread state');
    }
  }

  async checkpointId(threadId: string): Promise<string | undefined> {
    if (this.checkpointCache.has(threadId)) {
      const cached = this.checkpointCache.get(threadId);
      this.checkpointCache.delete(threadId);
      // console.log(`[AccAgentService] Using cached checkpoint ${cached} for thread ${threadId}`);
      return cached;
    }

    const api = this.createAxiosInstance();
    try {
      // Try GET request first (standard LangGraph API for getting state)
      const response = await api.get(
        `${this.BASE_URL}/threads/${threadId}/state`,
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );
      const checkpointId = response.data?.checkpoint?.checkpoint_id || response.data?.checkpoint_id;
      if (checkpointId) return checkpointId;
    } catch (e: any) {
      // console.warn(`[AccAgentService] GET /state failed, trying POST fallback: ${e.message}`);
    }

    try {
      // Fallback POST request with an empty body to retrieve the state
      const response = await api.post(
        `${this.BASE_URL}/threads/${threadId}/state`,
        {},
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );
      return response.data?.checkpoint?.checkpoint_id || response.data?.checkpoint_id;
    } catch (error: any) {
      logger.error({
        stage: 'AI_EXTRACTION',
        threadId,
        message: `checkpointId failed: ${error.message}`,
        statusCode: error.response?.status,
        code: error.code,
        stack: error.stack,
      });
      return undefined;
    }
  }

  /**
   * Step 4: Resume execution and get final answer
   */
  async resumeAndGetAnswer(threadId: string): Promise<{ final_answer: string }> {
    const startTime = Date.now();
    const checkpointId = await this.checkpointId(threadId);
    const api = this.createAxiosInstance();
    try {
      // console.log(`[AccAgentService] Resuming thread ${threadId} (checkpoint: ${checkpointId})`);
      const response = await api.post(
        `${this.BASE_URL}/threads/${threadId}/runs/wait`,
        {
          assistant_id: this.ASSISTANT_ID,
          ...(checkpointId ? { checkpoint: { checkpoint_id: checkpointId } } : {}),
        },
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );
      const data = response.data;
      const rawFinalAnswer = data?.final_answer || data?.values?.final_answer;
      if (!rawFinalAnswer && !data?.values) {
        throw new InternalServerError('Invalid response from ACC Agent API: missing final_answer');
      }

      let finalAnswer = rawFinalAnswer;
      try {
        const parsed = typeof finalAnswer === 'string' ? JSON.parse(finalAnswer) : finalAnswer;
        if (parsed && typeof parsed === 'object') {
          if (parsed.final_answer) {
            finalAnswer = parsed.final_answer;
          } else {
            const answersList = Array.isArray(parsed.answers)
              ? parsed.answers
              : (Array.isArray(parsed.final_answers) ? parsed.final_answers : []);
            if (answersList.length > 0) {
              finalAnswer = answersList[answersList.length - 1]?.answer || '';
            }
          }
        }
      } catch (e) {
      }

      // console.log(`✅ [AccAgentService] Got final answer for thread ${threadId} (${Date.now() - startTime}ms, answer length: ${typeof finalAnswer === 'string' ? finalAnswer.length : 0})`);
      return {
        final_answer: typeof finalAnswer === 'string' ? finalAnswer : '',
      };
    } catch (error: any) {
      logger.error({
        stage: 'AI_GENERATION',
        threadId,
        durationMs: Date.now() - startTime,
        message: `resumeAndGetAnswer failed: ${error.message}`,
        statusCode: error.response?.status,
        code: error.code,
        stack: error.stack,
      });
      throw new InternalServerError('Failed to get final answer from ACC Agent');
    }
  }

  /**
   * Step 5: Get thread state (returns full state, with parsed final_answer if available)
   */
  async getThreadState(threadId: string): Promise<any> {
    const startTime = Date.now();
    const api = this.createAxiosInstance();
    try {
      // console.log(`🔄 [AccAgentService] Getting thread state for ${threadId}`);
      const response = await api.get(
        `${this.BASE_URL}/threads/${threadId}/state`,
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: this.TIMEOUT,
        }
      );

      const data = response.data;
      if (data && data.values) {
        const values = data.values;
        if (typeof values.final_answer === 'string') {
          try {
            values.final_answer = JSON.parse(values.final_answer);
          } catch (e) {
            // Keep as string if it is not stringified JSON
          }
        }
        // Also ensure final_answer is populated at the root level of the response
        if (values.final_answer) {
          if (typeof values.final_answer === 'string') {
            data.final_answer = values.final_answer;
          } else if (values.final_answer.final_answer) {
            data.final_answer = values.final_answer.final_answer;
          } else {
            const answersList = Array.isArray(values.final_answer.answers)
              ? values.final_answer.answers
              : (Array.isArray(values.final_answer.final_answers) ? values.final_answer.final_answers : []);
            if (answersList.length > 0) {
              data.final_answer = answersList[answersList.length - 1]?.answer || '';
            } else {
              data.final_answer = '';
            }
          }
        }
      }
      // console.log(`✅ [AccAgentService] Got thread state for ${threadId} (${Date.now() - startTime}ms)`);
      return data;
    } catch (error: any) {
      logger.error({
        stage: 'AI_EXTRACTION',
        threadId,
        durationMs: Date.now() - startTime,
        message: `getThreadState failed: ${error.message}`,
        statusCode: error.response?.status,
        code: error.code,
        stack: error.stack,
      });
      throw new InternalServerError('Failed to fetch ACC Agent thread state');
    }
  }
}
