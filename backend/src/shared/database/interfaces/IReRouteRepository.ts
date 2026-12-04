import {
  Analytics,
  DashboardResponse,
  GoldenDatasetEntry,
  GoldenDataViewType,
  ModeratorApprovalRate,
  QuestionStatusOverview,
} from '#root/modules/dashboard/validators/DashboardValidators.js';
import { AllocatedQuestionsBodyDto, GetDetailedQuestionsQuery } from '#root/modules/question/classes/validators/QuestionVaidators.js';
import {
  IQuestion,
  IReroute,
  IRerouteHistory,
  IUser,
  QuestionSource,
  QuestionStatus,
  RerouteStatus,
} from '#root/shared/interfaces/models.js';
import {ClientSession} from 'mongodb';

/**
 * Interface representing a repository for question-related operations.
 */
export interface IReRouteRepository {
  /**
   * Adds multiple questions for a specific context and user.
   * @param userId - The ID of the user creating the questions.
   * @param contextId - The ID of the context the questions belong to.
   * @param questions - An array of question strings.
   * @param session - Optional MongoDB client session for transactions.
   * @returns A promise that resolves to an object containing the number of inserted questions.
   */
 
  addrerouteAnswer(payload:IReroute,session?:ClientSession):Promise<string>
  findByQuestionId(questionId:string,session?:ClientSession):Promise<IReroute>
  pushRerouteHistory(
    answerId:string,
    rerouteId: string,
    history: IRerouteHistory,
    updatedAt: Date,
    session?: ClientSession,
  ): Promise<void>
  getAllocatedQuestions(userId: string, query: GetDetailedQuestionsQuery, session?: ClientSession, body?: AllocatedQuestionsBodyDto): Promise<any>
  rejectRerouteRequest(rerouteId:string,reason:string,role:string,session?:ClientSession):Promise<number>
  getRerouteHistory(answerId: string, session?: ClientSession)
  getAllocatedQuestionsByID(questionId?:string,userId?:string,session?:ClientSession)
  updateStatus(questionId:string,expertId:string,status:RerouteStatus,answerId?:string,moderatorRejectedReason?:string,session?:ClientSession)
  findPendingUnassignedReroutes(sources?: QuestionSource[]): Promise<any[]>
  assignPendingReroute(questionId: string, expertId: string, session?: ClientSession): Promise<void>
  findDelayedAssignedReroutes(sources?: QuestionSource[]): Promise<any[]>
  markRerouteDelayNotified(questionId: string, session?: ClientSession): Promise<void>
}
