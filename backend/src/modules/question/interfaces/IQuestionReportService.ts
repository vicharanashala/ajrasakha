/**
 * Public surface of {@link QuestionReportService} — the Excel/report generation
 * that was extracted out of QuestionService. QuestionService keeps delegating
 * these methods so its own interface (IQuestionService) is unchanged.
 */
export interface IQuestionReportService {
  sendOutReachQuestionsMail(
    startDate: string,
    endDate: string,
    emails: string | string[],
  ): Promise<{success: boolean; message: string}>;

  /** Streams the modification/rejection-reasons .xlsx into `outputStream`.
   *  Resolves false (nothing written) when there is no data. */
  streamQuestionReport(
    consecutiveApprovals: number | undefined,
    startDate: Date | undefined,
    endDate: Date | undefined,
    isTrainingUser: boolean | undefined,
    isAdmin: boolean | undefined,
    outputStream: any,
  ): Promise<boolean>;

  generateOverallQuestionReport(
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<ArrayBuffer | null>;

  generateTatReport(
    startDate: Date,
    endDate: Date,
    opts?: {
      sources?: string[];
      statuses?: string[];
      maxReviewers?: number;
    },
  ): Promise<ArrayBuffer | null>;

  streamTatReport(
    startDate: Date,
    endDate: Date,
    outputStream: any,
    opts?: {
      sources?: string[];
      statuses?: string[];
      maxReviewers?: number;
    },
  ): Promise<boolean>;

  /** Streams the filtered (custom) question .xlsx into `outputStream`; no row cap.
   *  Resolves false (nothing written) when no question matches. */
  streamStateCropQuestionReport(
    filters: {
    state?: string;
    crop?: string;
    normalised_crop?: string;
    season?: string;
    domain?: string;
    status?: string;
    source?: string;
    hiddenQuestions?: string;
    duplicateQuestions?: string;
    isOnHold?: string;
    startDate?: string;
    endDate?: string;
    allUsers?: string;
    totalCount?: string;
    },
    outputStream: any,
  ): Promise<boolean>;

  generateDuplicateQuestionReport(
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<ArrayBuffer | null>;
}
