import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnswerService } from "../../services/answerService";
import { celebrateAction } from "@/components/festive/festiveActions";

const answerService = new AnswerService();

interface PaeActionPayload {
  questionId: string;
  action: 'accept' | 'reroute_experts' | 'reroute_pae';
  answerId?: string;
  comment?: string;
  paeExpertId?: string;
}

export const usePaeModeratorAction = () => {
  const queryClient = useQueryClient();

  return useMutation<
    { message: string },
    Error,
    PaeActionPayload
  >({
    mutationFn: async (payload) => {
      try {
        return await answerService.paeModeratorAction(payload);
      } catch (error) {
        throw error instanceof Error ? error : new Error("Unknown error");
      }
    },
    onSuccess: (_data, { action }) => {
      celebrateAction(action === "accept" ? "accept" : "modify");
      queryClient.invalidateQueries({ queryKey: ["question_full_data"] });
      queryClient.invalidateQueries({ queryKey: ["detailed_questions"] });
    },
    onError: (error) => {
      console.error("PAE moderator action failed:", error.message);
    },
  });
};
