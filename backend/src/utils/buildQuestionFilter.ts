
import { GetDetailedQuestionsQuery } from "#root/modules/question/classes/validators/QuestionVaidators.js";
import { ObjectId } from "mongodb";
import { buildBaseQuestionMatch } from "./dashboard-filters.js";
import { delayedStatusClause } from "./delayedQuestion.js";

export const buildQuestionFilter = async (
  query: GetDetailedQuestionsQuery & { searchEmbedding: number[] | null },
  QuestionSubmissionCollection,AnswersCollection
) => {

  const filter = buildBaseQuestionMatch(query.source,query.isTrainingQuestion=== true);
  
  if(query.isTrainingQuestion=== true){
    filter.source = "AGRI_EXPERT"
  }
  const caseInsensitive = (field: string, value?: string) => {
    if (value && value !== "all") {
      filter[field] = { $regex: `^${value}$`, $options: "i" };
    }
  };

  const {
    status,
    source,
    state,
    crop,
    priority,
    domain,
    answersCountMin,
    answersCountMax,
    startTime,
    endTime,
    dateRange,
    closedAtStart,
    closedAtEnd,
    user,
    assignedUser,
    review_level,
    consecutiveApprovals,
    autoAllocateFilter,
    autoAllocateModeratorFilter,
    feedbackFilter,
  } = query;
  // --- Auto Allocate Filter ---
if (autoAllocateFilter && autoAllocateFilter !== 'all') {
  if (autoAllocateFilter === 'on') {
    filter.isAutoAllocate = true;
  } else if (autoAllocateFilter === 'off') {
    filter.isAutoAllocate = false;
  }
}

// --- Auto Allocate Moderator Filter ---
if (autoAllocateModeratorFilter && autoAllocateModeratorFilter !== 'all') {
  if (autoAllocateModeratorFilter === 'on') {
    filter.autoAllocateModerator = true;
  } else if (autoAllocateModeratorFilter === 'off') {
    filter.autoAllocateModerator = false;
  }
}

// --- Feedback Status Filter ---
if (feedbackFilter && feedbackFilter !== 'all') {
  const normFeedback = feedbackFilter.toLowerCase();
  if (!filter.$and) filter.$and = [];

  if (normFeedback === 'open') {
    filter.$and.push({
      $or: [
        { feedbacks: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } } },
        { feedback: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } } },
      ],
    });
  } else if (normFeedback === 'closed') {
    filter.$and.push({
      $or: [
        {
          feedbacks: {
            $elemMatch: { status: { $regex: '^closed$', $options: 'i' } },
            $not: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } },
          },
        },
        {
          feedback: {
            $elemMatch: { status: { $regex: '^closed$', $options: 'i' } },
            $not: { $elemMatch: { status: { $regex: '^open$', $options: 'i' } } },
          },
        },
      ],
    });
  }
}


  // --- Status filter with special handling for static_dynamic ---
  // When status is 'static_dynamic', filter by tag field instead of status field
  if (status && status.toLowerCase() === 'static_dynamic') {
    filter.tag = { $regex: '^static_dynamic$', $options: 'i' };
  } else if (status && status.toLowerCase() === 'delayed') {
    if (!filter.$and) filter.$and = [];
    filter.$and.push(delayedStatusClause());
  } else {
    caseInsensitive("status", status);
  }
  caseInsensitive("source", source);
  caseInsensitive("priority", priority);

  // state supports single value or array (multi-select)
  if (state) {
    const stateArr = Array.isArray(state) ? state : [state];
    const validStates = stateArr.filter((s) => s && s !== "all");
    if (validStates.length === 1) {
      filter["details.state"] = { $regex: `^${validStates[0]}$`, $options: "i" };
    } else if (validStates.length > 1) {
      filter["details.state"] = {
        $in: validStates.map((s) => new RegExp(`^${s}$`, "i")),
      };
    }
  }

  // crop supports single value or array (multi-select)
  if (crop) {
    const cropArr = Array.isArray(crop) ? crop : [crop];
    const validCrops = cropArr.filter((c) => c && c !== "all");
    if (validCrops.length === 1) {
      filter["details.crop"] = { $regex: `^${validCrops[0]}$`, $options: "i" };
    } else if (validCrops.length > 1) {
      filter["details.crop"] = {
        $in: validCrops.map((c) => new RegExp(`^${c}$`, "i")),
      };
    }
  }
  caseInsensitive("details.domain", domain);

  if (answersCountMin !== undefined || answersCountMax !== undefined) {
    filter.totalAnswersCount = {};
    if (answersCountMin !== undefined) filter.totalAnswersCount.$gte = answersCountMin;
    if (answersCountMax !== undefined) filter.totalAnswersCount.$lte = answersCountMax;
  }

  if (startTime || endTime) {
    const date: any = {};
    if (startTime) date.$gte = new Date(`${startTime}T00:00:00.000+05:30`);
    if (endTime) date.$lte = new Date(`${endTime}T23:59:59.999+05:30`);
    filter.createdAt = date;
  }

  else if (dateRange && dateRange !== "all") {
    const now = new Date();
    const ranges: Record<string, () => Date> = {
      today: () => new Date(now.setHours(0, 0, 0, 0)),
      week: () => new Date(now.setDate(now.getDate() - 7)),
      month: () => new Date(now.setMonth(now.getMonth() - 1)),
      quarter: () => new Date(now.setMonth(now.getMonth() - 3)),
      year: () => new Date(now.setFullYear(now.getFullYear() - 1)),
    };

    const startDate = ranges[dateRange]?.();
    if (startDate) filter.createdAt = { $gte: startDate };
  }

  else if (closedAtStart || closedAtEnd) {
    const closed: any = {};
    if (closedAtStart) closed.$gte = new Date(`${closedAtStart}T00:00:00.000+05:30`);
    if (closedAtEnd) closed.$lte = new Date(`${closedAtEnd}T23:59:59.999+05:30`);
    filter.closedAt = closed;
  }

  if (user && user !== "all") {
    const submissions = await QuestionSubmissionCollection
      .find({ "history.updatedBy": new ObjectId(user) })
      .project({ questionId: 1 })
      .toArray();

    const ids = submissions.map(s => s.questionId);

    if (!ids.length) return { filter: { _id: { $in: [] } } };

    filter._id = { $in: ids };
  }

  if (assignedUser && assignedUser !== "all") {
    const userObjId = new ObjectId(assignedUser);
    const userStr = assignedUser.toString();

    const submissions = await QuestionSubmissionCollection
      .find({
        $or: [
          {
            $and: [
              { history: { $size: 0 } },
              { queue: { $size: 1 } },
              { $or: [{ "queue.0": userObjId }, { "queue.0": userStr }] },
            ],
          },
          {
            $and: [
              { history: { $not: { $size: 0 } } },
              {
                $expr: {
                  $and: [
                    { $eq: [{ $arrayElemAt: ["$history.status", -1] }, "in-review"] },
                    {
                      $in: [
                        { $arrayElemAt: ["$history.updatedBy", -1] },
                        [userObjId, userStr],
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      })
      .project({ questionId: 1 })
      .toArray();

    const ids = submissions.map((s: any) => s.questionId);

    if (!ids.length) return { filter: { _id: { $in: [] } } };

    if (filter._id) {
      filter._id = {
        $in: ids
          .map((id: any) => (id instanceof ObjectId ? id : new ObjectId(id)))
          .filter((x: ObjectId) =>
            filter._id.$in.some((y: any) =>
              y instanceof ObjectId ? y.equals(x) : y.toString() === x.toString(),
            ),
          ),
      };
    } else {
      filter._id = {
        $in: ids.map((id: any) =>
          id instanceof ObjectId ? id : new ObjectId(id),
        ),
      };
    }
  }

  if (review_level && review_level !== "all") {
    const numericLevel = parseInt(review_level.replace("Level ", "").trim());

    if (!isNaN(numericLevel)) {
      const requiredSize = numericLevel + 1;

      const submissions = await QuestionSubmissionCollection
        .find({ history: { $size: requiredSize } })
        .project({ questionId: 1 })
        .toArray();

      const ids = submissions.map(s => s.questionId);

      if (!ids.length) return { filter: { _id: { $in: [] } } };

      filter._id = filter._id
        ? { $in: ids.filter(x => filter._id.$in.some(y => y.equals(x))) }
        : { $in: ids };
    }
  }
  const approvalCount =
  consecutiveApprovals && consecutiveApprovals !== 'all'
    ? parseInt(consecutiveApprovals, 10)
    : null;
    // --- Consecutive Approvals Filter ---
if (approvalCount !== null && !isNaN(approvalCount)) {
  // Only exclude closed questions for consecutive approvals
  filter.status = { $not: { $regex: '^closed$', $options: 'i' } };

  const answers = await AnswersCollection.aggregate([
    // 1. Sort so latest answer comes first per question
    {
      $sort: {
        createdAt: -1, // or answerIteration: -1
      },
    },
  
    // 2. Group by questionId and take only the latest answer
    {
      $group: {
        _id: "$questionId",
        latestAnswer: { $first: "$$ROOT" },
      },
    },
  
    // 3. Replace root with the latest answer document
    {
      $replaceRoot: {
        newRoot: "$latestAnswer",
      },
    },
  
    // 4. Match approvalCount with payload
    {
      $match: {
        approvalCount: approvalCount,
      },
    },
  ]).toArray();

  const approvalFilteredIds = answers.map(a =>
    a.questionId.toString(),
  );

  if (approvalFilteredIds.length === 0) {
    return { questions: [], totalPages: 0, totalCount: 0 };
  }

  // Intersect with existing _id filter if present
  if (filter._id) {
    filter._id = {
      $in: approvalFilteredIds
        .map(id => new ObjectId(id))
        .filter(id =>
          filter._id.$in.some((existing: any) => existing.equals(id)),
        ),
    };
  } else {
    filter._id = {
      $in: approvalFilteredIds.map(id => new ObjectId(id)),
    };
  }
}

  return { filter };
};
