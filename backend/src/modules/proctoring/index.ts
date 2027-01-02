import {Container, ContainerModule} from 'inversify';
import {useContainer} from 'routing-controllers';
import {InversifyAdapter} from '#root/inversify-adapter.js';
import {sharedContainerModule} from '#root/container.js';
import {PROCTORING_VALIDATORS} from './classes/ProctoringValidators.js';
import {proctoringContainerModule} from './container.js';
import {ProctoringController} from './controllers/ProctoringController.js';

// The export names follow bootstrap/loadModules.ts, which finds modules by folder name.
export const proctoringContainerModules: ContainerModule[] = [
  proctoringContainerModule,
  sharedContainerModule,
];

export const proctoringModuleControllers: Function[] = [ProctoringController];

export const proctoringModuleValidators: Function[] = PROCTORING_VALIDATORS;

export async function setupProctoringContainer(): Promise<void> {
  const container = new Container();
  await container.load(...proctoringContainerModules);
  useContainer(new InversifyAdapter(container));
}
