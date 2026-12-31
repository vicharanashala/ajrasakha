import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnswerService } from "../../services/answerService";
import { toast } from "@/shared/components/toast";
import { celebrateAction } from "@/components/festive/festiveActions";
import type { SourceItem, SubmitAnswerResponse } from "@/types";

const questionService = new AnswerService();
export const useSubmitAnswer = () => {
  const queryClient = useQueryClient();
  return useMutation<
    SubmitAnswerResponse | null,
    Error,
    { questionId: string; answer: string, sources: SourceItem[] }
  >({
    mutationFn: async ({ questionId, answer, sources }) => {
      try {
        return await questionService.submitAnswer(questionId, answer, sources);
      } catch (error) {
        throw error instanceof Error ? error : new Error("Unknown error");
      }
    },
    onSuccess: () => {
      celebrateAction("submit");
      queryClient.invalidateQueries({ queryKey: ["question"] });
      queryClient.invalidateQueries({ queryKey: ["questions"] });
      queryClient.invalidateQueries({ queryKey: ["detailed_questions"] });
    },
    onError: (error) => {
      toast.error(error.message || "Failed to submit response! Try again.");
      console.error("Failed to submit response:", error.message);
    },
  });
};
