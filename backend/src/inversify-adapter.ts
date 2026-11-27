import {ClassConstructor} from 'class-transformer';
import {Container} from 'inversify';
import {IocAdapter, Action} from 'routing-controllers';

export class InversifyAdapter implements IocAdapter {
  constructor(private readonly container: Container) {}

  get<T>(someClass: ClassConstructor<T>, action?: Action): T {
    if (!this.container.isBound(someClass)) {
      try {
        this.container.bind(someClass).toSelf().inSingletonScope();
      } catch {
        // ignore if not bindable
      }
    }
    return this.container.get<T>(someClass);
  }
}
