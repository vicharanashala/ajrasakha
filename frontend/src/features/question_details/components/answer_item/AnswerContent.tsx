import type { IAnswer } from "@/types";
import { TtsControls } from "@/features/voice";

interface AnswerContentProps {
  answer: IAnswer;
}

export const AnswerContent = ({ answer }: AnswerContentProps) => {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="whitespace-pre-wrap leading-relaxed line-clamp-4 text-card-foreground px-5">
        {answer.answer}
      </p>
      {/* Reads the full answer (not just the 4 clamped lines). One response plays at a time. */}
      <TtsControls
        id={`answer-${answer._id ?? `${answer.questionId}-${answer.answerIteration}`}`}
        text={answer.answer}
        className="mt-2 px-2"
      />
    </div>
  );
};
