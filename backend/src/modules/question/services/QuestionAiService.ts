import 'reflect-metadata';
import {inject, injectable} from 'inversify';
import axios from 'axios';
import {ObjectId} from 'mongodb';
import {InternalServerError} from 'routing-controllers';
import {CORE_TYPES} from '#root/modules/core/types.js';
import {AiService} from '#root/modules/ai/services/AiService.js';
import {GeneratedQuestionResponse} from '../classes/validators/QuestionVaidators.js';

/**
 * AI question helpers extracted from QuestionService: generating
 * questions from raw or call context and call summaries. QuestionService keeps thin
 * delegating wrappers for each of these.
 */
@injectable()
export class QuestionAiService {
  constructor(
    @inject(CORE_TYPES.AIService)
    private readonly aiService: AiService,
  ) {}

  async getQuestionFromRawContext(
    // While text to speech
    context: string,
  ): Promise<GeneratedQuestionResponse[]> {
    const questions = await this.aiService.getQuestionByContext(context);
    // SAMPLE RESPONSE (mocked because API doesn't work locally)
    /* const questions: any = {
       reviewer: [
         {
           id: "697dbfb7622aa3a183070682",
           question: "How to control stem borer grubs in paddy crop?",
           answer: "Stem borer is one of the most destructive pests of paddy (rice) crop...",
           source: "AGRI_EXPERT",
           details: {
             state: "Haryana",
             district: "HISSAR",
             crop: "Paddy",
             season: "KHARIF",
             domain: "Pest",
           },
           score: 0.9331517815589905,
         },
         {
           id: "695b446528ae67127339da95",
           question: "How to control Stem Borer infestation in Paddy?",
           answer: "Stem borer is one of the most destructive pests affecting paddy crops in India...",
           source: "AGRI_EXPERT",
           details: {
             state: "UTTAR PRADESH",
             district: "CHANDAULI",
             crop: "Paddy",
             season: "Kharif",
             domain: "Plant Protection",
           },
           score: 0.932569146156311,
         },
       ],
   
       golden: [
         {
           question: "How to prevent stem borer in paddy?",
           answer: "Stem borer in paddy is a major pest and shows distinct symptoms...",
           metadata: {
             "Agri Specialist": "Gonnabathula Girishma",
             Crop: "Paddy Dhan",
             District: "YADADRI BHUVANAGIRI",
             Season: "Kharif",
             State: "TELANGANA",
           },
           score: 0.9287769794464111,
         },
       ],
   
       pop: [
         {
           text: "Rice stem borers: The larvae of these insects bore into the stem and cause damage from July to October...",
           metadata: {
             page_no: 24,
             headings: ["A. Insect Pests"],
             source:
               "https://storage.googleapis.com/annam-dataset/pops/Punjab_Kharif_2025.pdf",
           },
           score: 0.9020636677742004,
         },
       ],
     };*/
    const merged = [
      ...(questions.reviewer || []).map((item: any) => ({
        question: item.question,
        answer: item.answer,
        agri_specialist: item.source || 'AGRI_EXPERT',
        referenceSource: 'reviewer',
      })),

      ...(questions.golden || []).map((item: any) => ({
        question: item.question,
        answer: item.answer,
        agri_specialist: item.metadata?.['Agri Specialist'] || 'Unknown',
        referenceSource: 'golden',
      })),

      ...(questions.pop || []).map((item: any) => ({
        question: 'Reference Information',
        answer: item.text,
        agri_specialist: 'POP_DOCUMENT',
        referenceSource: 'pop',
      })),
    ];
    const uniqueQuestions = Array.from(
      new Map(merged.map(q => [q.question, q])).values(),
    ).map(q => ({
      ...q,
      id: new ObjectId().toString(),
    }));
    return uniqueQuestions;
  }

  /**
   * Generate questions from call context (audio transcription)
   */
  async getQuestionFromCallContext(
    context: string,
    state?: string,
    crop?: string,
  ): Promise<GeneratedQuestionResponse[]> {
    try {
      const payload: any = {query: context};
      if (state) payload.state = state;
      if (crop) payload.crop = crop;

      const agentSearchResponse = await axios.post(
        'http://100.100.108.44:6002/search',
        payload,
        {timeout: 100000},
      );
      console.log(
        'Agent Search Output:',
        JSON.stringify(agentSearchResponse.data, null, 2),
      );

      const data = agentSearchResponse.data || {};

      // Send this in the appropriate format expected by the frontend
      let formattedResponse: any[] = [];

      if (
        data &&
        (Array.isArray(data.reviewer) ||
          Array.isArray(data.golden) ||
          Array.isArray(data.pop))
      ) {
        formattedResponse = [
          ...(data.reviewer || []).map((item: any) => ({
            question: item.question,
            answer: item.answer || item.text,
            agri_specialist:
              item.agri_expert ||
              item.agri_specialist ||
              item.source ||
              'AGRI_EXPERT',
            referenceSource: 'reviewer',
            id: item.id || new ObjectId().toString(),
          })),
          ...(data.golden || []).map((item: any) => ({
            question: item.question,
            answer: item.answer || item.text,
            agri_specialist:
              item.agri_expert ||
              item.agri_specialist ||
              item.metadata?.['Agri Specialist'] ||
              'Unknown',
            referenceSource: 'golden',
            id: item.id || new ObjectId().toString(),
          })),
          ...(data.pop || []).map((item: any) => ({
            question: 'Reference Information',
            answer: item.text,
            agri_specialist: 'POP_DOCUMENT',
            referenceSource: 'pop',
            id: item.id || new ObjectId().toString(),
          })),
        ];
      } else if (data && Array.isArray(data.results)) {
        // Map the results array from the agent_search response
        formattedResponse = data.results.map((item: any) => ({
          question: item.question || data.extracted_question || context,
          answer: item.answer || item.text || 'Answer not available',
          agri_specialist: item.source || 'AGRI_EXPERT',
          referenceSource: 'agent_search',
          id: item.id || new ObjectId().toString(),
        }));
      } else if (Array.isArray(data)) {
        formattedResponse = data.map((item: any) => ({
          question: item.question || context,
          answer: item.answer || item.response || JSON.stringify(item),
          agri_specialist: item.agri_specialist || item.source || 'AGRI_EXPERT',
          referenceSource: item.referenceSource || 'agent_search',
          id: item.id || new ObjectId().toString(),
        }));
      } else if (data && typeof data === 'object') {
        formattedResponse = [
          {
            question: data.extracted_question || data.question || context,
            answer: data.answer || data.response || JSON.stringify(data),
            agri_specialist:
              data.agri_specialist || data.source || 'AGRI_EXPERT',
            referenceSource: data.referenceSource || 'agent_search',
            id: data.id || new ObjectId().toString(),
          },
        ];
      }

      // Deduplicate by question text
      const uniqueQuestions = Array.from(
        new Map(formattedResponse.map(q => [q.question, q])).values(),
      ).map(q => ({
        ...q,
        id: q.id || new ObjectId().toString(),
      }));

      return uniqueQuestions;
    } catch (error) {
      console.error('Failed to generate questions from call context:', error);
      throw new InternalServerError(
        'Failed to generate questions from call context',
      );
    }
  }

  async getCallSummary(query: string): Promise<any> {
    try {
      const extractResponse = await axios.post(
        'http://100.100.108.44:6002/extract',
        {query},
        {timeout: 100000},
      );
      return extractResponse.data;
    } catch (error) {
      console.error('Failed to generate call summary:', error);
      throw new InternalServerError('Failed to generate call summary');
    }
  }
}
