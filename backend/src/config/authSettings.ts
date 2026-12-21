import type { MongoClient } from 'mongodb';
import { appConfig } from './app.js';
import { dbConfig } from './db.js';
import { getFirebaseAuth } from './firebaseAdmin.js';
import { createMongoClient } from '#root/shared/database/providers/mongo/mongoClient.js';

const CONFIG_COLLECTION = 'config';
const CONFIG_ID = 'app';

interface AppConfigDocument {
  _id: string;
  enableFirebaseLogin: boolean;
  updatedAt?: Date;
}

let client: MongoClient | null = null;

const getCollection = () => {
  if (!client) client = createMongoClient(dbConfig.url, 'config', { maxPoolSize: 2 });
  return client.db(dbConfig.dbName).collection<AppConfigDocument>(CONFIG_COLLECTION);
};

export async function loadAuthSettings(): Promise<boolean> {
  const doc = await getCollection().findOneAndUpdate(
    { _id: CONFIG_ID },
    { $setOnInsert: { enableFirebaseLogin: false, updatedAt: new Date() } },
    { upsert: true, returnDocument: 'after' },
  );
  appConfig.enableFirebaseLogin = doc?.enableFirebaseLogin === true;
  return appConfig.enableFirebaseLogin;
}

export async function initAuthSettings(): Promise<void> {
  await loadAuthSettings();
}
export async function setEnableLogin(enabled: boolean): Promise<boolean> {
  if (enabled) {
    getFirebaseAuth();
  } else if ((appConfig.localAuth.jwtSecret?.length ?? 0) < 32) {
    throw new Error('Something went wrong.');
  }
  await getCollection().updateOne(
    { _id: CONFIG_ID },
    { $set: { enableFirebaseLogin: enabled, updatedAt: new Date() } },
    { upsert: true },
  );
  appConfig.enableFirebaseLogin = enabled;
  return enabled;
}
