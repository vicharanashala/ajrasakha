import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { QuestionService } from "../../services/questionService";

const questionService = new QuestionService();

export interface IQuestionSuggestion {
  _id: string;
  question: string;
  crop?: string;
  state?: string;
  domain?: string;
  status?: string;
  source?: string;
}

export const useGetQuestionSuggestions = (
  query: string,
  enabled = true,
  limit = 8,
) => {
  const trimmed = query.trim();

  return useQuery<IQuestionSuggestion[]>({
    queryKey: ["question_suggestions", trimmed, limit],
    queryFn: ({ signal }) =>
      questionService.getQuestionSuggestions(trimmed, limit, signal),
    enabled: enabled && trimmed.length >= 2,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
};
