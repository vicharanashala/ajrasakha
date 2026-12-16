import { ContainerModule } from 'inversify';
import {
  MongoDatabase,
  HttpErrorHandler,
} from '#shared/index.js';
import { GLOBAL_TYPES } from './types.js';
import { dbConfig } from './config/db.js';
import { JwtAuthService } from './modules/auth/services/JwtAuthService.js';

export const sharedContainerModule = new ContainerModule(options => {
  const uri = dbConfig.url;
  const dbName = dbConfig.dbName;

  options.bind(GLOBAL_TYPES.uri).toConstantValue(uri);
  options.bind(GLOBAL_TYPES.dbName).toConstantValue(dbName);

  // Auth
  options.bind(JwtAuthService).toSelf().inSingletonScope();
  
  // Database
  options.bind(GLOBAL_TYPES.Database).to(MongoDatabase).inSingletonScope();

  // Other
  options.bind(HttpErrorHandler).toSelf().inSingletonScope(); 
});
