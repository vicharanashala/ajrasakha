import { useQuery } from "@tanstack/react-query";
import { QuestionService } from "../../services/questionService";
import type { IDetailedQuestion } from "@/types";

const questionService = new QuestionService();

// Loads one question's full data on demand, e.g. when its edit dialog opens.
export const useGetDetailedQuestionById = (questionId: string | null) => {
  return useQuery<IDetailedQuestion | null, Error>({
    queryKey: ["detailed_question", questionId],
    queryFn: async () => {
      if (!questionId) throw new Error("Question ID is required");
      return questionService.getDetailedQuestionById(questionId);
    },
    enabled: !!questionId,
    // A background refetch would hand the open edit form a new object and reset it.
    refetchOnWindowFocus: false,
  });
};
