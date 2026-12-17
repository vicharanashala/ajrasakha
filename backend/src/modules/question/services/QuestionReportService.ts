import 'reflect-metadata';
import {inject, injectable} from 'inversify';
import ExcelJS from 'exceljs';
import {ObjectId} from 'mongodb';
import {BadRequestError} from 'routing-controllers';
import {BaseService, MongoDatabase} from '#root/shared/index.js';
import {GLOBAL_TYPES} from '#root/types.js';
import {CORE_TYPES} from '#root/modules/core/types.js';
import {CHATBOT_TYPES} from '#root/modules/chatbot/types.js';
import {IQuestion} from '#root/shared/interfaces/models.js';
import {IQuestionRepository} from '#root/shared/database/interfaces/IQuestionRepository.js';
import {IAnswerRepository} from '#root/shared/database/interfaces/IAnswerRepository.js';
import {IUserRepository} from '#root/shared/database/interfaces/IUserRepository.js';
import {IQuestionSubmissionRepository} from '#root/shared/database/interfaces/IQuestionSubmissionRepository.js';
import {IChatbotRepository} from '#root/shared/database/interfaces/IChatbotRepository.js';
import {IDuplicateQuestionRepository} from '#root/shared/database/interfaces/IDuplicateQuestionRepository.js';
import {AiService} from '#root/modules/ai/services/AiService.js';
import {sendEmailWithAttachment} from '#root/utils/mailer.js';
import {IQuestionReportService} from '../interfaces/IQuestionReportService.js';
import {
  formatAnswerSources,
  resolveExpertNames,
} from './helpers/reportHelpers.js';

/** Streamed reports: resolve once the output can take more data again (or is gone),
 *  so a slow client throttles the Mongo reads instead of growing an in-memory buffer. */
const waitForDrain = (stream: any): Promise<void> => {
  if (!stream?.writableNeedDrain || stream.destroyed) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      stream.off?.('drain', done);
      stream.off?.('close', done);
      resolve();
    };
    stream.once('drain', done);
    stream.once('close', done);
  });
};

/** True when the client went away mid-download — stop reading from Mongo. */
const isStreamClosed = (stream: any): boolean =>
  !!(stream?.destroyed || stream?.writableEnded);

/**
 * Excel/report generation extracted from QuestionService. QuestionService keeps
 * thin delegating wrappers for each of these so its public interface is unchanged.
 */
@injectable()
export class QuestionReportService
  extends BaseService
  implements IQuestionReportService
{
  constructor(
    @inject(GLOBAL_TYPES.QuestionRepository)
    private readonly questionRepo: IQuestionRepository,

    @inject(GLOBAL_TYPES.AnswerRepository)
    private readonly answerRepo: IAnswerRepository,

    @inject(GLOBAL_TYPES.UserRepository)
    private readonly userRepo: IUserRepository,

    @inject(GLOBAL_TYPES.QuestionSubmissionRepository)
    private readonly questionSubmissionRepo: IQuestionSubmissionRepository,

    @inject(GLOBAL_TYPES.DuplicateQuestionRepository)
    private readonly duplicateQuestionRepository: IDuplicateQuestionRepository,

    @inject(CHATBOT_TYPES.ChatbotRepository)
    private readonly chatbotRepository: IChatbotRepository,

    @inject(CORE_TYPES.AIService)
    private readonly aiService: AiService,

    @inject(GLOBAL_TYPES.Database)
    mongoDatabase: MongoDatabase,
  ) {
    super(mongoDatabase);
  }

  async sendOutReachQuestionsMail(
    startDate: string,
    endDate: string,
    emails: string | string[],
  ): Promise<{success: boolean; message: string}> {
    try {
      if (!startDate || !endDate) {
        throw new Error('startDate and endDate are required');
      }

      const start = new Date(startDate + 'T00:00:00.000Z');
      const end = new Date(endDate + 'T23:59:59.999Z');
      const questions = await this.questionRepo.findByDateRangeAndSource(
        start,
        end,
        'AJRASAKHA',
      );

      // const duplicateQuestions = await this.duplicateQuestionRepository.findDuplicatesByDateRange(start, end, 'AJRASAKHA');
      const duplicateQuestions =
        await this.duplicateQuestionRepository.findDuplicatesByDateRange(
          start,
          end,
        );
      const combineQuestions = [...questions, ...duplicateQuestions];
      const allQuestions = [
        ...combineQuestions.sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
        ),
      ];

      if (allQuestions.length === 0) {
        return {
          success: true,
          message: 'There are no Outreach questions in the selected time',
        };
      }

      // OLD CSV IMPLEMENTATION
      // const csv = this.convertQuestionsToCSV(allQuestions, startDate, endDate);
      // await sendEmailWithAttachment(
      //   emails,
      //   'Ajrasakha Outreach Questions Report',
      //   `
      //     <p>Hello,</p>
      //     <p>Please find attached the <b>Ajrasakha Outreach Questions</b> report.</p>
      //     <p>Date Range: <b>${startDate}</b> to <b>${endDate}</b></p>
      //     <br />
      //     <p>Regards,<br/>Ajrasakha System</p>
      //   `,
      //   csv,
      //   'out_reach_questions.csv',
      // );

      // NEW EXCEL IMPLEMENTATION
      const excelBuffer = await this.convertQuestionsToExcel(
        allQuestions,
        startDate,
        endDate,
      );

      await sendEmailWithAttachment(
        emails,
        'Ajrasakha Outreach Questions Report',
        `
          <p>Hello,</p>
          <p>Please find attached the <b>Ajrasakha Outreach Questions</b> report.</p>
          <p>Date Range: <b>${startDate}</b> to <b>${endDate}</b></p>
          <br />
          <p>Regards,<br/>Ajrasakha System</p>
        `,
        excelBuffer,
        'out_reach_questions.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );

      return {
        success: true,
        message: 'Outreach questions report sent via email',
      };
    } catch (error) {
      console.error('Error in sendOutReachQuestionsMail:', error);
      throw error;
    }
  }

  // OLD CSV IMPLEMENTATION
  // private convertQuestionsToCSV(
  //   data: IQuestion[],
  //   startDate?: string,
  //   endDate?: string,
  // ): string {
  //   if (!data.length) return '';

  //   const reportHeader = [
  //     'Out Reach Data Report',
  //     `Date Range: ${this.formatDate(startDate)} - ${this.formatDate(endDate)}`,
  //     '', // empty line
  //   ].join('\n');

  //   const headers = [
  //     'Question',
  //     'Status',
  //     'Priority',
  //     // 'Is Auto Allocate',
  //     'Source',
  //     'State',
  //     'District',
  //     'Crop',
  //     'Season',
  //     'Domain',
  //     // 'Total Answers',
  //     // 'AI Initial Answer',
  //     'Text',
  //     // 'Closed At',
  //     'Created At',
  //     // 'Updated At',
  //   ];

  //   const rows = data.map(q => [
  //     this.escape(q.question),
  //     q.status,
  //     q.priority,
  //     // q.isAutoAllocate,
  //     q.source,
  //     q.details?.state,
  //     q.details?.district,
  //     q.details?.crop,
  //     q.details?.season,
  //     q.details?.domain,
  //     // q.totalAnswersCount,
  //     // this.escape(q.aiInitialAnswer),
  //     this.escape(q.text),
  //     // q.closedAt ? this.formatDate(q.closedAt) : '',
  //     q.createdAt ? this.formatDate(q.createdAt) : '',
  //     // q.updatedAt ? this.formatDate(q.updatedAt) : '',
  //   ]);

  //   return [
  //     reportHeader,
  //     headers.join(','),
  //     ...rows.map(r => r.join(',')),
  //   ].join('\n');
  // }

  // NEW EXCEL IMPLEMENTATION
  private async convertQuestionsToExcel(
    data: IQuestion[],
    startDate?: string,
    endDate?: string,
  ): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Outreach Questions');

    // Add title and date range at the top
    sheet.mergeCells('A1:K1');
    const titleCell = sheet.getCell('A1');
    titleCell.value = 'Out Reach Data Report';
    titleCell.font = {bold: true, size: 14};
    titleCell.alignment = {horizontal: 'center', vertical: 'middle'};

    sheet.mergeCells('A2:K2');
    const dateRangeCell = sheet.getCell('A2');
    dateRangeCell.value = `Date Range: ${this.formatDate(startDate)} - ${this.formatDate(endDate)}`;
    dateRangeCell.font = {bold: true, size: 11};
    dateRangeCell.alignment = {horizontal: 'center', vertical: 'middle'};

    // Add empty row
    sheet.addRow([]);

    // Manually add header row (row 4)
    const headerRow = sheet.addRow([
      'Question',
      'Status',
      'Priority',
      'Source',
      'State',
      'District',
      'Crop',
      'Season',
      'Domain',
      'Text',
      'Created At',
    ]);

    // Style the header row
    headerRow.font = {bold: true};
    headerRow.alignment = {horizontal: 'center', vertical: 'middle'};
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: {argb: 'FFD3D3D3'},
    };

    // Set column widths
    sheet.getColumn(1).width = 50; // Question
    sheet.getColumn(2).width = 15; // Status
    sheet.getColumn(3).width = 15; // Priority
    sheet.getColumn(4).width = 15; // Source
    sheet.getColumn(5).width = 20; // State
    sheet.getColumn(6).width = 20; // District
    sheet.getColumn(7).width = 20; // Crop
    sheet.getColumn(8).width = 15; // Season
    sheet.getColumn(9).width = 25; // Domain
    sheet.getColumn(10).width = 50; // Text
    sheet.getColumn(11).width = 22; // Created At

    // Add data rows
    data.forEach(q => {
      const row = sheet.addRow([
        q.question || '',
        q.status || '',
        q.priority || '',
        q.source || '',
        q.details?.state || '',
        q.details?.district || '',
        q.details?.crop || '',
        q.details?.season || '',
        q.details?.domain || '',
        q.text || '',
        q.createdAt ? this.formatDate(q.createdAt) : '',
      ]);

      // Enable text wrapping for long content
      row.getCell(1).alignment = {wrapText: true, vertical: 'top'}; // Question
      row.getCell(10).alignment = {wrapText: true, vertical: 'top'}; // Text
    });

    // Generate buffer
    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  private formatDate(date: Date | string): string {
    return new Date(date).toISOString().split('T')[0]; // YYYY-MM-DD
  }
  private escape(value: any): string {
    if (value === null || value === undefined) return '';
    return `"${String(value).replace(/"/g, '""')}"`;
  }

  /**
   * Modification/rejection-reasons report, streamed end to end: rows are read from a
   * Mongo aggregation cursor and each one is committed straight into an .xlsx zip
   * that is piped to `outputStream`. No row cap and no full result set in memory.
   * Returns false (having written nothing) when there are no rows.
   */
  async streamQuestionReport(
    _consecutiveApprovals: number | undefined,
    startDate: Date | undefined,
    endDate: Date | undefined,
    isTrainingUser: boolean | undefined,
    isAdmin: boolean | undefined,
    outputStream: any,
  ): Promise<boolean> {
    const cursor = await this.answerRepo.streamQuestionReasons(
      startDate,
      endDate,
      isTrainingUser,
      isAdmin,
    );

    try {
      // Peek before writing a byte, so the caller can still reply "no data" as JSON.
      if (!(await cursor.hasNext())) return false;

      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: outputStream,
        useStyles: true,
        useSharedStrings: false,
      });
      const sheet = workbook.addWorksheet('Question Reasons');

      sheet.columns = [
        {header: 'Created At', key: 'createdAt', width: 22},
        {header: 'Question', key: 'question', width: 50},
        {header: 'Reason For Modification', key: 'mod', width: 50},
        {header: 'Reason For Rejection', key: 'rej', width: 50},
      ];
      sheet.getRow(1).commit();

      let rowCount = 0;
      for await (const item of cursor) {
        if (isStreamClosed(outputStream)) return true; // client disconnected

        const modList = (item.reasonForModification || []).filter(Boolean);
        const rejList = (item.reasonForRejection || []).filter(Boolean);
        if (!modList.length && !rejList.length) continue;

        const row = sheet.addRow({
          createdAt: item.createdAt,
          question: item.question,
          mod: modList.map((r, i) => `${i + 1}) ${r}`).join('\n'),
          rej: rejList.map((r, i) => `${i + 1}) ${r}`).join('\n'),
        });
        row.getCell('mod').alignment = {wrapText: true};
        row.getCell('rej').alignment = {wrapText: true};
        row.commit();

        if (++rowCount % 500 === 0) await waitForDrain(outputStream);
      }

      sheet.commit();
      await workbook.commit();
      return true;
    } finally {
      await cursor.close().catch(() => undefined);
    }
  }

  /**
   * TAT (turnaround-time) lifecycle report → Excel buffer.
   *
   * One row per question created in [startDate, endDate]: the author, each reviewer and
   * the moderator, with the time each took, plus the question's total lifecycle time.
   * Ports scripts/timebound-question-cycle-report.js. Timings come from the submission
   * history work-log; timestamps are written in IST. Returns null when nothing matched.
   */
  async streamTatReport(
    startDate: Date,
    endDate: Date,
    outputStream: any,
    opts: {
      sources?: string[];
      statuses?: string[];
      maxReviewers?: number;
    } = {},
  ): Promise<boolean> {
    const {sources, statuses, maxReviewers: maxReviewersArg = 0} = opts;

    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

    const asDate = (v: any): Date | null => (v ? new Date(v) : null);
    const asIST = (v: any): Date | null => {
      const d = asDate(v);
      return d && !Number.isNaN(d.getTime())
        ? new Date(d.getTime() + IST_OFFSET_MS)
        : null;
    };
    const istLabel = (d: Date): string =>
      `${new Date(d.getTime() + IST_OFFSET_MS)
        .toISOString()
        .slice(0, 19)
        .replace('T', ' ')} IST`;
    const hoursBetween = (start: any, end: any): number | null => {
      const a = asDate(start);
      const b = asDate(end);
      if (!a || !b || Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()))
        return null;
      return (b.getTime() - a.getTime()) / 36e5;
    };
    const humanDuration = (hours: number | null): string => {
      if (hours === null) return '';
      const totalMin = Math.round(hours * 60);
      const d = Math.floor(totalMin / 1440);
      const h = Math.floor((totalMin % 1440) / 60);
      const m = totalMin % 60;
      return [d && `${d}d`, h && `${h}h`, `${m}m`].filter(Boolean).join(' ');
    };
    const initialStatus = (q: any): string => {
      if (q.referenceQuestionId) return 'Duplicate';
      if (q.tag === 'static_dynamic') return 'Static Dynamic';
      if (q.tag === 'dynamic') return 'Dynamic';
      return 'Unique';
    };
    const idStr = (v: any): string => (v ? v.toString() : '');
    const reviewAction = (entry: any): string => {
      if (entry.approvedAnswer) return 'approved';
      if (entry.modifiedAnswer) return 'modified';
      if (entry.rejectedAnswer) return 'rejected';
      return entry.status ?? '';
    };

    const docs = await this.questionRepo.findQuestionsForTatReport(
      startDate,
      endDate,
      sources,
      statuses,
    );
    if (!docs.length) return false;

    const qIds = docs
      .map(q => idStr(q._id))
      .filter((id): id is string => Boolean(id));
    const subs = await this.questionSubmissionRepo.getByQuestionIds(
      qIds,
      undefined,
      {
        questionId: 1,
        lastRespondedBy: 1,
        queue: 1,
        history: 1,
      } as any,
    );
    const subByQ = new Map(subs.map(s => [idStr(s.questionId), s]));

    const userIds = new Set<string>();
    const collect = (v: any) => {
      const s = idStr(v);
      if (s) userIds.add(s);
    };
    for (const q of docs) {
      collect(q.userId);
      collect((q as any).moderatorId);
      collect((q as any).gateKeeperId);
      collect((q as any).auditorId);
      const s = subByQ.get(idStr(q._id)) as any;
      if (s) {
        collect(s.lastRespondedBy);
        (s.queue ?? []).forEach(collect);
        (s.history ?? []).forEach((h: any) => collect(h.updatedBy));
      }
    }
    const users = userIds.size
      ? await this.userRepo.getUsersByIds([...userIds], undefined, {
          firstName: 1,
          lastName: 1,
          email: 1,
        } as any)
      : [];
    const userById = new Map(users.map(u => [idStr(u._id), u]));
    const nameOf = (v: any): string => {
      const u = userById.get(idStr(v)) as any;
      if (!u) return '';
      return `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email || '';
    };

    let observedMax = 3;
    for (let i = 0; i < docs.length; i++) {
      const q = docs[i];
      const history = ((subByQ.get(idStr(q._id)) as any)?.history ?? []) as any[];
      const chainLen = Math.max(0, history.length - 1);
      if (chainLen > observedMax) {
        observedMax = chainLen;
      }
    }

    const maxReviewers =
      maxReviewersArg > 0 ? Math.min(maxReviewersArg, observedMax) : observedMax;

    const totals: number[] = [];
    const authorTimes: number[] = [];
    const reviewerTimes: number[] = [];
    const moderatorTimes: number[] = [];
    const handlingTimes: number[] = [];

    for (let i = 0; i < docs.length; i++) {
      const q = docs[i] as any;
      const history = ((subByQ.get(idStr(q._id)) as any)?.history ?? []) as any[];
      const authorEntry = history[0] ?? null;
      const chain = history.slice(1);

      const authorStart = q.firstAllocationAt ?? null;
      const authorEnd = authorEntry?.createdAt ?? null;
      const authorHours = hoursBetween(authorStart, authorEnd);

      const modStart = q.moderatorAssignedAt ?? null;
      const closedAt = q.closedAt ?? null;
      const modHours = hoursBetween(modStart, closedAt);

      const totalHours = hoursBetween(q.createdAt, closedAt);
      totals.push(totalHours as any);

      const handledParts = [
        authorHours,
        ...chain.map((r: any) => hoursBetween(r.createdAt, r.updatedAt)),
        modHours,
      ].filter((h): h is number => h !== null);
      const handledHours = handledParts.length
        ? handledParts.reduce((a, b) => a + b, 0)
        : null;

      if (authorHours !== null) authorTimes.push(authorHours);
      if (modHours !== null) moderatorTimes.push(modHours);
      if (handledHours !== null) handlingTimes.push(handledHours);
      chain.forEach((r: any) => {
        const h = hoursBetween(r.createdAt, r.updatedAt);
        if (h !== null) reviewerTimes.push(h);
      });
    }

    const workbook = new (ExcelJS as any).stream.xlsx.WorkbookWriter({
      stream: outputStream,
      useSharedStrings: false,
    });
    const ws = workbook.addWorksheet('Question Lifecycle');

    const headers: string[] = [
      'Question ID',
      'Question',
      'Source',
      'Initial Status',
      'Status',
      'Created At (IST)',
      'Closed At (IST)',
      'Answer Author',
      'Author Assigned At (IST)',
      'Author Completed At (IST)',
      'Author Time',
    ];

    for (let n = 0; n < maxReviewers; n++) {
      const label = `Reviewer ${n + 1}`;
      headers.push(
        label,
        `${label} Action`,
        `${label} Assigned At (IST)`,
        `${label} Completed At (IST)`,
        `${label} Time`,
      );
    }

    headers.push(
      'Moderator',
      'Moderator Assigned At (IST)',
      'Moderator Completed At (IST)',
      'Moderator Time',
      'Total Time Taken',
      'Author + Reviewers + Moderator Time',
    );

    ws.columns = headers.map(h => ({
      key: h,
      width: /Question$/.test(h)
        ? 60
        : /At \(IST\)$/.test(h)
          ? 22
          : Math.min(Math.max(h.length + 4, 12), 28),
    }));

    const mean = (xs: number[]): number | null =>
      xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

    const titleRow = ws.addRow([
      `AVERAGE TIME TAKEN — ${docs.length} question(s), ${istLabel(startDate).slice(
        0,
        10,
      )} → ${istLabel(endDate).slice(0, 10)} IST`,
    ]);
    titleRow.font = {bold: true, size: 12};
    titleRow.commit();

    const avgLabelRow = ws.addRow([
      'Author',
      'Reviewer (per review)',
      'Moderator',
      'Author + Reviewers + Moderator',
      'Total Time Taken (created→closed)',
    ]);
    avgLabelRow.font = {bold: true};
    avgLabelRow.eachCell(c => {
      c.fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: 'FFF3E7D3'}};
    });
    avgLabelRow.commit();

    const avgValueRow = ws.addRow([
      humanDuration(mean(authorTimes)),
      humanDuration(mean(reviewerTimes)),
      humanDuration(mean(moderatorTimes)),
      humanDuration(mean(handlingTimes)),
      humanDuration(mean(totals.filter(t => t !== null))),
    ]);
    avgValueRow.eachCell(c => {
      c.alignment = {horizontal: 'left'};
      c.numFmt = '@';
    });
    avgValueRow.commit();

    ws.addRow([]).commit();

    const headerRow = ws.addRow(headers);
    headerRow.font = {bold: true};
    headerRow.eachCell(c => {
      c.fill = {type: 'pattern', pattern: 'solid', fgColor: {argb: 'FFE4F6EA'}};
    });
    headerRow.commit();

    headers.forEach((h, i) => {
      if (!/At \(IST\)$/.test(h)) return;
      ws.getColumn(i + 1).numFmt = 'yyyy-mm-dd hh:mm';
    });

    const ROW_BATCH_SIZE = 1000;
    for (let batchStart = 0; batchStart < docs.length; batchStart += ROW_BATCH_SIZE) {
      const batchDocs = docs.slice(batchStart, batchStart + ROW_BATCH_SIZE);
      const batchQIds = batchDocs
        .map(q => idStr(q._id))
        .filter((id): id is string => Boolean(id));

      const batchSubs = await this.questionSubmissionRepo.getByQuestionIds(
        batchQIds,
        undefined,
        {
          questionId: 1,
          lastRespondedBy: 1,
          queue: 1,
          history: 1,
        } as any,
      );
      const batchSubByQ = new Map(batchSubs.map(s => [idStr(s.questionId), s]));

      const batchUserIds = new Set<string>();
      const batchCollect = (v: any) => {
        const s = idStr(v);
        if (s) batchUserIds.add(s);
      };
      for (const q of batchDocs) {
        batchCollect(q.userId);
        batchCollect((q as any).moderatorId);
        batchCollect((q as any).gateKeeperId);
        batchCollect((q as any).auditorId);
        const s = batchSubByQ.get(idStr(q._id)) as any;
        if (s) {
          batchCollect(s.lastRespondedBy);
          (s.queue ?? []).forEach(batchCollect);
          (s.history ?? []).forEach((h: any) => batchCollect(h.updatedBy));
        }
      }

      const batchUsers = batchUserIds.size
        ? await this.userRepo.getUsersByIds([...batchUserIds], undefined, {
            firstName: 1,
            lastName: 1,
            email: 1,
          } as any)
        : [];
      const batchUserById = new Map(batchUsers.map(u => [idStr(u._id), u]));
      const batchNameOf = (v: any): string => {
        const u = batchUserById.get(idStr(v)) as any;
        if (!u) return '';
        return `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email || '';
      };

      for (let i = 0; i < batchDocs.length; i++) {
        const q = batchDocs[i] as any;
        const history = ((batchSubByQ.get(idStr(q._id)) as any)?.history ?? []) as any[];
        const authorEntry = history[0] ?? null;
        const chain = history.slice(1);

        const authorStart = q.firstAllocationAt ?? null;
        const authorEnd = authorEntry?.createdAt ?? null;
        const authorHours = hoursBetween(authorStart, authorEnd);

        const reviewerBlock: Record<string, any> = {};
        for (let n = 0; n < maxReviewers; n++) {
          const r = chain[n];
          const h = r ? hoursBetween(r.createdAt, r.updatedAt) : null;
          const label = `Reviewer ${n + 1}`;
          reviewerBlock[label] = r ? batchNameOf(r.updatedBy) : '';
          reviewerBlock[`${label} Action`] = r ? reviewAction(r) : '';
          reviewerBlock[`${label} Assigned At (IST)`] = asIST(r?.createdAt);
          reviewerBlock[`${label} Completed At (IST)`] = asIST(r?.updatedAt);
          reviewerBlock[`${label} Time`] = humanDuration(h);
        }

        const modStart = q.moderatorAssignedAt ?? null;
        const closedAt = q.closedAt ?? null;
        const modHours = hoursBetween(modStart, closedAt);

        const totalHours = hoursBetween(q.createdAt, closedAt);

        const handledParts = [
          authorHours,
          ...chain.map((r: any) => hoursBetween(r.createdAt, r.updatedAt)),
          modHours,
        ].filter((h): h is number => h !== null);
        const handledHours = handledParts.length
          ? handledParts.reduce((a, b) => a + b, 0)
          : null;

        const row = ws.addRow({
          'Question ID': idStr(q._id),
          Question: q.question ?? '',
          Source: q.source ?? '',
          'Initial Status': initialStatus(q),
          Status: q.status ?? '',
          'Created At (IST)': asIST(q.createdAt),
          'Closed At (IST)': asIST(closedAt),

          'Answer Author': batchNameOf(authorEntry?.updatedBy),
          'Author Assigned At (IST)': asIST(authorStart),
          'Author Completed At (IST)': asIST(authorEnd),
          'Author Time': humanDuration(authorHours),

          ...reviewerBlock,

          Moderator: batchNameOf(q.moderatorId),
          'Moderator Assigned At (IST)': asIST(modStart),
          'Moderator Completed At (IST)': asIST(closedAt),
          'Moderator Time': humanDuration(modHours),

          'Total Time Taken': humanDuration(totalHours),
          'Author + Reviewers + Moderator Time': humanDuration(handledHours),
        });
        row.commit();
      }
    }

    await ws.commit();
    await workbook.commit();
    return true;
  }

  async generateTatReport(
    startDate: Date,
    endDate: Date,
    opts: {
      sources?: string[];
      statuses?: string[];
      maxReviewers?: number;
    } = {},
  ): Promise<ArrayBuffer | null> {
    const {PassThrough} = await import('stream');
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    stream.on('data', chunk => chunks.push(Buffer.from(chunk)));

    const streamPromise = this.streamTatReport(startDate, endDate, stream, opts);
    const hasData = await streamPromise;
    if (!hasData) return null;

    const buf = Buffer.concat(chunks);
    return buf.buffer.slice(
      buf.byteOffset,
      buf.byteOffset + buf.byteLength,
    ) as ArrayBuffer;
  }

  async generateOverallQuestionReport(
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<ArrayBuffer | null> {
    return this._withTransaction(async session => {
      // Get monthly statistics from the repository
      const stats = await this.questionRepo.getMonthlyQuestionStats(
        startDate,
        endDate,
        isTrainingUser,
        isAdmin,
        session,
      );

      // Check if there's any data
      if (!stats || stats.length === 0) {
        return null;
      }

      // Create Excel workbook
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Overall Questions Report');

      // Define columns matching the template
      sheet.columns = [
        {header: 'Year', key: 'year', width: 12},
        {header: 'Month', key: 'month', width: 15},
        {header: 'Total No. of Q', key: 'totalQuestions', width: 18},
        {header: 'Modified Answ', key: 'modifiedAnswers', width: 18},
        {header: 'Rejected Answ', key: 'rejectedAnswers', width: 18},
        {header: 'Total (Modified + Rejected)', key: 'total', width: 28},
      ];

      // Add data rows
      stats.forEach(stat => {
        sheet.addRow({
          year: stat.year,
          month: stat.month,
          totalQuestions: stat.totalQuestions,
          modifiedAnswers: stat.modifiedAnswers,
          rejectedAnswers: stat.rejectedAnswers,
          total: stat.modifiedAnswers + stat.rejectedAnswers,
        });
      });

      // Style the header row
      const headerRow = sheet.getRow(1);
      headerRow.font = {bold: true};
      headerRow.alignment = {horizontal: 'center', vertical: 'middle'};

      // Generate buffer
      const buffer = await workbook.xlsx.writeBuffer();
      return buffer as ArrayBuffer;
    });
  }

  /**
   * Custom (filtered) question report, streamed end to end. Matching questions are
   * read from Mongo cursors in batches of 500; each batch's submissions, final
   * answers and user names are fetched, its rows are committed into an .xlsx zip
   * piped to `outputStream`, and the batch is dropped. There is no row cap: every
   * matching question is exported unless an explicit total / per-approver count is
   * given. Returns false (having written nothing) when nothing matches.
   *
   * Deliberately not run inside a transaction: a long-lived cursor would outlive
   * Mongo's 60s transaction limit on large exports.
   */
  async streamStateCropQuestionReport(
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
      startDate?: string;
      endDate?: string;
      /** Approvers to filter/sample by. Each entry is "userId" or "userId:count"
       *  (an explicit per-user question count). */
      allUsers?: string;
      /** Optional total questions to sample (no upper limit; omitted = all). Approvers
       *  without an explicit count share it equally; shortfalls redistribute. */
      totalCount?: string;
    },
    outputStream: any,
  ): Promise<boolean> {
    // Build filter query
    const query: any = {};
    if (filters.state && filters.state !== 'all') {
      // Handle comma-separated multiple states (single = exact match, many = $in).
      const states = filters.state
        .split(',')
        .map(s => s.trim())
        .filter(s => s);
      if (states.length === 1) {
        query['details.state'] = states[0];
      } else if (states.length > 1) {
        query['details.state'] = {$in: states};
      }
    }
    if (filters.crop && filters.crop !== 'all') {
      query['details.crop'] = filters.crop;
    }
    if (filters.normalised_crop && filters.normalised_crop !== 'all') {
      // Handle comma-separated multiple crops
      const crops = filters.normalised_crop
        .split(',')
        .map(c => c.trim())
        .filter(c => c);
      if (crops.length === 0) {
        // No valid crops, skip filter
      } else if (crops.length === 1) {
        // Single crop - use regex match
        if (crops[0] === '__NOT_SET__') {
          query.$or = [
            {'details.normalised_crop': {$exists: false}},
            {'details.normalised_crop': null},
            {'details.normalised_crop': ''},
          ];
        } else {
          query['details.normalised_crop'] = {
            $regex: `^${crops[0]}$`,
            $options: 'i',
          };
        }
      } else {
        // Multiple crops - use $in with regex for each
        query['details.normalised_crop'] = {
          $in: crops.map(crop => new RegExp(`^${crop}$`, 'i')),
        };
      }
    }
    if (filters.season && filters.season !== 'all') {
      const seasons = filters.season
        .split(',')
        .map(s => s.trim())
        .filter(s => s);
      if (seasons.length === 1) {
        query['details.season'] = seasons[0];
      } else if (seasons.length > 1) {
        query['details.season'] = {$in: seasons};
      }
    }
    if (filters.domain && filters.domain !== 'all') {
      const domains = filters.domain
        .split(',')
        .map(s => s.trim())
        .filter(s => s);
      if (domains.length === 1) {
        query['details.domain'] = domains[0];
      } else if (domains.length > 1) {
        query['details.domain'] = {$in: domains};
      }
    }
    // Status supports multiple comma-separated values. `all-closed` expands to its
    // constituent closed statuses; `pae_closed` (closed + pae_review) keeps its special
    // meaning only when selected on its own.
    const CLOSED_STATUS_TOKENS = new Set([
      'closed',
      'pae_closed',
      'dynamic_closed',
      'duplicate_closed',
      'all-closed',
    ]);
    const selectedStatusTokens =
      filters.status && filters.status !== 'all'
        ? filters.status
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        : [];
    // A closed-type report (dates use closedAt, includes answer details)
    // only when EVERY selected status is a closed type.
    const isClosedStatus =
      selectedStatusTokens.length > 0 &&
      selectedStatusTokens.every(s => CLOSED_STATUS_TOKENS.has(s));

    if (
      selectedStatusTokens.length === 1 &&
      selectedStatusTokens[0] === 'pae_closed'
    ) {
      query.status = 'closed';
      query.pae_review = true;
    } else if (selectedStatusTokens.length > 0) {
      const expanded = new Set<string>();
      for (const s of selectedStatusTokens) {
        if (s === 'all-closed') {
          expanded.add('closed');
          expanded.add('duplicate_closed');
          expanded.add('dynamic_closed');
        } else if (s === 'pae_closed') {
          expanded.add('closed');
        } else {
          expanded.add(s);
        }
      }
      const list = [...expanded];
      query.status = list.length === 1 ? list[0] : {$in: list};
    }
    if (filters.source && filters.source !== 'all') {
      const sources = filters.source
        .split(',')
        .map(s => s.trim())
        .filter(s => s);
      if (sources.length === 1) {
        query.source = sources[0];
      } else if (sources.length > 1) {
        query.source = {$in: sources};
      }
    }
    if (filters.hiddenQuestions === 'true') {
      query.isHidden = {$eq: true};
    }
    if (filters.startDate || filters.endDate) {
      // For closed statuses, filter using closedAt.
      // Date boundaries are based on IST:
      // 00:00 IST = previous day 18:30 UTC
      const dateField = isClosedStatus ? 'closedAt' : 'createdAt';

      query[dateField] = {};

      if (filters.startDate) {
        const [year, month, day] = filters.startDate.split('-').map(Number);

        const startUTC = new Date(
          Date.UTC(year, month - 1, day, 0, 0, 0, 0) -
            (5 * 60 + 30) * 60 * 1000,
        );

        query[dateField].$gte = startUTC;
      }

      if (filters.endDate) {
        const [year, month, day] = filters.endDate.split('-').map(Number);

        const endUTC = new Date(
          Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) -
            (5 * 60 + 30) * 60 * 1000,
        );

        query[dateField].$lt = endUTC;
      }
    }

    // `allUsers` entries are "userId" or "userId:count" (an explicit per-user count).
    const parsedApprovers =
      filters.allUsers && filters.allUsers !== 'all'
        ? filters.allUsers
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
            .map(entry => {
              const [rawId, rawCount] = entry.split(':');
              const id = (rawId ?? '').trim();
              const n = Number((rawCount ?? '').trim());
              return {
                id,
                count: Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined,
              };
            })
            .filter(u => u.id)
        : [];
    const approverIds = parsedApprovers.map(u => u.id);
    const explicitCounts = new Map<string, number>(
      parsedApprovers
        .filter(u => u.count !== undefined)
        .map(u => [u.id, u.count as number]),
    );
    const filterByAllUsers = approverIds.length > 0;
    // Answer / Sources / All Users details only exist on a closed question's final
    // answer, so they are included for closed reports or when filtering by approvers.
    const includeAnswerDetails = isClosedStatus || filterByAllUsers;
    // Optional total to sample. No upper cap: when it is not given, every matching
    // question is exported.
    const requestedTotal =
      Number(filters.totalCount) > 0
        ? Math.floor(Number(filters.totalCount))
        : undefined;

    // The report is the union of these Mongo filters. Only question ids are ever
    // held in memory; the question rows themselves are streamed per segment.
    const segments: any[] = [];

    if (filterByAllUsers) {
      // Each approver's candidate filter (date/status-filtered) and how many match.
      const userFilter = new Map<string, any>();
      const availableByUser = new Map<string, number>();
      for (const uid of approverIds) {
        const approvedIds =
          await this.answerRepo.getFinalAnswerQuestionIdsByApprover([uid]);
        if (!approvedIds.length) {
          availableByUser.set(uid, 0);
          continue;
        }
        const f = {
          ...query,
          _id: {$in: approvedIds.map((id: string) => new ObjectId(id))},
        };
        userFilter.set(uid, f);
        availableByUser.set(
          uid,
          await this.questionRepo.countQuestionsByFilters(f),
        );
      }

      // Decide how many to take from each approver.
      const alloc = new Map<string, number>(approverIds.map(id => [id, 0]));
      let used = 0;
      // 1) Honour explicit per-user counts (capped by what's available).
      for (const uid of approverIds) {
        if (explicitCounts.has(uid)) {
          const take = Math.min(
            explicitCounts.get(uid) as number,
            availableByUser.get(uid) ?? 0,
          );
          alloc.set(uid, take);
          used += take;
        }
      }
      if (requestedTotal === undefined) {
        // 2a) No total requested: approvers without an explicit count contribute
        //     every question they have.
        for (const uid of approverIds) {
          if (!explicitCounts.has(uid)) {
            alloc.set(uid, availableByUser.get(uid) ?? 0);
          }
        }
      } else {
        // 2b) Spread the remaining total round-robin, preferring approvers WITHOUT
        //     an explicit count; overflow spills to anyone with spare questions.
        let remaining = Math.max(0, requestedTotal - used);
        while (remaining > 0) {
          const withoutExplicit = approverIds.filter(
            id =>
              !explicitCounts.has(id) &&
              (alloc.get(id) ?? 0) < (availableByUser.get(id) ?? 0),
          );
          const pool =
            withoutExplicit.length > 0
              ? withoutExplicit
              : approverIds.filter(
                  id => (alloc.get(id) ?? 0) < (availableByUser.get(id) ?? 0),
                );
          if (pool.length === 0) break;
          for (const uid of pool) {
            if (remaining <= 0) break;
            alloc.set(uid, (alloc.get(uid) ?? 0) + 1);
            remaining--;
          }
        }
      }

      // 3) Whole pool → stream the filter as is; partial → random sample of ids.
      for (const uid of approverIds) {
        const take = alloc.get(uid) ?? 0;
        const f = userFilter.get(uid);
        if (!f || take <= 0) continue;
        if (take >= (availableByUser.get(uid) ?? 0)) {
          segments.push(f);
        } else {
          const ids = await this.questionRepo.sampleQuestionIdsByFilters(
            f,
            take,
          );
          segments.push({_id: {$in: ids}});
        }
      }
    } else if (includeAnswerDetails && requestedTotal !== undefined) {
      // Closed report with an explicit total: random sample of that size.
      const ids = await this.questionRepo.sampleQuestionIdsByFilters(
        query,
        requestedTotal,
      );
      segments.push({_id: {$in: ids}});
    } else {
      segments.push(query);
    }

    // Header-defining facts (row count, Author/Level column count, Closed At
    // column), computed inside Mongo before any byte is written.
    let totalRows = 0;
    let maxHistoryLength = 0;
    let hasClosedAt = false;
    for (const seg of segments) {
      const shape = await this.questionRepo.getFilteredReportShape(seg);
      totalRows += shape.count;
      maxHistoryLength = Math.max(maxHistoryLength, shape.maxHistoryLength);
      hasClosedAt = hasClosedAt || shape.hasClosedAt;
    }

    if (totalRows === 0) {
      console.log('No questions found for given filters');
      return false;
    }

    // Mongo stores UTC; the team reads IST (UTC+5:30). Excel date cells carry no
    // timezone, so shift the instant by +5:30 and the cell reads as IST.
    const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
    const asIST = (v: any): Date | null => {
      const d = v ? new Date(v) : null;
      return d && !Number.isNaN(d.getTime())
        ? new Date(d.getTime() + IST_OFFSET_MS)
        : null;
    };
    // Include a Closed At column whenever any question actually has a closedAt
    // (not only for closed-status reports).
    const showClosedAt = isClosedStatus || hasClosedAt;

    // Streaming workbook: committed rows are zipped and flushed to the response.
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: outputStream,
      useStyles: true,
      useSharedStrings: false,
    });
    const sheet = workbook.addWorksheet('Questions');

    // Define columns - add Answer column for closed status
    const columns: {header: string; key: string; width: number}[] = [
      {header: 'Question ID', key: 'questionId', width: 26},
      {header: 'Created At (IST)', key: 'createdAt', width: 22},
      {header: 'Question', key: 'question', width: 60},
      {header: 'State', key: 'state', width: 20},
      {header: 'District', key: 'district', width: 20},
      {header: 'Crop', key: 'crop', width: 20},
      {header: 'Season', key: 'season', width: 20},
      {header: 'Domain', key: 'domain', width: 25},
      {header: 'Status', key: 'status', width: 15},
      {header: 'Priority', key: 'priority', width: 15},
      {header: 'Source', key: 'source', width: 15},
    ];

    // Add Author and Level columns based on max history length
    for (let level = 0; level < maxHistoryLength; level++) {
      const header = level === 0 ? 'Author' : `Level ${level}`;
      columns.push({header, key: `expert_${level}`, width: 25});
    }

    if (showClosedAt) {
      columns.push({
        header: 'Closed At (IST)',
        key: 'closedAt',
        width: 22,
      });
    }

    // Add Answer / Sources / Moderator columns for closed questions.
    if (includeAnswerDetails) {
      columns.push({header: 'Answer', key: 'answer', width: 80});
      columns.push({header: 'Sources', key: 'sources', width: 50});
      columns.push({header: 'AllUsers', key: 'allUsers', width: 25});
    }

    sheet.columns = columns;
    // IST-formatted date cells (the values are already shifted +5:30 above).
    sheet.getColumn('createdAt').numFmt = 'yyyy-mm-dd hh:mm';
    if (showClosedAt) {
      sheet.getColumn('closedAt').numFmt = 'yyyy-mm-dd hh:mm';
    }
    if (includeAnswerDetails) {
      sheet.getColumn('sources').alignment = {
        wrapText: true,
        vertical: 'top',
      };
    }

    // Style and flush the header row before any data row.
    const headerRow = sheet.getRow(1);
    headerRow.font = {bold: true};
    headerRow.alignment = {horizontal: 'center', vertical: 'middle'};
    headerRow.commit();

    // User id → display name, filled lazily per batch (bounded by #users, not #rows).
    const nameCache = new Map<string, string>();
    const resolveNames = async (ids: string[]) => {
      const missing = [...new Set(ids)].filter(id => id && !nameCache.has(id));
      if (!missing.length) return;
      const names = await resolveExpertNames(this.userRepo, missing);
      for (const id of missing) nameCache.set(id, names.get(id) ?? '');
    };

    const writeBatch = async (batch: IQuestion[]) => {
      const ids = batch.map(q => q._id.toString());

      // Expert chain per question, from the submission history work-log.
      const subs = await this.questionSubmissionRepo.getByQuestionIds(
        ids,
        undefined,
        {questionId: 1, 'history.updatedBy': 1} as any,
      );
      const expertsByQ = new Map<string, string[]>();
      const idsToResolve: string[] = [];
      for (const sub of subs) {
        const experts = (sub.history ?? []).map(
          h => h?.updatedBy?.toString() ?? '',
        );
        expertsByQ.set(sub.questionId.toString(), experts);
        idsToResolve.push(...experts);
      }

      // Final answer (text + sources + approving moderator) for this batch only.
      const answersByQ = new Map<string, any>();
      if (includeAnswerDetails) {
        const answers = await this.answerRepo.getFinalAnswersByQuestionIds(
          ids,
          undefined,
          {questionId: 1, answer: 1, sources: 1, approvedBy: 1},
        );
        for (const a of answers) {
          if (!a.questionId) continue;
          answersByQ.set(a.questionId.toString(), a);
          const approver = a.approvedBy?.toString();
          if (approver) idsToResolve.push(approver);
        }
      }

      await resolveNames(idsToResolve);

      for (const q of batch) {
        const qId = q._id.toString();
        const rowData: any = {
          questionId: qId,
          createdAt: asIST(q.createdAt),
          question: q.question,
          state: q.details?.state,
          district: q.details?.district,
          crop: q.details?.crop,
          season: q.details?.season,
          domain: q.details?.domain,
          status: q.status,
          priority: q.priority,
          source: q.source,
        };

        // Expert columns for each level (unknown user → raw id, as before).
        const experts = expertsByQ.get(qId) || [];
        for (let level = 0; level < maxHistoryLength; level++) {
          const expertId = experts[level];
          rowData[`expert_${level}`] = expertId
            ? nameCache.get(expertId) || expertId
            : '';
        }

        if (showClosedAt) {
          rowData.closedAt = asIST(q.closedAt);
        }

        if (includeAnswerDetails) {
          const answer = answersByQ.get(qId);
          const approver = answer?.approvedBy?.toString();
          rowData.answer = answer?.answer || '';
          rowData.sources = formatAnswerSources(answer?.sources);
          rowData.allUsers = approver ? (nameCache.get(approver) ?? '') : '';
        }

        sheet.addRow(rowData).commit();
      }

      await waitForDrain(outputStream);
    };

    const projection = {
      _id: 1,
      createdAt: 1,
      question: 1,
      details: 1,
      status: 1,
      priority: 1,
      source: 1,
      closedAt: 1,
    };
    const BATCH_SIZE = 500;

    for (const seg of segments) {
      const cursor = await this.questionRepo.streamQuestionsByFilters(
        seg,
        projection,
        BATCH_SIZE,
      );
      try {
        let batch: IQuestion[] = [];
        for await (const q of cursor) {
          if (isStreamClosed(outputStream)) return true; // client disconnected
          batch.push(q);
          if (batch.length >= BATCH_SIZE) {
            await writeBatch(batch);
            batch = [];
          }
        }
        if (batch.length && !isStreamClosed(outputStream)) {
          await writeBatch(batch);
        }
      } finally {
        await cursor.close().catch(() => undefined);
      }
    }

    if (isStreamClosed(outputStream)) return true;
    sheet.commit();
    await workbook.commit();
    return true;
  }

  async generateDuplicateQuestionReport(
    startDate?: Date,
    endDate?: Date,
    isTrainingUser?: boolean,
    isAdmin?: boolean,
  ): Promise<ArrayBuffer | null> {
    return this._withTransaction(async session => {
      if (!startDate || !endDate) {
        throw new BadRequestError('startDate and endDate are required');
      }

      // Fetch duplicates using the repository
      // const duplicateQuestions = await this.duplicateQuestionRepository.findDuplicatesByDateRange(startDate, endDate, 'AJRASAKHA', session);
      const duplicateQuestions =
        await this.duplicateQuestionRepository.findDuplicatesByDateRange(
          startDate,
          endDate,
          isTrainingUser,
          isAdmin,
          session,
        );

      if (!duplicateQuestions || duplicateQuestions.length === 0) {
        return null;
      }

      // Fetch reference question details for metadata
      // Use a Map to avoid duplicate fetches for the same reference question
      const refDetailsMap = new Map<
        string,
        {
          state: string;
          district: string;
          crop: string | import('#root/shared/interfaces/models.js').ICropRef;
          season: string;
          domain: string[];
        } | null
      >();

      for (const q of duplicateQuestions) {
        const refId = q.referenceQuestionId?.toString();
        if (refId && !refDetailsMap.has(refId)) {
          try {
            const refQuestion = await this.questionRepo.getById(refId, session);
            refDetailsMap.set(refId, refQuestion?.details || null);
          } catch {
            refDetailsMap.set(refId, null);
          }
        }
      }

      // Create Excel workbook
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Similar Questions');

      // Define columns with metadata for both question and reference question
      sheet.columns = [
        {header: 'createdAt', key: 'createdAt', width: 22},
        {header: 'question', key: 'question', width: 60},
        {header: 'q_state', key: 'q_state', width: 18},
        {header: 'q_district', key: 'q_district', width: 20},
        {header: 'q_crop', key: 'q_crop', width: 18},
        {header: 'q_season', key: 'q_season', width: 18},
        {header: 'q_domain', key: 'q_domain', width: 22},
        {header: 'source', key: 'source', width: 15},
        {header: 'similarityScore', key: 'similarityScore', width: 18},
        {header: 'referenceQuestion', key: 'referenceQuestion', width: 60},
        {header: 'referenceSource', key: 'referenceSource', width: 20},
        {header: 'ref_state', key: 'ref_state', width: 18},
        {header: 'ref_district', key: 'ref_district', width: 20},
        {header: 'ref_crop', key: 'ref_crop', width: 18},
        {header: 'ref_season', key: 'ref_season', width: 18},
        {header: 'ref_domain', key: 'ref_domain', width: 22},
      ];

      // Add data rows
      duplicateQuestions.forEach(q => {
        const refId = q.referenceQuestionId?.toString();
        const refDetails = refId ? refDetailsMap.get(refId) : null;

        sheet.addRow({
          createdAt: q.createdAt,
          question: q.question,
          q_state: q.details?.state || '',
          q_district: q.details?.district || '',
          q_crop: q.details?.crop || '',
          q_season: q.details?.season || '',
          q_domain: q.details?.domain || '',
          source: q.source,
          similarityScore: q.similarityScore,
          referenceQuestion: q.referenceQuestion ? q.referenceQuestion : '',
          referenceSource: q.referenceSource || '',
          ref_state: refDetails?.state || '',
          ref_district: refDetails?.district || '',
          ref_crop: refDetails?.crop || '',
          ref_season: refDetails?.season || '',
          ref_domain: refDetails?.domain || '',
        });
      });

      // Style the header row
      const headerRow = sheet.getRow(1);
      headerRow.font = {bold: true};
      headerRow.alignment = {horizontal: 'center', vertical: 'middle'};

      // Generate buffer
      const buffer = await workbook.xlsx.writeBuffer();
      return buffer as ArrayBuffer;
    });
  }
}
