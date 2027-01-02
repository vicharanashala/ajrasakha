import {inject, injectable} from 'inversify';
import {
  Authorized,
  Body,
  CurrentUser,
  Get,
  HttpCode,
  JsonController,
  Post,
} from 'routing-controllers';
import {OpenAPI} from 'routing-controllers-openapi';
import {IUser} from '#root/shared/interfaces/models.js';
import {
  ExtendProctoringBreakBody,
  RecordProctoringCheckBody,
  ReportIncidentBody,
  StartProctoringBreakBody,
  StartProctoringSessionBody,
} from '../classes/ProctoringValidators.js';
import {ProctoringState} from '../interfaces/IProctoring.js';
import {ProctoringService} from '../services/ProctoringService.js';
import {PROCTORING_TYPES} from '../types.js';

@OpenAPI({tags: ['proctoring']})
@injectable()
@JsonController('/proctoring')
export class ProctoringController {
  constructor(
    @inject(PROCTORING_TYPES.ProctoringService)
    private readonly proctoringService: ProctoringService,
  ) {}

  @OpenAPI({summary: 'Get the current user\'s camera monitoring state'})
  @Get('/me')
  @Authorized()
  async getState(@CurrentUser() user: IUser): Promise<ProctoringState> {
    return this.proctoringService.getState(user);
  }

  @OpenAPI({summary: 'Start camera monitoring after check-in or login'})
  @Post('/sessions')
  @HttpCode(201)
  @Authorized()
  async startSession(
    @Body() body: StartProctoringSessionBody,
    @CurrentUser() user: IUser,
  ): Promise<ProctoringState> {
    return this.proctoringService.startSession(user, body);
  }

  @OpenAPI({summary: 'End camera monitoring at check-out or logout'})
  @Post('/sessions/end')
  @HttpCode(200)
  @Authorized()
  async endSession(@CurrentUser() user: IUser): Promise<ProctoringState> {
    return this.proctoringService.endSession(user);
  }

  @OpenAPI({summary: 'Record the result of one in-browser camera check (no image is sent)'})
  @Post('/checks')
  @HttpCode(200)
  @Authorized()
  async recordCheck(
    @Body() body: RecordProctoringCheckBody,
    @CurrentUser() user: IUser,
  ): Promise<{success: boolean}> {
    await this.proctoringService.recordCheck(user, body.result);
    return {success: true};
  }

  @OpenAPI({
    summary: 'Report that the person is still away, which starts an incident or adds a picture to it',
  })
  @Post('/incidents')
  @HttpCode(200)
  @Authorized()
  async reportIncident(
    @Body() body: ReportIncidentBody,
    @CurrentUser() user: IUser,
  ): Promise<ProctoringState> {
    return this.proctoringService.reportIncident(user, body.photo);
  }

  @OpenAPI({summary: 'End the current incident because the person is back in view'})
  @Post('/incidents/end')
  @HttpCode(200)
  @Authorized()
  async endIncident(@CurrentUser() user: IUser): Promise<ProctoringState> {
    return this.proctoringService.endIncident(user);
  }

  @OpenAPI({summary: 'Start an away-from-keyboard break'})
  @Post('/breaks')
  @HttpCode(201)
  @Authorized()
  async startBreak(
    @Body() body: StartProctoringBreakBody,
    @CurrentUser() user: IUser,
  ): Promise<ProctoringState> {
    return this.proctoringService.startBreak(user, body);
  }

  @OpenAPI({summary: 'Extend the current break'})
  @Post('/breaks/extend')
  @HttpCode(200)
  @Authorized()
  async extendBreak(
    @Body() body: ExtendProctoringBreakBody,
    @CurrentUser() user: IUser,
  ): Promise<ProctoringState> {
    return this.proctoringService.extendBreak(user, body.minutes);
  }

  @OpenAPI({summary: 'End the current break'})
  @Post('/breaks/end')
  @HttpCode(200)
  @Authorized()
  async endBreak(@CurrentUser() user: IUser): Promise<ProctoringState> {
    return this.proctoringService.endBreak(user);
  }
}
