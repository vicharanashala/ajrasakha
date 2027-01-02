import {ContainerModule} from 'inversify';
import {ProctoringController} from './controllers/ProctoringController.js';
import {ProctoringRepository} from './repositories/ProctoringRepository.js';
import {ProctoringService} from './services/ProctoringService.js';
import {PROCTORING_TYPES} from './types.js';

export const proctoringContainerModule = new ContainerModule(options => {
  options
    .bind(PROCTORING_TYPES.ProctoringRepository)
    .to(ProctoringRepository)
    .inSingletonScope();
  options.bind(PROCTORING_TYPES.ProctoringService).to(ProctoringService).inSingletonScope();
  options.bind(ProctoringController).toSelf().inSingletonScope();
});
