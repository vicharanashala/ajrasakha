import {
  IAnswer,
  IQuestion,
  IUser,
  SourceItem,
  IQuestionSubmission,
  PreviousAnswersItem,
  IReroute
} from '#root/shared/interfaces/models.js';
import {GLOBAL_TYPES} from '#root/types.js';
import {inject} from 'inversify';
import {AggregationCursor, ClientSession, Collection, ObjectId} from 'mongodb';
import {MongoDatabase} from '../MongoDatabase.js';
import {isValidObjectId} from '#root/utils/isValidObjectId.js';
import {BadRequestError, InternalServerError} from 'routing-controllers';
import {
  IAnswerRepository,
  ClosedAnswerFilters,
} from '#root/shared/database/interfaces/IAnswerRepository.js';
import {
  Analytics,
  AnalyticsItem,
  AnalyticsTableRow,
  AnswerStatusOverview,
  ModeratorApprovalRate,
} from '#root/modules/dashboard/validators/DashboardValidators.js';
import { SubmissionResponse } from '#root/modules/answer/classes/validators/AnswerValidator.js';

export class AnswerRepository implements IAnswerRepository {
  private AnswerCollection: Collection<IAnswer>;
  private QuestionCollection: Collection<IQuestion>;
  private usersCollection!: Collection<IUser>;
  private QuestionSubmissionCollection: Collection<IQuestionSubmission>;
  private ReRouteCollection: Collection<IReroute>;

  constructor(
    @inject(GLOBAL_TYPES.Database)
    private db: MongoDatabase,
  ) {}

  private async init() {
    this.AnswerCollection = await this.db.getCollection<IAnswer>('answers');
    this.QuestionCollection = await this.db.getCollection<IQuestion>(
      'questions',
    );
    this.usersCollection = await this.db.getCollection<IUser>('users');
    this.QuestionSubmissionCollection =
      await this.db.getCollection<IQuestionSubmission>('question_submissions');
    await this.db.getCollection<IQuestionSubmission>('question_submissions');
    this.ReRouteCollection = await this.db.getCollection<IReroute>('reroutes');
  }

  async addAnswer(
    questionId: string,
    authorId: string,
    answer: string,
    sources: SourceItem[],
    embedding: number[],
    isFinalAnswer: boolean = false,
    answerIteration: number = 1,
    session?: ClientSession,
    status?: string,
    remarks?: string,
    type?:string,
    approvedBy?: string,
  ): Promise<{insertedId: string}> {
    try {
      await this.init();
      if (!questionId || !isValidObjectId(questionId)) {
        throw new BadRequestError('Invalid or missing questionId');
      }
      if (!authorId || !isValidObjectId(authorId)) {
        throw new BadRequestError('Invalid or missing authorId');
      }
      if (!answer || typeof answer !== 'string') {
        throw new BadRequestError('Answer must be a non-empty string');
      }

      const doc: IAnswer = {
        questionId: new ObjectId(questionId),
        authorId: new ObjectId(authorId),
        answer,
        isFinalAnswer,
        answerIteration,
        approvalCount: 0,
        remarks,
        status,
        embedding,
        reRouted:type ? true : false,
        sources,
        ...(approvedBy && isValidObjectId(approvedBy)
          ? { approvedBy: new ObjectId(approvedBy) }
          : {}),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const result = await this.AnswerCollection.insertOne(doc, {session});

      return {insertedId: result.insertedId.toString()};
    } catch (error) {
      throw new InternalServerError(
        `Error while adding answer, More/ ${error}`,
      );
    }
  }
  async addAjrasakhaAnswer(
    questionId: string,
    userId: string,
    answer: string,
    sources: SourceItem[],
    embedding: number[],
    session?: ClientSession,
  ): Promise<{insertedId: string}> {
    try {
      await this.init();
  
      if (!questionId || !isValidObjectId(questionId)) {
        throw new BadRequestError('Invalid or missing questionId');
      }
  
      const doc: IAnswer = {
        questionId: new ObjectId(questionId),
        authorId: new ObjectId(userId),
        answer,
        isFinalAnswer: false,
        answerIteration: 0,
        approvalCount: 0,
        remarks: undefined,
        status: 'pending',
        embedding,
        reRouted: false,
        sources,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
  
      const result = await this.AnswerCollection.insertOne(doc, {session});
  
      return {insertedId: result.insertedId.toString()};
    } catch (error) {
      throw new InternalServerError(
        `Error while adding ajrasakha answer, More/ ${error}`,
      );
    }
  }

  async getByQuestionId(
    questionId: string,
    session?: ClientSession,
  ): Promise<Partial<IAnswer>[]> {
    try {
      await this.init();

      if (!questionId || !isValidObjectId(questionId)) {
        throw new BadRequestError('Invalid or missing questionId');
      }

      const answers = await this.AnswerCollection.find(
        {questionId: new ObjectId(questionId)},
        {session},
      )
        .sort({createdAt: 1})
        .toArray();

      return answers.map(a => ({
        _id: a._id?.toString(),
        answer: a.answer,
        isFinalAnswer: a.isFinalAnswer,
        approvedBy: a.approvedBy?.toString() || null,
        createdAt: a.createdAt,
      }));
    } catch (error) {
      throw new InternalServerError(`Failed to fetch answers, More/ ${error}`);
    }
  }
  async getById(answerId: string, session?: ClientSession): Promise<IAnswer> {
    try {
      await this.init();

      if (!answerId || !isValidObjectId(answerId)) {
        throw new BadRequestError('Invalid or missing answerId');
      }

      const answer = await this.AnswerCollection.findOne(
        {
          _id: new ObjectId(answerId),
        },
        {session},
      );
      return {
        ...answer,
        _id: answer._id?.toString(),
        questionId: answer.questionId?.toString(),
        authorId: answer.authorId?.toString(),
      };
    } catch (error) {
      throw new InternalServerError(`Failed to fetch answers, More/ ${error}`);
    }
  }

  async getByAuthorId(
    authorId: string,
    questionId: string,
    session?: ClientSession,
  ): Promise<IAnswer | null> {
    try {
      await this.init();

      return await this.AnswerCollection.findOne(
        {
          authorId: new ObjectId(authorId),
          questionId: new ObjectId(questionId),
        },
        {session},
      );
    } catch (error) {
      throw new InternalServerError(`Failed to fetch answer, More/ ${error}`);
    }
  }

  async getAllSubmissions(
    userId: string,
    page: number,
    limit: number,
    session?: ClientSession,
  ): Promise<SubmissionResponse[]> {
    try {
      await this.init();
      const skip = (page - 1) * limit;
      const user = await this.usersCollection.findOne({
        _id: new ObjectId(userId),
      });
      const role = user.role;
      if (role === 'moderator') {
        const submissions = await this.AnswerCollection.aggregate([
          {$match: {approvedBy: new ObjectId(userId)}},
          {
            $lookup: {
              from: 'questions',
              localField: 'questionId',
              foreignField: '_id',
              as: 'question',
            },
          },

          {$unwind: {path: '$question', preserveNullAndEmptyArrays: true}},
          {
            $group: {
              _id: '$question._id',
              text: {$first: '$question.question'},
              createdAt: {$first: '$question.createdAt'},
              updatedAt: {$first: '$question.updatedAt'},
              totalAnswersCount: {$sum: 1},
              questionStatus: {$first: '$question.status'},
              responses: {
                $push: {
                  answer: '$answer',
                  id: {$toString: '$_id'},
                  isFinalAnswer: '$isFinalAnswer',
                  createdAt: '$createdAt',
                  answerStatus: '$status',
                },
              },
            },
          },
          {$match: {_id: {$ne: null}}},
          {$sort: {updatedAt: -1}},
          {$skip: skip},
          {$limit: limit},
        ]).toArray();
        return submissions.map(sub => ({
          id: sub._id.toString(),
          text: sub.text,
          createdAt: sub.createdAt.toISOString(),
          updatedAt: sub.updatedAt.toISOString(),
          totalAnwersCount: sub.totalAnswersCount,
          reponse: sub.responses[0] || [],
        }));
      } else {
        const submissions = await this.QuestionSubmissionCollection.aggregate([
          {
            $addFields: {
              historyArray: '$history',
            },
          },
          // 1️⃣ Unwind history to process each phase
          {$unwind: '$history'},

          // 2️⃣ Filter only phases performed by the current user

          {
            $match: {
              'history.updatedBy': new ObjectId(userId),
              $or: [
                // ✅ Include all except "in-review"
                {'history.status': {$ne: 'in-review'}},

                // ✅ Include "in-review" only if it has an answer / approvedAnswer / rejectedAnswer
                {
                  $and: [
                    {'history.status': 'in-review'},
                    {
                      $or: [
                        {'history.answer': {$exists: true, $ne: null}},
                        {'history.approvedAnswer': {$exists: true, $ne: null}},
                        {'history.rejectedAnswer': {$exists: true, $ne: null}},
                      ],
                    },
                  ],
                },
              ],
            },
          },

          // 3️⃣ Lookup question details
          {
            $lookup: {
              from: 'questions',
              localField: 'questionId',
              foreignField: '_id',
              as: 'question',
            },
          },
          {$unwind: {path: '$question', preserveNullAndEmptyArrays: true}},

          // 4️⃣ Lookup all related answers (answer, approvedAnswer, rejectedAnswer)
          {
            $lookup: {
              from: 'answers',
              let: {
                answerId: '$history.answer',
                approvedAnswerId: '$history.approvedAnswer',
                rejectedAnswerId: '$history.rejectedAnswer',
              },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $or: [
                        {$eq: ['$_id', '$$answerId']},
                        {$eq: ['$_id', '$$approvedAnswerId']},
                        {$eq: ['$_id', '$$rejectedAnswerId']},
                      ],
                    },
                  },
                },
                {
                  $project: {
                    _id: 1,
                    answer: 1,
                    sources: 1,
                    createdAt: 1,
                    status: 1,
                  },
                },
              ],
              as: 'answerDetails',
            },
          },

          // 5️⃣ Construct docs for each possible status
          {
            $project: {
              question: '$question',
              history: '$history',
              // 🟡 Newly created (updated) answer document
              updatedAnswerDoc: {
                $cond: [
                  {
                    $and: [
                      {$ifNull: ['$history.rejectedAnswer', false]}, // previous rejection exists
                      {$ifNull: ['$history.answer', false]}, // new answer created
                    ],
                  },
                  {
                    status: 'Answer Created',
                    answer: {
                      $arrayElemAt: [
                        {
                          $filter: {
                            input: '$answerDetails',
                            as: 'a',
                            cond: {$eq: ['$$a._id', '$history.answer']},
                          },
                        },
                        0,
                      ],
                    },

                    // 🧩 Added: reasonForRejection (from either this or previous doc)
                    reasonForRejection: {
                      $cond: [
                        {
                          // CASE 1️⃣: current document has a reasonForRejection
                          $and: [
                            {$ne: ['$history.reasonForRejection', null]},
                            {$ne: ['$history.reasonForRejection', '']},
                          ],
                        },
                        '$history.reasonForRejection',

                        // CASE 2️⃣: fallback - find from previous history where answer == rejectedAnswer
                        {
                          $let: {
                            vars: {
                              matchedHistory: {
                                $filter: {
                                  input: '$historyArray',
                                  as: 'h',
                                  cond: {
                                    $eq: [
                                      '$$h.answer',
                                      '$history.rejectedAnswer',
                                    ],
                                  },
                                },
                              },
                            },
                            in: {
                              $ifNull: [
                                {
                                  $arrayElemAt: [
                                    {
                                      $filter: {
                                        input: {
                                          $map: {
                                            input: '$$matchedHistory',
                                            as: 'mh',
                                            in: '$$mh.reasonForRejection',
                                          },
                                        },
                                        as: 'r',
                                        cond: {
                                          $and: [
                                            {$ne: ['$$r', null]},
                                            {$ne: ['$$r', '']},
                                          ],
                                        },
                                      },
                                    },
                                    0,
                                  ],
                                },
                                null,
                              ],
                            },
                          },
                        },
                      ],
                    },
                  },
                  null,
                ],
              },

              // 🔴 Rejected answer document
              rejectedDoc: {
                $cond: [
                  {$ifNull: ['$history.rejectedAnswer', false]},
                  {
                    status: 'rejected',
                    reasonForRejection: {
                      $let: {
                        vars: {
                          matchedHistory: {
                            $filter: {
                              input: '$historyArray', // the full history array (kept before unwind)
                              as: 'h',
                              cond: {
                                $eq: ['$$h.answer', '$history.rejectedAnswer'],
                              },
                            },
                          },
                        },
                        in: {
                          $ifNull: [
                            {
                              $arrayElemAt: [
                                {
                                  $map: {
                                    input: '$$matchedHistory',
                                    as: 'mh',
                                    in: '$$mh.reasonForRejection',
                                  },
                                },
                                0,
                              ],
                            },
                            '$history.reasonForRejection',
                          ],
                        },
                      },
                    },
                    answer: {
                      $arrayElemAt: [
                        {
                          $filter: {
                            input: '$answerDetails',
                            as: 'a',
                            cond: {$eq: ['$$a._id', '$history.rejectedAnswer']},
                          },
                        },
                        0,
                      ],
                    },
                  },
                  null,
                ],
              },

              // 🟢 Approved answer document
              approvedDoc: {
                $cond: [
                  {$ifNull: ['$history.approvedAnswer', false]},
                  {
                    status: 'approved',
                    answer: {
                      $arrayElemAt: [
                        {
                          $filter: {
                            input: '$answerDetails',
                            as: 'a',
                            cond: {$eq: ['$$a._id', '$history.approvedAnswer']},
                          },
                        },
                        0,
                      ],
                    },
                  },
                  null,
                ],
              },

              // 🧩 For initial "answer created" or "reviewed"
              createdOrReviewedDoc: {
                $cond: [
                  {
                    $and: [
                      {$not: [{$ifNull: ['$history.rejectedAnswer', false]}]},
                      {$not: [{$ifNull: ['$history.approvedAnswer', false]}]},
                    ],
                  },
                  {
                    status: {
                      $cond: [
                        {
                          $eq: [
                            {$arrayElemAt: ['$queue', 0]},
                            new ObjectId(userId),
                          ],
                        },
                        'Answer Created',
                        '$history.status',
                      ],
                    },
                    answer: {
                      $arrayElemAt: [
                        {
                          $filter: {
                            input: '$answerDetails',
                            as: 'a',
                            cond: {$eq: ['$$a._id', '$history.answer']},
                          },
                        },
                        0,
                      ],
                    },
                  },
                  null,
                ],
              },
            },
          },

          // 6️⃣ Combine all existing documents into one array
          {
            $project: {
              docs: {
                $setUnion: [
                  {$cond: [{$not: ['$approvedDoc']}, [], ['$approvedDoc']]},
                  {$cond: [{$not: ['$rejectedDoc']}, [], ['$rejectedDoc']]},
                  {
                    $cond: [
                      {$not: ['$updatedAnswerDoc']},
                      [],
                      ['$updatedAnswerDoc'],
                    ],
                  },
                  {
                    $cond: [
                      {$not: ['$createdOrReviewedDoc']},
                      [],
                      ['$createdOrReviewedDoc'],
                    ],
                  },
                ],
              },
              question: 1,
              history: 1,
            },
          },

          // 7️⃣ Unwind the combined docs array
          {$unwind: '$docs'},

          // 8️⃣ Final projection
          {
            $project: {
              _id: '$question._id',
              text: '$question.question',
              createdAt: '$question.createdAt',
              updatedAt: '$history.updatedAt',
              questionStatus: '$question.status',
              responses: [
                {
                  id: {$toString: '$docs.answer._id'},
                  answer: '$docs.answer.answer',
                  sources: '$docs.answer.sources',
                  status: '$docs.status',
                  reasonForRejection: '$docs.reasonForRejection',
                  createdAt: '$docs.answer.createdAt',
                  updatedAt: '$history.updatedAt',
                  answerStatus: '$docs.answer.status',
                },
              ],
            },
          },
          {
            $addFields: {
              answerUpdatedAt: {
                $ifNull: [
                  {$arrayElemAt: ['$responses.updatedAt', 0]},
                  '$updatedAt', // fallback to history.updatedAt
                ],
              },
              statusPriority: {
                $switch: {
                  branches: [
                    {
                      case: {
                        $eq: [
                          {$arrayElemAt: ['$responses.status', 0]},
                          'Answer Created',
                        ],
                      },
                      then: 1,
                    },
                    {
                      case: {
                        $eq: [
                          {$arrayElemAt: ['$responses.status', 0]},
                          'approved',
                        ],
                      },
                      then: 2,
                    },
                    {
                      case: {
                        $eq: [
                          {$arrayElemAt: ['$responses.status', 0]},
                          'reviewed',
                        ],
                      },
                      then: 3,
                    },
                    {
                      case: {
                        $eq: [
                          {$arrayElemAt: ['$responses.status', 0]},
                          'rejected',
                        ],
                      },
                      then: 4,
                    },
                    {
                      case: {
                        $eq: [
                          {$arrayElemAt: ['$responses.status', 0]},
                          'answer created',
                        ],
                      },
                      then: 5,
                    },
                  ],
                  default: 6,
                },
              },
            },
          },

          // 9️⃣ Sort & paginate
          {$sort: {updatedAt: -1, statusPriority: 1}},
          {$skip: skip},
          {$limit: limit},
        ]).toArray();
        return submissions.map(sub => ({
          id: sub._id.toString(),
          text: sub.text,
          createdAt: sub.createdAt.toISOString(),
          updatedAt: sub.updatedAt.toISOString(),
          totalAnwersCount: sub.totalAnswersCount,
          questionStatus: sub.questionStatus,
          reponse: sub.responses[0],
        }));
      }
    } catch (error) {
      console.error(error);
      throw new InternalServerError(`Failed to fetch submissions: ${error}`);
    }
  }
  async getAllFinalizedAnswers(
    userId: string,
    currentUserId: string,
    date: string,
    status: string,
    session?: ClientSession,
  ): Promise<{
    finalizedSubmissions: any[];
  }> {
    try {
      await this.init();

      let userObjectId = null;

      if (userId && userId !== 'all') {
        // Check if it's an email
        const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userId);

        if (isEmail) {
          const user = await this.usersCollection.findOne({email: userId});
          if (user) userObjectId = user._id;
        } else {
          // Treat it as an ObjectId
          userObjectId = new ObjectId(userId);
        }
      }
      let dateMatch: any = {};

      if (date && date !== 'all') {
        if (date.includes(':')) {
          const [start, end] = date.split(':');
          dateMatch.createdAt = {
            $gte: new Date(start),
            $lte: new Date(end + 'T23:59:59.999Z'),
          };
        }
      }
      //console.log("the date match===",dateMatch)

      // Build status filter dynamically
      let statusFilter: any = {};
      if (status !== 'all') {
        statusFilter['status'] = status;
      }

      const submissions = await this.AnswerCollection.aggregate([
        // Join question details
        {
          $lookup: {
            from: 'questions',
            localField: 'questionId',
            foreignField: '_id',
            as: 'question',
          },
        },
        {$unwind: '$question'},

        // ✅ Date filter (works for both cases)
        ...(Object.keys(dateMatch).length > 0 ? [{$match: dateMatch}] : []),

        // ✅ If user selected a specific user → restrict questions to that user
        ...(userId !== 'all'
          ? status == 'in-review'
            ? [
              {
                $match: {
                  status: 'pending-with-moderator',
                },
              },

              // Sort latest answers first so we can pick the final/latest one
                {$sort: {createdAt: -1}},

              // ✅ Group → get only the latest answer for each question
              {
                $group: {
                  _id: '$questionId',
                    latestAnswer: {$first: '$$ROOT'},
                },
              },
                {$replaceRoot: {newRoot: '$latestAnswer'}}, // flatten result
            ]
            : [
              {
                $match: {
                  approvedBy: userObjectId,
                  ...statusFilter, // applies status only if status != "all"
                },
              },

              // Sort latest answers first so we can pick the final/latest one
                {$sort: {createdAt: -1}},

              // ✅ Group → get only the latest answer for each question
              {
                $group: {
                  _id: '$questionId',
                    latestAnswer: {$first: '$$ROOT'},
                },
              },
                {$replaceRoot: {newRoot: '$latestAnswer'}}, // flatten result
            ]
          : status !== 'all'
            ? [
              // ✅ If status chosen while user = all → just filter status
              {
                $match: {
                  ...statusFilter,
                },
              },
            ]
            : []),

        // ✅ Sort final results newest first (applies to both cases)
        {$sort: {createdAt: -1}},
      ]).toArray();
      const finalizedSubmissions = submissions.map(sub => ({
        id: sub._id.toString(),

        // Answer fields
        answer: sub.answer,
        isFinalAnswer: sub.isFinalAnswer,
        approvalCount: sub.approvalCount,
        authorId: sub.authorId?.toString() || null,
        questionId: sub.questionId?.toString() || null,
        sources: sub.sources || [],

        createdAt: sub.createdAt?.toISOString(),
        updatedAt: sub.updatedAt?.toISOString(),
        details: sub.question?.details,
        status: sub.status,
        // Question fields (nested)
        question: {
          id: sub.question?._id?.toString(),
          text: sub.question?.question,
          status: sub.question?.status,
          // details: sub.question?.details,
          priority: sub.question?.priority,
          source: sub.question?.source,
          totalAnswersCount: sub.question?.totalAnswersCount || 0,
          createdAt: sub.question?.createdAt?.toISOString(),
          updatedAt: sub.question?.updatedAt?.toISOString(),
        },
      }));
      return {
        finalizedSubmissions,
      };
    } catch (error) {
      throw new InternalServerError(`Failed to fetch submissions: ${error}`);
    }
  }
  async getCurrentUserWorkLoad(
    currentUserId: string,
    session?: ClientSession,
  ): Promise<{
    currentUserAnswersCount: number;
    totalQuestionsCount: number;
    totalInreviewQuestionsCount: number;
  }> {
    try {
      await this.init();

      const currentUserAnswersCount = await this.AnswerCollection.countDocuments(
        {
          isFinalAnswer: true,
          approvedBy: new ObjectId(currentUserId),
        }
      );

      const totalInreviewQuestionsCount =
        await this.QuestionCollection.countDocuments({
          status: {$in: ['in-review']},
        });
      const totalQuestionsCount = await this.QuestionCollection.countDocuments(
        {},
      );
      //console.log("the total questions====",totalQuestionsCount)
      return {
        currentUserAnswersCount,
        totalQuestionsCount,
        totalInreviewQuestionsCount,
      };
    } catch (error) {
      throw new InternalServerError(`Failed to fetch submissions: ${error}`);
    }
  }

  async updateAnswer(
    answerId: string,
    updates: Partial<IAnswer>,
    session?: ClientSession,
  ): Promise<{modifiedCount: number}> {
    try {
      await this.init();

      if (!answerId || !isValidObjectId(answerId)) {
        throw new BadRequestError('Invalid or missing answerId');
      }
      if (!updates || Object.keys(updates).length === 0) {
        throw new BadRequestError('Updates object cannot be empty');
      }

      const result = await this.AnswerCollection.updateOne(
        {_id: new ObjectId(answerId)},
        {$set: {...updates, updatedAt: new Date()}},
        {session},
      );

      return {modifiedCount: result.modifiedCount};
    } catch (error) {
      throw new InternalServerError(
        `Error while updating answer, More/ ${error}`,
      );
    }
  }
  async addAnswerModification(
    answerId: string,
    modification: PreviousAnswersItem,
    session?: ClientSession
  ): Promise<{ modifiedCount: number }> {
    try {
      await this.init();

      if (!answerId || !isValidObjectId(answerId)) {
        throw new BadRequestError('Invalid or missing answerId');
      }

      const result = await this.AnswerCollection.updateOne(
        { _id: new ObjectId(answerId) },
        {
          $push: {
            modifications: modification
          }
        },
        { session }
      );

      return { modifiedCount: result.modifiedCount };
    } catch (error) {
      throw new InternalServerError(
        `Error while adding modification entry, More/ ${error}`
      );
    }
  }

  async deleteAnswer(
    answerId: string,
    session?: ClientSession,
  ): Promise<{deletedCount: number}> {
    try {
      await this.init();

      if (!answerId || !isValidObjectId(answerId)) {
        throw new BadRequestError('Invalid or missing answerId');
      }

      const result = await this.AnswerCollection.deleteOne(
        {_id: new ObjectId(answerId)},
        {session},
      );

      return {deletedCount: result.deletedCount};
    } catch (error) {
      throw new InternalServerError(
        `Error while deleting answer, More/ ${error}`,
      );
    }
  }

  async incrementApprovalCount(
    answerId: string,
    session?: ClientSession,
  ): Promise<number> {
    try {
      await this.init();

      const result = await this.AnswerCollection.findOneAndUpdate(
        {_id: new ObjectId(answerId)},
        {$inc: {approvalCount: 1}},
        {
          session,
          returnDocument: 'after',
        },
      );

      if (!result) {
        throw new InternalServerError(`Answer not found with ID ${answerId}`);
      }

      return result.approvalCount ?? 0;
    } catch (error) {
      throw new InternalServerError(
        `Error while incrementing approval count of answer ${answerId}. More: ${error}`,
      );
    }
  }

  async deleteByQuestionId(
    questionId: string,
    session?: ClientSession,
  ): Promise<void> {
    try {
      await this.init();
      await this.AnswerCollection.deleteMany(
        {questionId: new ObjectId(questionId)},
        {session},
      );
    } catch (error) {
      throw new InternalServerError(
        `Error while deleting answer, More/ ${error}`,
      );
    }
  }

  async getGoldenFaqs(
    userId: string,
    page: number,
    limit: number,
    search?: string,
    session?: ClientSession,
  ): Promise<{faqs: any[]; totalFaqs: number}> {
    try {
      await this.init();
      const skip = (page - 1) * limit;
      const filter: any = {isFinalAnswer: true};
      if (userId) {
        filter.approvedBy = new ObjectId(userId);
      }

      // if (search) {
      //   filter.answer = {$regex: search, $options: 'i'};
      // }

      const pipeline: any[] = [
        {$match: filter},

        // Lookup Question
        {
          $lookup: {
            from: 'questions',
            localField: 'questionId',
            foreignField: '_id',
            as: 'question',
          },
        },
        {$unwind: {path: '$question', preserveNullAndEmptyArrays: true}},

        // Lookup User (author)
        {
          $lookup: {
            from: 'users',
            localField: 'approvedBy',
            foreignField: '_id',
            as: 'moderator',
          },
        },
        {$unwind: {path: '$moderator', preserveNullAndEmptyArrays: true}},
        {$skip: skip},
        {$limit: limit},
      ];

      // const pipeline: any[] = [
      //   {$match: filter}]
      const faqs = await this.AnswerCollection.aggregate(pipeline, {
        session,
      }).toArray();

      // Count total (with same filters)
      const totalFaqs = await this.AnswerCollection.countDocuments(filter, {
        session,
      });

      // Convert ObjectIds to strings
      const formattedFaqs = faqs.map(faq => ({
        ...faq,
        _id: faq._id?.toString(),
        questionId: faq.questionId?.toString(),
        authorId: faq.authorId?.toString(),
        approvedBy: faq.approvedBy?.toString(),
        question: faq.question
          ? {
            ...faq.question,
            _id: faq.question._id?.toString(),
            userId: faq.question.userId?.toString(),
            contextId: faq.question.contextId?.toString() ?? null,
          }
          : null,
        moderator: faq.moderator
          ? {
            ...faq.moderator,
            _id: faq.moderator._id?.toString(),
          }
          : null,
      }));
      return {faqs: formattedFaqs, totalFaqs};
      // if(userId){
      //   const faqs = await this.AnswerCollection.find({isFinalAnswer:true,approvedBy:new ObjectId(userId)}).skip(skip).limit(limit).toArray()
      //   const totalFaqs = await this.AnswerCollection.countDocuments({isFinalAnswer:true,approvedBy:new ObjectId(userId)})
      //   return {faqs,totalFaqs}
      // }else{
      //   const faqs = await this.AnswerCollection.find({isFinalAnswer:true}).skip(skip).limit(limit).toArray()
      //   const totalFaqs = await this.AnswerCollection.countDocuments({isFinalAnswer:true})
      //   return {faqs,totalFaqs}
      // }
    } catch (error) {
      console.error(error);
      throw new InternalServerError(
        `Error while deleting answer, More/ ${error}`,
      );
    }
  }

  async getClosedAnswers(
    page: number,
    limit: number,
    search?: string,
    filters?: ClosedAnswerFilters,
    session?: ClientSession,
  ): Promise<{answers: any[]; totalAnswers: number}> {
    try {
      await this.init();
      const skip = (page - 1) * limit;

      const matchStage: any = {
        isFinalAnswer: true,
        'question.status': 'closed',
      };
      if (search) {
        const searchConditions: any[] = [
          {answer: {$regex: search, $options: 'i'}},
          {'question.question': {$regex: search, $options: 'i'}},
        ];

        // A pasted id should find that exact answer or question, not run as a regex.
        const trimmedSearch = search.trim();
        if (isValidObjectId(trimmedSearch)) {
          const searchId = new ObjectId(trimmedSearch);
          searchConditions.push({_id: searchId}, {questionId: searchId});
        }

        matchStage.$or = searchConditions;
      }

      if (filters?.closedAtStart || filters?.closedAtEnd) {
        const closedAtRange: {$gte?: Date; $lte?: Date} = {};
        if (filters.closedAtStart) {
          closedAtRange.$gte = new Date(filters.closedAtStart);
        }
        if (filters.closedAtEnd) {
          // The end date is inclusive, so stretch it to the end of that day.
          const end = new Date(filters.closedAtEnd);
          end.setHours(23, 59, 59, 999);
          closedAtRange.$lte = end;
        }
        matchStage['question.closedAt'] = closedAtRange;
      }

      const authorIds = (filters?.authorIds || []).filter(id =>
        isValidObjectId(id),
      );
      if (authorIds.length > 0) {
        matchStage.authorId = {$in: authorIds.map(id => new ObjectId(id))};
      }

      if (filters?.sourcePresence === 'with') {
        matchStage['sources.0'] = {$exists: true};
      } else if (filters?.sourcePresence === 'without') {
        matchStage['sources.0'] = {$exists: false};
      }

      // Array field, so $in matches when any one source carries the outcome.
      if (filters?.sourceReferenceStatuses?.length) {
        matchStage.sourceReferenceStatuses = {
          $in: filters.sourceReferenceStatuses,
        };
      }

      if (filters?.sourceTypes?.length) {
        matchStage['sources.sourceType'] = {$in: filters.sourceTypes};
      }

      // Source count needs $expr, since $size cannot be used inside a range operator.
      const sourceCountConditions: any[] = [];
      if (typeof filters?.minSources === 'number') {
        sourceCountConditions.push({
          $expr: {$gte: [{$size: {$ifNull: ['$sources', []]}}, filters.minSources]},
        });
      }
      if (typeof filters?.maxSources === 'number') {
        sourceCountConditions.push({
          $expr: {$lte: [{$size: {$ifNull: ['$sources', []]}}, filters.maxSources]},
        });
      }
      if (sourceCountConditions.length > 0) {
        matchStage.$and = [...(matchStage.$and ?? []), ...sourceCountConditions];
      }

      if (filters?.states?.length) {
        matchStage['question.details.state'] = {$in: filters.states};
      }

      if (filters?.crops?.length) {
        matchStage['question.details.crop'] = {$in: filters.crops};
      }

      if (filters?.domains?.length) {
        matchStage['question.details.domain'] = {$in: filters.domains};
      }

      if (filters?.priorities?.length) {
        matchStage['question.priority'] = {$in: filters.priorities};
      }

      // Flagged reviews stay out of the list unless someone asks for them by name.
      const requestedStatuses = filters?.newSourceStatuses ?? [];
      const wantsSentBackToPending = filters?.sentBackToPending === true;
      if (wantsSentBackToPending) {
        matchStage.wasSentBackToPending = true;
      }
      matchStage.$and = matchStage.$and ?? [];
      if (!requestedStatuses.includes('flagged')) {
        // $ne also matches the answers with no record at all, which is what we want.
        matchStage.$and.push({newSourceRecordStatus: {$ne: 'flagged'}});
      }

      if (requestedStatuses.length > 0) {
        // 'none' stands for answers with no record yet, stored as a missing field.
        const wantedStatuses = requestedStatuses.map(status =>
          status === 'none' ? null : status,
        );
        matchStage.$and.push({newSourceRecordStatus: {$in: wantedStatuses}});
      }

      // Moderators/admins review what's been done, so they see only reviewed answers
      // (updated_sources.status 'review-completed' or their own 'moderator-in-review')
      // by default - 'merged' ("Approved") is excluded from that default too, same as
      // 'flagged', and only shows up when asked for by name. Everyone else is here to
      // add sources, so a reviewed answer leaves their list - keyed off the reviewer
      // roles rather than 'expert' alone, so testers and other source-adding roles get
      // the same list.
      if (
        filters?.viewerRole === 'moderator' ||
        filters?.viewerRole === 'admin'
      ) {
        // Left alone, the reviewer list is the reviewed-but-not-yet-approved set
        // (review-completed or their own moderator-in-review). Asking for statuses by
        // name overrides that - otherwise picking 'Flagged' (or 'Pending') would filter
        // to a set the default gate has already excluded, and come back empty.
        // Answers handed back to 'pending' are no longer "completed", so asking for
        // them has to lift the default reviewed-only gate the same way naming a status
        // does - otherwise the two conditions cancel out and nothing comes back.
        if (requestedStatuses.length === 0 && !wantsSentBackToPending) {
          matchStage.hasCompletedNewSource = true;
          // 'merged' ("Approved" in the UI) reviews stay out of the default list too,
          // same treatment as 'flagged' above - asking for it by name
          // (newSourceStatuses=merged) is the only way to see them.
          matchStage.$and.push({newSourceRecordStatus: {$ne: 'merged'}});
        }
        // Whoever took an answer into moderator review owns finishing it - it stays in
        // their own list and disappears from every other moderator's, filter or not.
        matchStage.$and.push({
          $or: [
            {newSourceRecordStatus: {$ne: 'moderator-in-review'}},
            {isOwnModeratorReview: true},
          ],
        });
      } else {
        matchStage.hasCompletedNewSource = false;
      }

      // A seeded key derived from the document's creation time gives a shuffled but
      // page-stable order; without a seed the newest answers come first as before.
      // isOwnInProgress (added to basePipeline below) always sorts first, so an expert's
      // own in-progress reviews stay on top regardless of shuffle/date ordering.
      // reviewStatusPriority (also added to basePipeline below) sorts right after that -
      // for the moderator/admin list it keeps 'review-completed' answers above 'merged' ones;
      // it's absent for experts, where it has no effect on the sort.
      const orderingStages: any[] = filters?.shuffleSeed
        ? [
            {
              $addFields: {
                shuffleKey: {
                  $mod: [
                    {
                      $multiply: [
                        {$toLong: {$toDate: '$_id'}},
                        filters.shuffleSeed,
                      ],
                    },
                    2147483647,
                  ],
                },
              },
            },
            {$sort: {isOwnInProgress: -1, isOwnModeratorReview: -1, reviewStatusPriority: 1, shuffleKey: 1, _id: 1}},
          ]
        : [{$sort: {isOwnInProgress: -1, isOwnModeratorReview: -1, reviewStatusPriority: 1, createdAt: -1}}];

      const basePipeline: any[] = [
        {
          $lookup: {
            from: 'questions',
            localField: 'questionId',
            foreignField: '_id',
            as: 'question',
          },
        },
        {$unwind: '$question'},
        // updated_sources.answerId is stored as the plain string form of the answer's _id
        // (see NewSourceService.startNewSource), not an ObjectId, hence the $toString.
        // 'review-completed' and 'merged' both count as "reviewed" for the moderator/admin
        // list - see hasCompletedNewSource below - with 'review-completed' taking priority in
        // the sort via reviewStatusPriority.
        {
          $lookup: {
            from: 'updated_sources',
            let: {answerIdStr: {$toString: '$_id'}},
            pipeline: [
              {$match: {$expr: {$eq: [{$toString: '$answerId'}, '$$answerIdStr']}}},
              {$sort: {createdAt: -1}},
              {$limit: 1},
              {
                $project: {
                  _id: 0,
                  status: 1,
                  'moderatorActions.action': 1,
                  'sources.sourceReferenceStatus': 1,
                  'reviewArray.userId': 1,
                  'reviewArray.role': 1,
                  'reviewArray.closedAt': 1,
                },
              },
            ],
            as: 'completedNewSource',
          },
        },
        {
          $addFields: {
            // The record's own state, or missing when nobody has started this answer.
            newSourceRecordStatus: {$arrayElemAt: ['$completedNewSource.status', 0]},
            hasCompletedNewSource: {
              $in: [
                {$arrayElemAt: ['$completedNewSource.status', 0]},
                ['review-completed', 'merged', 'moderator-in-review'],
              ],
            },
            // True when THIS viewer is the moderator holding the answer - used both to
            // keep it in their list and to hide it from every other moderator.
            isOwnModeratorReview: {
              $gt: [
                {
                  $size: {
                    $filter: {
                      input: {
                        $ifNull: [
                          {$arrayElemAt: ['$completedNewSource.reviewArray', 0]},
                          [],
                        ],
                      },
                      as: 'entry',
                      cond: {
                        $and: [
                          {$eq: ['$$entry.userId', filters?.viewerId ?? null]},
                          {$eq: ['$$entry.role', 'moderator']},
                          {$eq: ['$$entry.closedAt', null]},
                        ],
                      },
                    },
                  },
                },
                0,
              ],
            },
            // True when a moderator has sent this record back to 'pending' at least
            // once - the record's own moderatorActions is the only trace of that, since
            // the status itself moves on as experts pick it back up.
            wasSentBackToPending: {
              $in: [
                'pending',
                {
                  $ifNull: [
                    {$arrayElemAt: ['$completedNewSource.moderatorActions.action', 0]},
                    [],
                  ],
                },
              ],
            },
            // Every pop lookup outcome recorded on this answer's reviewed sources, so
            // matchStage can filter on them like a normal array field.
            sourceReferenceStatuses: {
              $ifNull: [
                {$arrayElemAt: ['$completedNewSource.sources.sourceReferenceStatus', 0]},
                [],
              ],
            },
            reviewStatusPriority: {
              $cond: [
                {$eq: [{$arrayElemAt: ['$completedNewSource.status', 0]}, 'review-completed']},
                0,
                1,
              ],
            },
          },
        },
        {$match: matchStage},
        // Whichever answer this viewer currently has 'in-progress' in updated_sources sorts
        // to the top of their list - see orderingStages above. Scoped to matchStage's
        // filtered set, not every answer, so this is cheap even without an index.
        {
          $lookup: {
            from: 'updated_sources',
            let: {answerIdStr: {$toString: '$_id'}},
            pipeline: [
              {
                $match: {
                  $expr: {$eq: [{$toString: '$answerId'}, '$$answerIdStr']},
                  status: 'in-progress',
                  'reviewArray.userId': filters?.viewerId ?? null,
                },
              },
              {$limit: 1},
            ],
            as: 'ownInProgressNewSource',
          },
        },
        {
          $addFields: {
            isOwnInProgress: {$gt: [{$size: '$ownInProgressNewSource'}, 0]},
          },
        },
      ];

      const [answers, totalCountResult] = await Promise.all([
        this.AnswerCollection.aggregate(
          [
            ...basePipeline,
            ...orderingStages,
            {$skip: skip},
            {$limit: limit},
            // Surfaces the answer's own updated_sources record status (whatever it is -
            // there's at most one per answer, see NewSourceService.startNewSource's
            // dedup) so the list can show reviewers where each answer stands, not just
            // filter by it. Only run on the page being returned, not the count query.
            {
              $lookup: {
                from: 'updated_sources',
                let: {answerIdStr: {$toString: '$_id'}},
                pipeline: [
                  {$match: {$expr: {$eq: [{$toString: '$answerId'}, '$$answerIdStr']}}},
                  {$sort: {createdAt: -1}},
                  {$limit: 1},
                  {$project: {_id: 0, status: 1, 'sources.sourceReferenceStatus': 1}},
                ],
                as: 'newSourceRecord',
              },
            },
            {
              $addFields: {
                newSourceStatus: {$arrayElemAt: ['$newSourceRecord.status', 0]},
                // True when at least one reviewed source failed its pop lookup, so the
                // list can flag answers whose references still need chasing.
                hasNotFoundReference: {
                  $in: [
                    'notFound',
                    {
                      $ifNull: [
                        {
                          $arrayElemAt: [
                            '$newSourceRecord.sources.sourceReferenceStatus',
                            0,
                          ],
                        },
                        [],
                      ],
                    },
                  ],
                },
              },
            },
            {
              $lookup: {
                from: 'users',
                localField: 'authorId',
                foreignField: '_id',
                as: 'author',
              },
            },
            {$unwind: {path: '$author', preserveNullAndEmptyArrays: true}},
            {
              $lookup: {
                from: 'users',
                localField: 'approvedBy',
                foreignField: '_id',
                as: 'approvedByUser',
              },
            },
            {$unwind: {path: '$approvedByUser', preserveNullAndEmptyArrays: true}},
          ],
          {session},
        ).toArray(),
        this.AnswerCollection.aggregate(
          [...basePipeline, {$count: 'total'}],
          {session},
        ).toArray(),
      ]);

      const totalAnswers = totalCountResult[0]?.total || 0;

      const formattedAnswers = answers.map(ans => ({
        _id: ans._id?.toString(),
        questionId: ans.questionId?.toString(),
        authorId: ans.authorId?.toString(),
        answer: ans.answer,
        status: ans.status,
        isFinalAnswer: ans.isFinalAnswer,
        approvalCount: ans.approvalCount,
        remarks: ans.remarks,
        sources: ans.sources || [],
        newSourceStatus: ans.newSourceStatus ?? null,
        hasNotFoundReference: Boolean(ans.hasNotFoundReference),
        // True when THIS viewer is the one who put it 'in-progress' (see isOwnInProgress
        // above, used for sort order) - lets the UI tell "mine, still open" apart from
        // "someone else's, locked" without a second round trip.
        isOwnInProgress: Boolean(ans.isOwnInProgress),
        // True when this viewer is the moderator currently holding the answer.
        isOwnModeratorReview: Boolean(ans.isOwnModeratorReview),
        createdAt: ans.createdAt?.toISOString(),
        updatedAt: ans.updatedAt?.toISOString(),
        question: {
          id: ans.question?._id?.toString(),
          text: ans.question?.question,
          status: ans.question?.status,
          closedAt: ans.question?.closedAt?.toISOString(),
          priority: ans.question?.priority,
          source: ans.question?.source,
          details: ans.question?.details ?? null,
        },
        author: ans.author
          ? {
              id: ans.author._id?.toString(),
              name: `${ans.author.firstName || ''} ${ans.author.lastName || ''}`.trim(),
              email: ans.author.email,
            }
          : null,
        approvedBy: ans.approvedByUser
          ? {
              id: ans.approvedByUser._id?.toString(),
              name: `${ans.approvedByUser.firstName || ''} ${ans.approvedByUser.lastName || ''}`.trim(),
              email: ans.approvedByUser.email,
            }
          : null,
      }));

      return {answers: formattedAnswers, totalAnswers};
    } catch (error) {
      console.error(error);
      throw new InternalServerError(
        `Failed to fetch closed answers: ${error}`,
      );
    }
  }

  async updateAnswerStatus(
    answerId: string,
    updates: Partial<IAnswer>,
    session?: ClientSession,
  ): Promise<{modifiedCount: number}> {
    try {
      await this.init();

      if (!answerId || !isValidObjectId(answerId)) {
        throw new BadRequestError('Invalid or missing answerId');
      }
      if (!updates || Object.keys(updates).length === 0) {
        throw new BadRequestError('Updates object cannot be empty');
      }

      const result = await this.AnswerCollection.updateOne(
        {_id: new ObjectId(answerId)},
        {$set: {...updates, updatedAt: new Date()}},
        {session},
      );

      return {modifiedCount: result.modifiedCount};
    } catch (error) {
      throw new InternalServerError(
        `Error while updating answer, More/ ${error}`,
      );
    }
  }



  async getAnswerOverviewByStatus(
    isTrainingUser?: boolean,
    isAdmin?: boolean,
    session?: ClientSession,
  ): Promise<AnswerStatusOverview[]> {
    await this.init();

    const results = await this.AnswerCollection.aggregate(
      [
        {
          $lookup: {
            from: 'questions',
            localField: 'questionId',
            foreignField: '_id',
            as: 'question',
          },
        },
        {
          $unwind: '$question',
        },
        {
          $match: {
            ...(
              !isAdmin && isTrainingUser === true
                ? { 'question.isTrainingQuestion': true }
                : !isAdmin && isTrainingUser === false
                  ? { 'question.isTrainingQuestion': { $ne: true } }
                  : {}
            ),
          },
        },
        {
          $group: {
            _id: '$status',
            count: {$sum: 1},
          },
        },
        {
          $project: {
            _id: 0,
            dbStatus: '$_id',
            count: 1,
          },
        },
      ],
      {session},
    ).toArray();

    const statusMap: Record<string, string> = {
      'in-review': 'open',
      'pending-with-moderator': 'in-review',
    };

    const allStatuses = ['open', 'in-review'];

    const overview: AnswerStatusOverview[] = allStatuses.map(status => {
      const found = results.find(r => statusMap[r.dbStatus] === status);
      return {
        status,
        value: found?.count ?? 0,
      };
    });

    return overview;
  }
  async getAnswerAnalytics(
    startTime?: string,
    endTime?: string,
    session?: ClientSession,
    state?: string[],
    source?: string[],
    status?: string[],
    isTrainingUser?: boolean,
    isAdmin?: boolean
  ): Promise<{analytics: Analytics}> {
    await this.init();

    const filterDate: any = {};

    // Date filter from Answer collection based on createdAt
    if (startTime) {
      filterDate.$gte = new Date(`${startTime}T00:00:00.000Z`);
    }
    if (endTime) {
      filterDate.$lte = new Date(`${endTime}T23:59:59.999Z`);
    }

    const matchStage: any = {};
    if (Object.keys(filterDate).length > 0) {
      matchStage.createdAt = filterDate;
    }

    // Post-lookup match applied after joining with the questions collection
    const questionMatchStage: any = {
      'questionDetails.details': { $exists: true },
      ...(
        !isAdmin && isTrainingUser === true
          ? { 'questionDetails.isTrainingQuestion': true }
          : !isAdmin && isTrainingUser === false
            ? { 'questionDetails.isTrainingQuestion': { $ne: true } }
            : {}
      ),
    };
    if (state?.length) {
      questionMatchStage['questionDetails.details.state'] = { $in: state };
    }
    if (source?.length) {
      questionMatchStage['questionDetails.source'] = { $in: source };
    }
    if (status?.length) {
      questionMatchStage['questionDetails.status'] = { $in: status };
    }

    const pipeline = [
      {$match: matchStage},

      {
        $lookup: {
          from: 'questions',
          localField: 'questionId',
          foreignField: '_id',
          as: 'questionDetails',
        },
      },
      {$unwind: '$questionDetails'},

      {$match: questionMatchStage},

      // === CROPS ===
      {
        $group: {
          _id: '$questionDetails.details.crop',
          count: {$sum: 1},
        },
      },
      {$project: {name: '$_id', count: 1, _id: 0}},
    ];

    // Run first aggregation for cropData
    const cropData = (await this.AnswerCollection.aggregate(pipeline, {
      session,
    }).toArray()) as AnalyticsItem[];

    // State Data
    const stateData = (await this.AnswerCollection.aggregate(
      [
        ...pipeline.slice(0, -2), // reuse up to lookup/unwind/filter
        {
          $group: {
            _id: '$questionDetails.details.state',
            count: {$sum: 1},
          },
        },
        {$project: {name: '$_id', count: 1, _id: 0}},
      ],
      {session},
    ).toArray()) as AnalyticsItem[];

    // Domain Data
    const domainData = (await this.AnswerCollection.aggregate(
      [
        ...pipeline.slice(0, -2),
        {
          $group: {
            _id: '$questionDetails.details.domain',
            count: {$sum: 1},
          },
        },
        {$project: {name: '$_id', count: 1, _id: 0}},
      ],
      {session},
    ).toArray()) as AnalyticsItem[];

    const getTopTenWithOthers = (data: { name: string; count: number }[]) => {
      const sorted = [...data].sort((a, b) => b.count - a.count);
      const topTen = sorted.slice(0, 10);
      const othersItems = sorted.slice(10);
      const othersCount = othersItems.reduce((sum, item) => sum + item.count, 0);

      return [
        ...topTen,
        ...(othersCount > 0 ? [{ name: 'Others', count: othersCount, otherItems: othersItems }] : []),
      ];
    };

    // Table: group by state × crop × source, pivot status from joined question
    const basePipeline = pipeline.slice(0, -2); // up to and including $match questionMatchStage
    const tableData = await this.AnswerCollection.aggregate(
      [
        ...basePipeline,
        {
          $group: {
            _id: {
              state:  '$questionDetails.details.state',
              crop:   '$questionDetails.details.crop',
              source: '$questionDetails.source',
            },
            open:         {$sum: {$cond: [{$eq: ['$questionDetails.status', 'open']}, 1, 0]}},
            closed:       {$sum: {$cond: [{$eq: ['$questionDetails.status', 'closed']}, 1, 0]}},
            inReview:     {$sum: {$cond: [{$eq: ['$questionDetails.status', 'in-review']}, 1, 0]}},
            delayed:      {$sum: {$cond: [{$eq: ['$questionDetails.status', 'delayed']}, 1, 0]}},
            reRouted:     {$sum: {$cond: [{$eq: ['$questionDetails.status', 're-routed']}, 1, 0]}},
            hold:         {$sum: {$cond: [{$eq: ['$questionDetails.status', 'hold']}, 1, 0]}},
            paeSubmitted: {$sum: {$cond: [{$eq: ['$questionDetails.status', 'pae_submitted']}, 1, 0]}},
            draft:        {$sum: {$cond: [{$eq: ['$questionDetails.status', 'draft']}, 1, 0]}},
            duplicate:    {$sum: {$cond: [{$eq: ['$questionDetails.status', 'duplicate']}, 1, 0]}},
            total:        {$sum: 1},
            // Earliest question ever created in this group
            lastPushedDate: {$min: '$questionDetails.createdAt'},
            // Most recent closedAt among questions that are actually closed
            lastClosedDate: {
              $max: {
                $cond: [
                  {$eq: ['$questionDetails.status', 'closed']},
                  '$questionDetails.closedAt',
                  null,
                ],
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            state: '$_id.state',
            crop: '$_id.crop',
            source: '$_id.source',
            open: 1, closed: 1, inReview: 1, delayed: 1, reRouted: 1,
            hold: 1, paeSubmitted: 1, draft: 1, duplicate: 1, total: 1,
            lastPushedDate: 1,
            lastClosedDate: 1,
            completionPct: {
              $cond: [
                {$gt: ['$total', 0]},
                {$round: [{$multiply: [{$divide: ['$closed', '$total']}, 100]}, 1]},
                0,
              ],
            },
          },
        },
        {$sort: {state: 1, crop: 1, source: 1}},
      ],
      {session},
    ).toArray() as AnalyticsTableRow[];

    return {
      analytics: {
        cropData: getTopTenWithOthers(cropData),
        stateData: stateData,
        domainData: getTopTenWithOthers(domainData),
        tableData,
      },
    };
  }
  async getModeratorActivityHistory(
    moderatorId: string,
    page: number,
    limit: number,
    dateRange?: { from?: string; to?: string },
    selectedHistoryId?:string,
    session?: ClientSession,
  ) {
    await this.init();

    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    const skip = (safePage - 1) * safeLimit;

    const fromDate = dateRange?.from ? new Date(dateRange.from) : null;
    const toDate = dateRange?.to ? new Date(dateRange.to) : null;

    const dateFilter: any = {};
    if (fromDate) dateFilter.$gte = fromDate;
    if (toDate) dateFilter.$lte = toDate;

    let rerouteMatchStage: any;

    if (selectedHistoryId) {
      // If selectedHistoryId is provided, match that specific question
      rerouteMatchStage = {
        questionId: new ObjectId(selectedHistoryId),
      };
    } else {
      // Otherwise, match all questions where moderator has rerouted
      rerouteMatchStage = {
        reroutes: {
          $elemMatch: {
            reroutedBy: new ObjectId(moderatorId),
          },
        },
      };
    }
    // Pipeline 1: Get Rerouted Questions
    const reroutePipeline = [
      {
        $match: rerouteMatchStage,
      },
      {
        $addFields: {
          moderatorReroute: {
            $first: {
              $filter: {
                input: "$reroutes",
                as: "r",
                cond: {
                  $eq: ["$$r.reroutedBy", new ObjectId(moderatorId)],
                },
              },
            },
          },
        },
      },
      ...(Object.keys(dateFilter).length > 0
        ? [
          {
            $match: {
              "moderatorReroute.updatedAt": dateFilter,
            },
          },
        ]
        : []),
      {
        $lookup: {
          from: "questions",
          localField: "questionId",
          foreignField: "_id",
          as: "questionDoc",
        },
      },
      { $unwind: "$questionDoc" },
      {
        $match: {
          "questionDoc.status": "in-review",
        },
      },
      {
        $lookup: {
          from: "answers",
          localField: "answerId",
          foreignField: "_id",
          as: "answerDoc",
        },
      },
      {
        $unwind: {
          path: "$answerDoc",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "answerDoc.authorId",
          foreignField: "_id",
          as: "authorDoc",
        },
      },
      {
        $unwind: {
          path: "$authorDoc",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $project: {
          _id: 0,
          action: "rerouted",
          createdAt: "$moderatorReroute.reroutedAt",
          updatedAt: "$moderatorReroute.updatedAt",
          question: {
            _id: { $toString: "$questionDoc._id" },
            question: "$questionDoc.question",
            status: "$questionDoc.status",
          },
          answer: {
            $cond: {
              if: { $ifNull: ["$answerDoc._id", false] },
              then: {
                _id: { $toString: "$answerDoc._id" },
                answer: "$answerDoc.answer",
                status: "$answerDoc.status",
                isFinalAnswer: "$answerDoc.isFinalAnswer",
                sources: "$answerDoc.sources",
                createdAt: "$answerDoc.createdAt",
              },
              else: {
                _id: null,
              },
            },
          },
          author: {
            $cond: {
              if: { $ifNull: ["$authorDoc._id", false] },
              then: {
                _id: { $toString: "$authorDoc._id" },
                name: {
                  $concat: [
                    { $ifNull: ["$authorDoc.firstName", ""] },
                    " ",
                    { $ifNull: ["$authorDoc.lastName", ""] },
                  ],
                },
                email: "$authorDoc.email",
              },
              else: {
                _id: null,
                name: null,
                email: null,
              },
            },
          },
          reroute: {
            status: "$moderatorReroute.status",
            comment: "$moderatorReroute.comment",
          },
        },
      },
    ];

    // Pipeline 2: Get Finalized Answers
    const matchStage: any = {
      approvedBy: new ObjectId(moderatorId),
    };

    if (Object.keys(dateFilter).length > 0) {
      matchStage.updatedAt = dateFilter;
    }

    const finalizedPipeline = [
      { $match: matchStage },
      {
        $lookup: {
          from: "questions",
          localField: "questionId",
          foreignField: "_id",
          as: "questionDoc",
        },
      },
      { $unwind: { path: "$questionDoc", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "users",
          localField: "authorId",
          foreignField: "_id",
          as: "authorDoc",
        },
      },
      { $unwind: { path: "$authorDoc", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id: 0,
          action: "finalized",
          createdAt: "$createdAt",
          updatedAt: "$updatedAt",
          question: {
            _id: { $toString: "$questionDoc._id" },
            question: "$questionDoc.question",
            status: "$questionDoc.status",
          },
          answer: {
            _id: { $toString: "$_id" },
            answer: "$answer",
            status: "$status",
            isFinalAnswer: "$isFinalAnswer",
            sources: "$sources",
            createdAt: "$createdAt",
          },
          author: {
            _id: { $toString: "$authorDoc._id" },
            name: {
              $concat: [
                { $ifNull: ["$authorDoc.firstName", ""] },
                " ",
                { $ifNull: ["$authorDoc.lastName", ""] },
              ],
            },
            email: "$authorDoc.email",
          },
          reroute: null, // No reroute info for finalized answers
        },
      },
    ];
    let rerouteResults: any[] = [];
    let finalizedResults: any[] = [];

    if (selectedHistoryId) {
      // ✅ Only reroute history
      rerouteResults = await this.ReRouteCollection
        .aggregate(reroutePipeline, { session })
        .toArray();
    } else {
      // ✅ Both histories in parallel
      const results = await Promise.all([
        this.ReRouteCollection.aggregate(reroutePipeline, { session }).toArray(),
        this.AnswerCollection.aggregate(finalizedPipeline, { session }).toArray(),
      ]);

      [rerouteResults, finalizedResults] = results;
    }
    // Execute both pipelines in parallel


    // Combine and sort by updatedAt
    const combinedData = [...rerouteResults, ...finalizedResults].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );

    // Apply pagination to combined results
    const totalCount = combinedData.length;
    const paginatedData = combinedData.slice(skip, skip + safeLimit);

    return {
      totalCount,
      page: safePage,
      totalPages: Math.ceil(totalCount / safeLimit),
      limit: safeLimit,
      data: paginatedData,
    };
  }



  async resetApprovalCount(
    answerId: string,
    session?: ClientSession,
  ): Promise<number> {
    try {
      await this.init();

      const result = await this.AnswerCollection.findOneAndUpdate(
        {_id: new ObjectId(answerId)},
        {$set:{approvalCount:0}},
        {
          session,
          returnDocument: 'after',
        },
      );

      if (!result) {
        throw new InternalServerError(`Answer not found with ID ${answerId}`);
      }

      return result.approvalCount ?? 0;
    } catch (error) {
      throw new InternalServerError(
        `Error while reseting approval count of answer ${answerId}. More: ${error}`,
      );
    }
  }

  async groupbyquestion(consecutiveApprovals?: number, startDate?: Date, endDate?: Date, isTrainingUser?: boolean, isAdmin?: boolean, session?: ClientSession): Promise<any> {
    try {
      await this.init();

      // Set default dates if not provided
      const defaultStartDate = startDate || new Date("2025-09-01T00:00:00.000Z");
      let defaultEndDate = endDate || new Date();
      // Set end of day for endDate
      if (endDate) {
        defaultEndDate = new Date(endDate);
        defaultEndDate.setHours(23, 59, 59, 999);
      }

      const pipeline: any = [
        {
          $match: {
            createdAt: {
              $gte: defaultStartDate,
              $lte: defaultEndDate,
            },
          },
        },

        {
          $lookup: {
            from: "questions",
            localField: "questionId",
            foreignField: "_id",
            as: "question",
          },
        },

        {
          $unwind: "$question",
        },
      ];

      if (!isAdmin && isTrainingUser === true) {
        pipeline.push({
          $match: {
            "question.isTrainingQuestion": true,
          },
        });
      } else if (!isAdmin && isTrainingUser === false) {
        pipeline.push({
          $match: {
            "question.isTrainingQuestion": { $ne: true },
          },
        });
      }

      pipeline.push(
        // Count modifications per answer
        {
          $addFields: {
            modificationsCount: { $size: { $ifNull: ["$modifications", []] } }
          }
        },

        // Group per question
        {
          $group: {
            _id: "$questionId",
            totalAnswers: { $sum: 1 },
            hasModifiedAnswer: {
              $max: { $cond: [{ $gte: ["$modificationsCount", 1] }, 1, 0] }
            },
            latestCreatedAt: { $max: "$createdAt" }
          }
        },

        // Month-wise metrics
        {
          $group: {
            _id: {
              year: { $year: "$latestCreatedAt" },
              month: { $month: "$latestCreatedAt" }
            },

            // Modified questions
            modifiedCount: {
              $sum: {
                $cond: [{ $eq: ["$hasModifiedAnswer", 1] }, 1, 0]
              }
            },

            // Rejected = multiple answers BUT no modifications
            rejectedCount: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gte: ["$totalAnswers", 2] },
                      { $eq: ["$hasModifiedAnswer", 0] }
                    ]
                  },
                  1,
                  0
                ]
              }
            }
          }
        },

        { $sort: { "_id.year": 1, "_id.month": 1 } }
      );

      const result = await this.AnswerCollection.aggregate(pipeline, {
        allowDiskUse: true,
      }).toArray();

      // const result = await this.AnswerCollection.aggregate([
      //   {
      //     $match: {
      //       createdAt: { $gte: defaultStartDate, $lte: defaultEndDate }
      //     }
      //   },
      
      //   // Count modifications per answer
      //   {
      //     $addFields: {
      //       modificationsCount: { $size: { $ifNull: ["$modifications", []] } }
      //     }
      //   },
      
      //   // Group per question
      //   {
      //     $group: {
      //       _id: "$questionId",
      //       totalAnswers: { $sum: 1 },
      //       hasModifiedAnswer: {
      //         $max: { $cond: [{ $gte: ["$modificationsCount", 1] }, 1, 0] }
      //       },
      //       latestCreatedAt: { $max: "$createdAt" }
      //     }
      //   },
      
      //   // Month-wise metrics
      //   {
      //     $group: {
      //       _id: {
      //         year: { $year: "$latestCreatedAt" },
      //         month: { $month: "$latestCreatedAt" }
      //       },
      
      //       // Modified questions
      //       modifiedCount: {
      //         $sum: {
      //           $cond: [{ $eq: ["$hasModifiedAnswer", 1] }, 1, 0]
      //         }
      //       },
      
      //       // Rejected = multiple answers BUT no modifications
      //       rejectedCount: {
      //         $sum: {
      //           $cond: [
      //             {
      //               $and: [
      //                 { $gte: ["$totalAnswers", 2] },
      //                 { $eq: ["$hasModifiedAnswer", 0] }
      //               ]
      //             },
      //             1,
      //             0
      //           ]
      //         }
      //       }
      //     }
      //   },
      
      //   { $sort: { "_id.year": 1, "_id.month": 1 } }
      // ], {
      //   allowDiskUse: true
      // }).toArray();
      
      
      const questionsPerMonthPipeline:any = [
        {
          $match: {
            createdAt: { $gte: defaultStartDate, $lte: defaultEndDate }
          }
        },
        {
          $group: {
            _id: {
              year: { $year: "$createdAt" },
              month: { $month: "$createdAt" }
            },
            questionsCount: { $sum: 1 }
          }
        },
        { $sort: { "_id.year": 1, "_id.month": 1 } }
      ]

      if (!isAdmin && isTrainingUser === true) {
        questionsPerMonthPipeline.push({
          $match: {
            "question.isTrainingQuestion": true,
          },
        });
      } else if (!isAdmin && isTrainingUser === false) {
        questionsPerMonthPipeline.push({
          $match: {
            "question.isTrainingQuestion": { $ne: true },
          },
        });
      }

      const questionsPerMonth = await this.QuestionCollection.aggregate(questionsPerMonthPipeline).toArray();
     
     let reasonsPipeline: any[] = [
        { $unwind: "$history" },
        {
          $match: {
            "createdAt": {
              $gte: defaultStartDate,
              $lte: defaultEndDate
            }
          }
        },
      
        {
          $project: {
            submissionCreatedAt: "$createdAt",
            questionId: 1,
            reasonForModification: "$history.reasonForLastModification",
            reasonForRejection: "$history.reasonForRejection"
          }
        },
      
        {
          $group: {
            _id: "$questionId",
            createdAt: { $first: "$submissionCreatedAt" },
            reasonForModification: { $addToSet: "$reasonForModification" },
            reasonForRejection: { $addToSet: "$reasonForRejection" }
          }
        },
     ];

     // Removed consecutiveApprovals filter - now showing ALL modified/rejected questions

     reasonsPipeline = [
       ...reasonsPipeline,
       // Remove null / empty values
       {
         $project: {
           questionId: "$_id",
           createdAt: 1,
           reasonForModification: {
             $filter: {
               input: "$reasonForModification",
               as: "r",
               cond: { $and: [{ $ne: ["$$r", null] }, { $ne: ["$$r", ""] }] }
             }
           },
           reasonForRejection: {
             $filter: {
               input: "$reasonForRejection",
               as: "r",
               cond: { $and: [{ $ne: ["$$r", null] }, { $ne: ["$$r", ""] }] }
             }
           }
         }
       },
     
       // Join question text
       {
         $lookup: {
           from: "questions",
           localField: "questionId",
           foreignField: "_id",
           as: "q"
         }
       },
       { $unwind: "$q" },
     ];

      if (!isAdmin && isTrainingUser === true) {
        reasonsPipeline.push({
          $match: {
            "q.isTrainingQuestion": true,
          },
        });
      } else if (!isAdmin && isTrainingUser === false) {
        reasonsPipeline.push({
          $match: {
            "q.isTrainingQuestion": { $ne: true },
          },
        });
      }

     reasonsPipeline.push({
         $project: {
           _id: 0,
           question: "$q.question",
           reasonForModification: 1,
           reasonForRejection: 1,
           createdAt: 1,
         }
       },
       { $sort: { createdAt: 1 } })

     const reasons = await this.QuestionSubmissionCollection.aggregate(reasonsPipeline).toArray();
    
      if (!result) {
        throw new InternalServerError(`error in finding answers`);
      }
      
      return {result, questionsPerMonth, reasons};
    } catch (error) {
      throw new InternalServerError(
        `error in finding answers. More: ${error}`,
      );
    }
  }

  /**
   * Cursor over per-question modification/rejection reasons for the question report
   * (same rows as `groupbyquestion().reasons`, minus rows with no reasons). Read it
   * with `for await` so the report streams instead of loading every row.
   */
  async streamQuestionReasons(
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<
    AggregationCursor<{
      question: string;
      reasonForModification: string[];
      reasonForRejection: string[];
      createdAt: Date;
    }>
  > {
    await this.init();

    const rangeStart = startDate || new Date('2025-09-01T00:00:00.000Z');
    let rangeEnd = endDate || new Date();
    if (endDate) {
      rangeEnd = new Date(endDate);
      rangeEnd.setHours(23, 59, 59, 999);
    }

    const nonEmpty = (field: string) => ({
      $filter: {
        input: field,
        as: 'r',
        cond: {$and: [{$ne: ['$$r', null]}, {$ne: ['$$r', '']}]},
      },
    });

    const pipeline: any[] = [
      // Filter on the submission date before unwinding so the index can be used.
      {$match: {createdAt: {$gte: rangeStart, $lte: rangeEnd}}},
      {$unwind: '$history'},
      {
        $group: {
          _id: '$questionId',
          createdAt: {$first: '$createdAt'},
          reasonForModification: {
            $addToSet: '$history.reasonForLastModification',
          },
          reasonForRejection: {$addToSet: '$history.reasonForRejection'},
        },
      },
      {
        $project: {
          createdAt: 1,
          reasonForModification: nonEmpty('$reasonForModification'),
          reasonForRejection: nonEmpty('$reasonForRejection'),
        },
      },
      // Only questions that actually have a reason (skip the question lookup otherwise).
      {
        $match: {
          $or: [
            {'reasonForModification.0': {$exists: true}},
            {'reasonForRejection.0': {$exists: true}},
          ],
        },
      },
      {$sort: {createdAt: 1}},
      {
        $lookup: {
          from: 'questions',
          localField: '_id',
          foreignField: '_id',
          pipeline: [{$project: {question: 1, isTrainingQuestion: 1}}],
          as: 'q',
        },
      },
      {$unwind: '$q'},
    ];

    if (!isAdmin && isTrainingUser === true) {
      pipeline.push({$match: {'q.isTrainingQuestion': true}});
    } else if (!isAdmin && isTrainingUser === false) {
      pipeline.push({$match: {'q.isTrainingQuestion': {$ne: true}}});
    }

    pipeline.push({
      $project: {
        _id: 0,
        question: '$q.question',
        reasonForModification: 1,
        reasonForRejection: 1,
        createdAt: 1,
      },
    });

    return this.QuestionSubmissionCollection.aggregate<any>(pipeline, {
      allowDiskUse: true,
      batchSize: 500,
    });
  }

  async getFinalAnswersByQuestionIds(
    questionIds: string[],
    session?: ClientSession,
    projection?: Record<string, 0 | 1>,
  ): Promise<IAnswer[]> {
    try {
      await this.init();
      const objectIds = questionIds.map(id => new ObjectId(id));

      const answers = await this.AnswerCollection.find(
        {
          questionId: {$in: objectIds},
          isFinalAnswer: true,
        },
        {session, ...(projection ? {projection} : {})},
      ).toArray();

      return answers.map(a => ({
        ...a,
        _id: a._id?.toString(),
        questionId: a.questionId?.toString(),
        authorId: a.authorId?.toString(),
        approvedBy: a.approvedBy?.toString(),
      }));
    } catch (error) {
      throw new InternalServerError(
        `Error fetching final answers: ${error}`,
      );
    }
  }

  async getAnswersMissingEmbedding(
    limit = 50,
  ): Promise<
    {
      _id: ObjectId;
      questionId?: ObjectId;
      answer: string;
      isFinalAnswer: boolean;
    }[]
  > {
    await this.init();

    return this.AnswerCollection.find(
      {
        $or: [
          { embedding: { $exists: false } },
          { embedding: null },
          { embedding: { $size: 0 } },
        ],
      },
      {
        projection: { _id: 1, questionId: 1, answer: 1, isFinalAnswer: 1 },
        limit,
      },
    ).toArray() as Promise<
      {
        _id: ObjectId;
        questionId?: ObjectId;
        answer: string;
        isFinalAnswer: boolean;
      }[]
    >;
  }

  async getFinalAnswerQuestionIdsByApprover(
    moderatorIds: string[],
    session?: ClientSession,
  ): Promise<string[]> {
    try {
      await this.init();
      if (!moderatorIds?.length) return [];
      const answers = await this.AnswerCollection.find(
        {
          approvedBy: { $in: moderatorIds.map(id => new ObjectId(id)) },
          isFinalAnswer: true,
        },
        { projection: { questionId: 1 }, session },
      ).toArray();
      return answers
        .map(a => a.questionId?.toString())
        .filter((id): id is string => Boolean(id));
    } catch (error) {
      throw new InternalServerError(
        `Error fetching final answers by approver: ${error}`,
      );
    }
  }
}
