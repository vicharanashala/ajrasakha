import {IQuestionRepository} from '#root/shared/database/interfaces/IQuestionRepository.js';
import {IQuestionSubmissionRepository} from '#root/shared/database/interfaces/IQuestionSubmissionRepository.js';
import {BaseService, MongoDatabase} from '#root/shared/index.js';
import {GLOBAL_TYPES} from '#root/types.js';
import {inject, injectable} from 'inversify';
import {ClientSession, ObjectId} from 'mongodb';
import {
  IQuestion,
  IQuestionSubmission,
  ISubmissionHistory,
  IAnswer,
  INotificationType,
  IQuestionPriority,
  IReroute,
  RerouteStatus,
  IRerouteHistory,
} from '#root/shared/interfaces/models.js';
import {
  BadRequestError,
  InternalServerError,
  NotFoundError,
  UnauthorizedError,
} from 'routing-controllers';

import {IReRouteRepository} from '#root/shared/database/interfaces/IReRouteRepository.js';
import {IUserRepository} from '#root/shared/database/interfaces/IUserRepository.js';
import {NotificationService} from '#root/modules/core/index.js';
import { AllocatedQuestionsBodyDto, GetDetailedQuestionsQuery } from '../classes/validators/QuestionValidators.js';
import { IReRouteService } from '../interfaces/IRerouteService.js';
import { IModeratorQueueService } from '#root/modules/question/interfaces/IModeratorQueueService.js';

@injectable()
export class ReRouteService extends BaseService implements IReRouteService {
  constructor(
    @inject(GLOBAL_TYPES.Database)
    private readonly mongoDatabase: MongoDatabase,

    @inject(GLOBAL_TYPES.ReRouteRepository)
    private readonly reRouteRepository: IReRouteRepository,

    @inject(GLOBAL_TYPES.UserRepository)
    private readonly userRepo: IUserRepository,

    @inject(GLOBAL_TYPES.NotificationService)
    private readonly notificationService: NotificationService,

    @inject(GLOBAL_TYPES.QuestionRepository)
    private readonly questionRepo: IQuestionRepository,

    @inject(GLOBAL_TYPES.QuestionSubmissionRepository)
    private readonly submissionRepo: IQuestionSubmissionRepository,

    @inject(GLOBAL_TYPES.ModeratorQueueService)
    private readonly moderatorQueueService: IModeratorQueueService,
  ) {
    super(mongoDatabase);
  }

  /**
   * Event-driven moderator-queue allocation. Call after a moderator reroutes a question
   * (which frees the moderator) so they immediately pick up their next in-review question.
   * Fire-and-forget and idempotent — never affects the reroute that triggered it.
   */
  private triggerModeratorQueueAllocation(context: string): void {
    void this.moderatorQueueService
      .runModeratorQueueCron()
      .catch(err =>
        console.error(
          `[${context}] event-driven moderator-queue allocation failed:`,
          err?.message,
        ),
      );
  }

  /*async addrerouteAnswer(
    questionId: string,
    expertId: string,
    answerId: string,
    moderatorId: string,
    comment: string,
    status: RerouteStatus,
  ) {
    try {
      const existingReRoute =
  await this.reRouteRepository.findByQuestionId(questionId);

if (existingReRoute?.reroutes.at(-1)?.status === "pending") {
  throw new BadRequestError(
    "The answer is in review state, you cannot assign a new expert"
  );
}
      return await this._withTransaction(async (session: ClientSession) => {
        const expert = await this.userRepo.findById(expertId.toString());
        if (!expert) {
          throw new NotFoundError('Expert not found');
        }
        const now = new Date();
        const rerouteHistory: IRerouteHistory = {
          reroutedBy: new ObjectId(moderatorId),
          reroutedTo: new ObjectId(expertId),
          reroutedAt: now,
          answerId:  new ObjectId(answerId),
          status,
          comment,
          updatedAt: now,
        };
        const isIncrement = true;
        const message = 'Moderator has been re routed a review for you';
        const title = 'Re route review assigned';
        const entityId = questionId.toString();
        const userId = expertId.toString();
        const type = 're-routed';
        if (!existingReRoute) {
          const payload: IReroute = {
            answerId: new ObjectId(answerId),
            questionId: new ObjectId(questionId),
            reroutes: [rerouteHistory],
            createdAt: now,
            updatedAt: now,
          };
          await this.reRouteRepository.addrerouteAnswer(payload, session);
        } else {
          const lastExpert = existingReRoute.reroutes.at(-1).reroutedTo;
          const lastStatus=existingReRoute.reroutes.at(-1).status
         
          if (lastStatus=="pending") {
            throw new BadRequestError('The answer is in review state you can not assign new expert please refresh the page');
          }

          await this.reRouteRepository.pushRerouteHistory(
            answerId,
            existingReRoute._id.toString(),
            rerouteHistory,
            now,
            session,
          );
        }
        const updateWorkload = this.userRepo.updateReputationScore(
          expertId.toString(),
          isIncrement,
          session,
        );
        const sendNotification = this.notificationService.saveTheNotifications(
          message,
          title,
          entityId,
          userId,
          type,
          session,
        );
        const updateQuestion = this.questionRepo.updateQuestionStatus(
          questionId.toString(),
          're-routed',
          null,
          session,
        );
       await updateWorkload;
       await sendNotification;
       await updateQuestion;
        return;
      });
    } catch (error) {
      throw new InternalServerError(`Failed to add expert: ${error}`);
    }
  }*/
  async addrerouteAnswer(
    questionId: string,
    expertId: string,
    answerId: string,
    moderatorId: string,
    comment: string,
    status: RerouteStatus,
  ): Promise<{ isAssigned: boolean }> {
    try {
      const result = await this._withTransaction(async (session: ClientSession) => {

        /* ---------------------------------------------------
         * 1️⃣ VALIDATE EXPERT (inside transaction)
         * --------------------------------------------------- */
        const expert = await this.userRepo.findById(expertId, session);
        if (!expert) {
          throw new NotFoundError('Expert not found');
        }
  
        const now = new Date();
  
        /* ---------------------------------------------------
         * 2️⃣ READ reroute INSIDE transaction
         * --------------------------------------------------- */
        const existingReRoute =
          await this.reRouteRepository.findByQuestionId(questionId, session);
  
        if (
          existingReRoute?.reroutes?.length &&
          existingReRoute.reroutes.at(-1)?.status === 'pending'
        ) {
          throw new BadRequestError(
            'The answer is already rerouted, you cannot assign a new expert. Please reload',
          );
        }

        /* ---------------------------------------------------
         * 2.5️⃣ CHECK EXPERT ACTIVE WORKLOAD
         * Single-allocation: If activeCount === 0 -> assign immediately;
         * If activeCount >= 1 -> queue as pending unassigned.
         * --------------------------------------------------- */
        const activeCount = await this.submissionRepo.getExpertActiveCount(expertId);
        const isAssigned = activeCount === 0;
  
        /* ---------------------------------------------------
         * 3️⃣ BUILD reroute history
         * --------------------------------------------------- */
        const rerouteHistory: IRerouteHistory = {
          reroutedBy: new ObjectId(moderatorId),
          reroutedTo: new ObjectId(expertId),
          reroutedAt: now,
          answerId: new ObjectId(answerId),
          status,
          comment,
          updatedAt: now,
          isAssigned,
          assignedAt: isAssigned ? now : null,
        };
  
        /* ---------------------------------------------------
         * 4️⃣ INSERT / UPDATE reroute document
         * --------------------------------------------------- */
        if (!existingReRoute) {
          const payload: IReroute = {
            answerId: new ObjectId(answerId),
            questionId: new ObjectId(questionId),
            reroutes: [rerouteHistory],
            createdAt: now,
            updatedAt: now,
          };
  
          await this.reRouteRepository.addrerouteAnswer(payload, session);
        } else {
          const lastStatus = existingReRoute.reroutes.at(-1)?.status;
  
          if (lastStatus === 'pending') {
            throw new BadRequestError(
              'The answer is already under review. Please refresh the page.',
            );
          }
  
          await this.reRouteRepository.pushRerouteHistory(
            answerId,
            existingReRoute._id.toString(),
            rerouteHistory,
            now,
            session,
          );
        }
  
        /* ---------------------------------------------------
         * 5️⃣ SIDE EFFECTS (ALL WITH SAME SESSION)
         * --------------------------------------------------- */
        if (isAssigned) {
          await this.userRepo.updateReputationScore(
            expertId,
            true,
            session,
          );
    
          await this.notificationService.saveTheNotifications(
            'Moderator has re-routed a review for you',
            'Re-route review assigned',
            questionId,
            expertId,
            're-routed',
            session,
          );

          await this.submissionRepo.setCurrentExpertAllocatedAt(
            questionId,
            now,
            session,
          );
        }
  
        await this.questionRepo.updateQuestionStatus(
          questionId,
          're-routed',
          null,
          session,
        );
  
        return { isAssigned };
      });

      // Transaction committed. The question stays with the moderator (moderatorId
      // and the assignedQuestionIds entry are kept), but its status is now 're-routed'
      // which is non-blocking — so the moderator has free capacity again for that
      // source group. Run the moderator queue so they immediately pick up their next
      // in-review question (they can hold many re-routed alongside their active ones).
      this.triggerModeratorQueueAllocation('addrerouteAnswer');

      return result;
    } catch (error) {
      throw new InternalServerError(
        `Failed to add expert: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  

  async getAllocatedQuestions(userId: string, query: GetDetailedQuestionsQuery, body: AllocatedQuestionsBodyDto) {
    return await this._withTransaction(async (session: ClientSession) => {
      const expert = await this.userRepo.findById(userId.toString());
      if (!expert) {
        throw new NotFoundError('Expert not found');
      }
      return await this.reRouteRepository.getAllocatedQuestions(userId.toString(), query, session, body);
    });
  }
  async getQuestionById(questionId: string,userId:string){
    try {
      return this._withTransaction(async (session: ClientSession) => {
        const currentQuestion = await this.questionRepo.getById(questionId);

        if (!currentQuestion)
          throw new NotFoundError(
            `Failed to find question with id: ${questionId}`,
          );
          let result= await this.reRouteRepository.getAllocatedQuestionsByID(questionId,userId,session)
          
          

        // Only author needs to see ai initial answer
        let aiInitialAnswer = '';

        

        return {
          id: currentQuestion._id.toString(),
          text: currentQuestion.question,
          source: currentQuestion.source,
          details: currentQuestion.details,
          status: currentQuestion.status,
          priority: currentQuestion.priority,
          aiInitialAnswer,
          createdAt: new Date(currentQuestion.createdAt).toLocaleString(),
          updatedAt: new Date(currentQuestion.updatedAt).toLocaleString(),
          totalAnswersCount: currentQuestion.totalAnswersCount,
          history: result,
          pae_review: currentQuestion.pae_review,
          // currentAnswers: currentAnswers.map(currentAnswer => ({
          //   id: currentAnswer._id.toString(),
          //   answer: currentAnswer.answer,
          //   isFinalAnswer: currentAnswer.isFinalAnswer,
          //   createdAt: currentAnswer.createdAt,
          // })),
        };
      });

        // const currentAnswers = await this.answerRepo.getByQuestionId(
        //   questionId,
        //   session,
        // );

           
       
          // currentAnswers: currentAnswers.map(currentAnswer => ({
          //   id: currentAnswer._id.toString(),
          //   answer: currentAnswer.answer,
          //   isFinalAnswer: currentAnswer.isFinalAnswer,
          //   createdAt: currentAnswer.createdAt,
          // })),
        
      
    } catch (error) {
      throw new InternalServerError(
        `Failed to get unanswered questions: ${error}`,
      );
    }
  }


  async rejectRerouteRequest(rerouteId:string,questionId:string,expertId:string,moderatorId:string,reason:string,role:string){
    try {
      return await this._withTransaction(async (session:ClientSession) => {
        const existingReRoute = await this.reRouteRepository.findByQuestionId(
          questionId,
          session,
        );
        const lastStatus=existingReRoute.reroutes.at(-1).status
       
        if (lastStatus=="expert_rejected"||lastStatus=="moderator_rejected") {
          throw new BadRequestError('You have already rejected the response please refresh the page');
          
        }
        await this.reRouteRepository.rejectRerouteRequest(rerouteId,reason,role,session)
        
        if(role=="expert")
        {
          const user = await this.userRepo.findById(expertId,session)
          const isIncrement=false
          const title="Re Route request rejected"
          const type:INotificationType='re-routed-rejected-expert'
          const message = `The expert ${user.email} has been rejected the re route request you sent`
          const updateReputation= this.userRepo.updateReputationScore(expertId.toString(),isIncrement,session)
          const sendNotification=this.notificationService.saveTheNotifications(message,title,questionId.toString(),moderatorId.toString(),type,session)
          await Promise.all([updateReputation,sendNotification])
        }
        else{
          const user = await this.userRepo.findById(moderatorId,session)
          const isIncrement=false
          const title="Re Route request rejected"
          const type:INotificationType='re-routed-rejected-moderator'
          const message = `The moderator ${user.email} has been rejected the re route request which sent to you`
          const updateReputation= this.userRepo.updateReputationScore(expertId.toString(),isIncrement,session)
          const sendNotification=this.notificationService.saveTheNotifications(message,title,questionId.toString(),expertId.toString(),type,session)
          await Promise.all([updateReputation,sendNotification])

        }
        await this.questionRepo.updateQuestionStatus(
          questionId,
          'in-review',
          null,
          session,
        );
        
        return
      })
    } catch (error) {
      throw new BadRequestError(
        "You have already rejected the response please refresh the page"
      );
    }
  }

  async getRerouteHistory(answerId:string){
    return await this._withTransaction(async (session:ClientSession) => {
      return await this.reRouteRepository.getRerouteHistory(answerId,session)
    })
  }

  async moderatorReject(questionId:string,expertId:string,status:RerouteStatus,reason:string){
    return await this._withTransaction(async (session:ClientSession) => {
      return await this.reRouteRepository.updateStatus(questionId.toString(),expertId.toString(),status,undefined,reason,session)
    })
  }
}
