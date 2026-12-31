import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AnswerService } from "../../services/answerService";
import { toast } from "@/shared/components/toast";
import { actionForReview, celebrateAction } from "@/components/festive/festiveActions";
import type {
  IReviewParmeters,
  SourceItem,
  SubmitAnswerResponse,
} from "@/types";

export interface IReviewAnswerPayload {
  questionId: string;
  status: "accepted" | "rejected" | "modified";
  answer?: string;
  sources?: SourceItem[];
  reasonForRejection?: string;
  approvedAnswer?: string;
  rejectedAnswer?: string;
  modifiedAnswer?: string;
  reasonForModification?: string;
  parameters: IReviewParmeters;
  remarks: string;
  type?:string
}
const questionService = new AnswerService();
export const useReviewAnswer = () => {
  const queryClient = useQueryClient();
  return useMutation<SubmitAnswerResponse | null, Error, IReviewAnswerPayload>({
    mutationFn: async ({
      questionId,
      status,
      answer,
      sources,
      reasonForRejection,
      approvedAnswer,
      rejectedAnswer,
      modifiedAnswer,
      reasonForModification,
      parameters,
      remarks,
      type
    }) => {
      try {
        return await questionService.reviewAnswer({
          status,
          questionId,
          answer,
          sources,
          reasonForRejection,
          approvedAnswer,
          rejectedAnswer,
          modifiedAnswer,
          reasonForModification,
          parameters,
          remarks,
          type
        });
      } catch (error) {
        throw error instanceof Error ? error : new Error("Unknown error");
      }
    },
    onSuccess: (_data, { status }) => {
      celebrateAction(actionForReview(status));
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
