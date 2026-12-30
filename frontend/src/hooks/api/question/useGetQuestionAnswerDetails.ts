import { useQuery } from "@tanstack/react-query";
import { QuestionService } from "../../services/questionService";
import type { QuestionFullDataResponse } from "@/types";

const questionService = new QuestionService();

// Loads the question details with the submission history answers (text, sources,
// reviews) on demand. The key sits under "question_full_data" so the existing
// invalidations after allocation/review actions refresh it as well.
export const useGetQuestionAnswerDetails = (
  questionId: string | null | undefined,
  enabled: boolean,
) => {
  return useQuery<QuestionFullDataResponse | null, Error>({
    queryKey: ["question_full_data", questionId, "answers"],
    queryFn: async () => {
      if (!questionId) throw new Error("Question ID is required");
      return questionService.getQuestionFullDataById(questionId, true);
    },
    enabled: enabled && !!questionId,
  });
};
