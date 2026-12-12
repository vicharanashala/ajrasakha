#!/usr/bin/env node
import 'dotenv/config';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {MongoClient, ObjectId} from 'mongodb';

// Read-only phase 1: compare the approved business collections. Credentials stay
// in environment variables; these local names are intentionally not URI literals.
const source_db_url = process.env.SOURCE_DB_URL || process.env.SOURCE_MONGODB_URI;
const target_db_url = process.env.TARGET_DB_URL || process.env.TARGET_MONGODB_URI;
const COLLECTIONS = [
  'answers',
  'auditTrails',
  'comments',
  'notifications',
  'question_submissions',
  'questions',
  'reroutes',
  'reviews',
  'subscriptions',
  'user_role_history',
  'users',
];
const BATCH_SIZE = 500;
const MANIFEST_COLLECTION = '_migration_manifest';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));

function idKey(value) {
  if (value instanceof ObjectId) return `objectId:${value.toHexString()}`;
  return `${typeof value}:${String(value)}`;
}

function reportId(value) {
  return {
    value: value instanceof ObjectId ? value.toHexString() : value,
    bsonType: value?._bsontype || typeof value,
  };
}

function databaseIdentity(uri, db) {
  const parsed = new URL(uri);
  const identity = `${parsed.protocol}//${parsed.host}/${db.databaseName}`;
  return createHash('sha256').update(identity).digest('hex');
}

function validateUri(name, uri) {
  if (!uri) {
    throw new Error(
      `Missing ${name}. Set SOURCE_DB_URL and TARGET_DB_URL (or SOURCE_MONGODB_URI and TARGET_MONGODB_URI) in the environment or backend/.env.`,
    );
  }
  if (!/^mongodb(?:\+srv)?:\/\//i.test(uri)) {
    throw new Error(`${name} must be a mongodb:// or mongodb+srv:// URI.`);
  }
}

async function inspectCollection(name, source, target, sourceIdentity) {
  const sourceCollection = source.collection(name);
  const targetCollection = target.collection(name);
  const [sourceCount, targetCount] = await Promise.all([
    sourceCollection.countDocuments(),
    targetCollection.countDocuments(),
  ]);
  const manifest = target.collection(MANIFEST_COLLECTION);
  const manifestAvailable = (await target.listCollections(
    {name: MANIFEST_COLLECTION},
    {nameOnly: true},
  ).hasNext());

  let alreadyMigrated = 0;
  let pending = 0;
  let overlapCount = 0;
  const overlaps = [];
  const nonOverlappingIds = [];
  const newObjectIdsRequired = [];
  const skippedIds = [];
  const unresolvedReferences = [];

  const sourceCursor = sourceCollection.find({}, {projection: {_id: 1}}).batchSize(BATCH_SIZE);
  while (await sourceCursor.hasNext()) {
    const docs = await sourceCursor.next().then(async first => {
      const batch = [first];
      while (batch.length < BATCH_SIZE && await sourceCursor.hasNext()) batch.push(await sourceCursor.next());
      return batch;
    });
    const ids = docs.map(doc => doc._id);
    const targetDocs = await targetCollection.find({_id: {$in: ids}}, {
      projection: {_id: 1, migrating_document: 1, _migration_source: 1},
    }).toArray();
    const targetById = new Map(targetDocs.map(doc => [idKey(doc._id), doc]));
    const keys = ids.map(idKey);
    const registeredKeys = new Set();
    if (manifestAvailable) {
      const records = await manifest.find({
        sourceDatabase: sourceIdentity,
        sourceCollection: name,
        sourceIdKey: {$in: keys},
        status: 'completed',
      }, {projection: {sourceIdKey: 1}}).toArray();
      for (const record of records) registeredKeys.add(record.sourceIdKey);
    }

    for (const doc of docs) {
      const key = idKey(doc._id);
      const targetDoc = targetById.get(key);
      if (registeredKeys.has(key) || (targetDoc?.migrating_document === true && targetDoc._migration_source?.sourceDatabase === sourceIdentity)) {
        alreadyMigrated++;
        continue;
      }
      pending++;
      if (targetDoc) {
        overlapCount++;
        overlaps.push({sourceId: reportId(doc._id), targetId: reportId(targetDoc._id)});
        if (name !== 'auditTrails') newObjectIdsRequired.push(reportId(doc._id));
      } else {
        nonOverlappingIds.push(reportId(doc._id));
      }
    }
  }

  // Per approval: audit trails are eligible only if the collection has no
  // unregistered source/target _id overlaps.
  const auditCollectionSkipped = name === 'auditTrails' && overlapCount > 0;
  if (auditCollectionSkipped) {
    skippedIds.length = 0;
    overlaps.forEach(({sourceId}) => skippedIds.push({sourceId, reason: 'auditTrails collection is skipped because it has overlaps'}));
    skippedIds.push({reason: 'all pending auditTrails documents skipped due to collection overlap'});
  }

  return {
    collection: name,
    sourceCount,
    targetCount,
    alreadyMigratedCount: alreadyMigrated,
    pendingCount: auditCollectionSkipped ? 0 : pending,
    unregisteredPendingCount: pending,
    objectIdOverlapCount: overlapCount,
    objectIdOverlaps: overlaps,
    nonOverlappingIds,
    newObjectIdsRequiredCount: name === 'auditTrails' ? 0 : newObjectIdsRequired.length,
    newObjectIdsRequired,
    skippedCount: auditCollectionSkipped ? pending : skippedIds.length,
    skippedDocuments: skippedIds,
    unresolvedReferences,
    auditCollectionSkipped,
  };
}

async function duplicateEmailReport(source, target) {
  const sourceUsers = source.collection('users');
  const targetUsers = target.collection('users');
  const targetByEmail = new Map();
  for await (const user of targetUsers.find({}, {projection: {_id: 1, email: 1}}).batchSize(BATCH_SIZE)) {
    const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (email && !targetByEmail.has(email)) targetByEmail.set(email, user._id);
  }

  const conflicts = [];
  const seenSourceEmails = new Map();
  for await (const user of sourceUsers.find({}, {projection: {_id: 1, email: 1}}).batchSize(BATCH_SIZE)) {
    const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (!email) continue;
    if (targetByEmail.has(email)) {
      conflicts.push({
        sourceUserId: reportId(user._id),
        existingTargetUserId: reportId(targetByEmail.get(email)),
        email,
        resolution: 'skip source user; map its source ID to the existing target user ID',
      });
    }
    if (seenSourceEmails.has(email)) {
      conflicts.push({
        sourceUserId: reportId(user._id),
        existingTargetUserId: reportId(seenSourceEmails.get(email)),
        email,
        resolution: 'duplicate email within source; requires review',
        duplicateWithinSource: true,
      });
    } else {
      seenSourceEmails.set(email, user._id);
    }
  }
  return {duplicateEmailCount: conflicts.length, duplicateEmails: conflicts};
}

async function main() {
  validateUri('source_db_url', source_db_url);
  validateUri('target_db_url', target_db_url);
  if (source_db_url === target_db_url) {
    throw new Error('Source and target URIs are identical; refusing to inspect the same URI as both databases.');
  }

  const sourceClient = new MongoClient(source_db_url, {appName: 'mongodb-migration-overlap-dry-run'});
  const targetClient = new MongoClient(target_db_url, {appName: 'mongodb-migration-overlap-dry-run'});
  try {
    await Promise.all([sourceClient.connect(), targetClient.connect()]);
    const source = sourceClient.db();
    const target = targetClient.db();
    const sourceIdentity = databaseIdentity(source_db_url, source);
    const targetIdentity = databaseIdentity(target_db_url, target);
    if (sourceIdentity === targetIdentity) {
      throw new Error('Source and target resolve to the same MongoDB host and database; refusing to continue.');
    }

    const collections = [];
    for (const name of COLLECTIONS) {
      collections.push(await inspectCollection(name, source, target, sourceIdentity));
    }
    const users = await duplicateEmailReport(source, target);
    const report = {
      mode: 'dry-run',
      readOnly: true,
      generatedAt: new Date().toISOString(),
      sourceDatabase: source.databaseName,
      targetDatabase: target.databaseName,
      sourceIdentity,
      collections,
      users,
      totals: {
        sourceCount: collections.reduce((n, c) => n + c.sourceCount, 0),
        targetCount: collections.reduce((n, c) => n + c.targetCount, 0),
        alreadyMigratedCount: collections.reduce((n, c) => n + c.alreadyMigratedCount, 0),
        pendingCount: collections.reduce((n, c) => n + c.pendingCount, 0),
        overlapCount: collections.reduce((n, c) => n + c.objectIdOverlapCount, 0),
        newObjectIdsRequiredCount: collections.reduce((n, c) => n + c.newObjectIdsRequiredCount, 0),
        duplicateEmailCount: users.duplicateEmailCount,
        skippedCount: collections.reduce((n, c) => n + c.skippedCount, 0),
      },
    };

    const reportArg = process.argv.find(arg => arg.startsWith('--report='));
    const reportPath = reportArg
      ? path.resolve(reportArg.slice('--report='.length))
      : path.resolve(scriptDir, '..', 'reports', `mongodb-overlap-${new Date().toISOString().replaceAll(':', '-')}.json`);
    await mkdir(path.dirname(reportPath), {recursive: true});
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({reportPath, totals: report.totals, collections: collections.map(({collection, objectIdOverlapCount, auditCollectionSkipped}) => ({collection, objectIdOverlapCount, auditCollectionSkipped}))}, null, 2));
    console.log(`Full dry-run report written to ${reportPath}`);
  } finally {
    await Promise.allSettled([sourceClient.close(), targetClient.close()]);
  }
}

main().catch(error => {
  console.error(`Dry run failed: ${error.message}`);
  process.exitCode = 1;
});
