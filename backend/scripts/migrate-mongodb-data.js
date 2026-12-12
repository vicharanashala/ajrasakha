#!/usr/bin/env node
import 'dotenv/config';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {MongoClient, ObjectId} from 'mongodb';

const source_db_url =
  process.env.SOURCE_DB_URL || process.env.SOURCE_MONGODB_URI;
const target_db_url =
  process.env.TARGET_DB_URL || process.env.TARGET_MONGODB_URI;

// `users` is intentionally excluded. Keep this list explicit; do not discover
// and migrate collections dynamically.
const COLLECTIONS = [
  // 'answers',
  // 'auditTrails',
  'comments',
  // 'notifications',
  'question_submissions',
  'questions',
  'reroutes',
  'reviews',
  'subscriptions',
  'user_role_history',
];
const MANIFEST_COLLECTION = '_migration_manifest';
const BATCH_SIZE = 500;
const scriptDir = path.dirname(fileURLToPath(import.meta.url));

function idKey(value) {
  if (value instanceof ObjectId) return `objectId:${value.toHexString()}`;
  return `${typeof value}:${String(value)}`;
}

function printableId(value) {
  return {
    value: value instanceof ObjectId ? value.toHexString() : value,
    bsonType: value?._bsontype || typeof value,
  };
}

function sourceIdentity(uri, db) {
  const parsed = new URL(uri);
  return createHash('sha256')
    .update(`${parsed.protocol}//${parsed.host}/${db.databaseName}`)
    .digest('hex');
}

function withoutMigrationFlag(document) {
  const copy = {...document};
  delete copy.migration_done;
  return copy;
}

function validateUri(name, uri) {
  if (!uri)
    throw new Error(
      `Missing ${name}. Set SOURCE_DB_URL and TARGET_DB_URL (or SOURCE_MONGODB_URI and TARGET_MONGODB_URI).`,
    );
  if (!/^mongodb(?:\+srv)?:\/\//i.test(uri))
    throw new Error(`${name} must be a mongodb:// or mongodb+srv:// URI.`);
}

async function cursorBatches(cursor, callback) {
  while (await cursor.hasNext()) {
    const batch = [];
    while (batch.length < BATCH_SIZE && (await cursor.hasNext()))
      batch.push(await cursor.next());
    await callback(batch);
  }
}

async function inspectCollection(
  name,
  source,
  target,
  identity,
  manifestExists,
) {
  const src = source.collection(name);
  const dst = target.collection(name);
  const [sourceCount, targetCount] = await Promise.all([
    src.countDocuments(),
    dst.countDocuments(),
  ]);
  const manifest = target.collection(MANIFEST_COLLECTION);
  const stats = {
    collection: name,
    sourceCount,
    targetCount,
    alreadyMigratedCount: 0,
    pendingCount: 0,
    overlapCount: 0,
    overlaps: [],
    failedCount: 0,
  };
  const cursor = src
    .find({}, {projection: {_id: 1, migration_done: 1}})
    .batchSize(BATCH_SIZE);

  await cursorBatches(cursor, async docs => {
    const ids = docs.map(doc => doc._id);
    const targets = await dst
      .find({_id: {$in: ids}}, {projection: {_id: 1, migration_done: 1}})
      .toArray();
    const targetsById = new Map(targets.map(doc => [idKey(doc._id), doc]));
    const keys = ids.map(idKey);
    const completedKeys = new Set();
    const inProgressKeys = new Set();
    if (manifestExists) {
      const records = await manifest
        .find(
          {
            sourceIdentity: identity,
            sourceCollection: name,
            sourceIdKey: {$in: keys},
          },
          {projection: {sourceIdKey: 1, status: 1}},
        )
        .toArray();
      for (const record of records) {
        if (record.status === 'completed')
          completedKeys.add(record.sourceIdKey);
        if (record.status === 'in_progress' || record.status === 'planned')
          inProgressKeys.add(record.sourceIdKey);
      }
    }
    for (const doc of docs) {
      const key = idKey(doc._id);
      const targetDoc = targetsById.get(key);
      if (completedKeys.has(key)) {
        stats.alreadyMigratedCount++;
      } else if (targetDoc && !inProgressKeys.has(key)) {
        stats.overlapCount++;
        stats.overlaps.push({
          sourceId: printableId(doc._id),
          targetId: printableId(targetDoc._id),
        });
        stats.failedCount++;
      } else {
        stats.pendingCount++;
      }
    }
  });
  return stats;
}

async function writeReport(report) {
  const reportArg = process.argv.find(arg => arg.startsWith('--report='));
  const outputPath = reportArg
    ? path.resolve(reportArg.slice('--report='.length))
    : path.resolve(
        scriptDir,
        '..',
        'reports',
        `mongodb-migration-${new Date().toISOString().replaceAll(':', '-')}.json`,
      );
  await mkdir(path.dirname(outputPath), {recursive: true});
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return outputPath;
}

async function dryRun(source, target, identity, manifestExists) {
  const collections = [];
  for (const name of COLLECTIONS)
    collections.push(
      await inspectCollection(name, source, target, identity, manifestExists),
    );
  const report = {
    mode: 'dry-run',
    readOnly: true,
    generatedAt: new Date().toISOString(),
    sourceDatabase: source.databaseName,
    targetDatabase: target.databaseName,
    skippedCollections: [
      'users',
      'crop_master',
      'chemical_master',
      'districts',
      'states',
    ],
    collections,
    totals: {
      sourceCount: collections.reduce((sum, item) => sum + item.sourceCount, 0),
      targetCount: collections.reduce((sum, item) => sum + item.targetCount, 0),
      alreadyMigratedCount: collections.reduce(
        (sum, item) => sum + item.alreadyMigratedCount,
        0,
      ),
      pendingCount: collections.reduce(
        (sum, item) => sum + item.pendingCount,
        0,
      ),
      overlapCount: collections.reduce(
        (sum, item) => sum + item.overlapCount,
        0,
      ),
      failedCount: collections.reduce((sum, item) => sum + item.failedCount, 0),
    },
  };
  const reportPath = await writeReport(report);
  console.log(
    JSON.stringify(
      {
        reportPath,
        totals: report.totals,
        collections: collections.map(
          ({collection, pendingCount, alreadyMigratedCount, overlapCount}) => ({
            collection,
            pendingCount,
            alreadyMigratedCount,
            overlapCount,
          }),
        ),
      },
      null,
      2,
    ),
  );
  return report;
}

async function ensureManifest(target) {
  const manifest = target.collection(MANIFEST_COLLECTION);
  await manifest.createIndex(
    {sourceIdentity: 1, sourceCollection: 1, sourceIdKey: 1},
    {unique: true, name: 'uniq_source_collection_document'},
  );
  await manifest.createIndex(
    {status: 1, updatedAt: 1},
    {name: 'migration_status_updatedAt'},
  );
  return manifest;
}

async function migrateOne(name, source, target, manifest, identity, sourceDoc) {
  const src = source.collection(name);
  const dst = target.collection(name);
  const sourceIdKey = idKey(sourceDoc._id);
  const manifestKey = {
    sourceIdentity: identity,
    sourceCollection: name,
    sourceIdKey,
  };
  const now = new Date();
  let record = await manifest.findOne(manifestKey);

  if (record?.status === 'completed') {
    const targetDoc = await dst.findOne(
      {_id: record.targetId},
      {projection: {_id: 1, migration_done: 1}},
    );
    if (!targetDoc || targetDoc.migration_done !== true) {
      throw new Error(
        `Manifest says completed but target marker is missing for ${name}/${sourceIdKey}`,
      );
    }
    await src.updateOne({_id: sourceDoc._id}, {$set: {migration_done: true}});
    return 'already_completed';
  }

  await manifest.updateOne(
    manifestKey,
    {
      $setOnInsert: {
        ...manifestKey,
        sourceId: sourceDoc._id,
        targetId: sourceDoc._id,
        status: 'planned',
        createdAt: now,
      },
      $set: {updatedAt: now},
    },
    {upsert: true},
  );
  record = await manifest.findOne(manifestKey);

  let targetDoc = await dst.findOne({_id: record.targetId});
  if (targetDoc) {
    const isRecoverableInsert =
      ['in_progress', 'target_inserted'].includes(record.status) &&
      targetDoc.migration_done === true &&
      isDeepStrictEqual(
        withoutMigrationFlag(targetDoc),
        withoutMigrationFlag(sourceDoc),
      );
    if (!isRecoverableInsert) {
      await manifest.updateOne(manifestKey, {
        $set: {
          status: 'failed',
          error:
            'Target _id already exists; existing target document was not changed.',
          updatedAt: new Date(),
        },
      });
      throw new Error(
        `Target _id conflict in ${name} for source ${sourceIdKey}; target was left unchanged`,
      );
    }
  } else {
    await manifest.updateOne(manifestKey, {
      $set: {status: 'in_progress', updatedAt: new Date()},
      $unset: {error: ''},
    });
    const targetDocToInsert = {
      ...sourceDoc,
      _id: record.targetId,
      migration_done: true,
    };
    try {
      await dst.insertOne(targetDocToInsert);
    } catch (error) {
      // Reconcile an acknowledged insert whose response was lost. Never treat
      // another target document as ours unless its data and migration marker match.
      targetDoc = await dst.findOne({_id: record.targetId});
      if (
        !(
          targetDoc?.migration_done === true &&
          isDeepStrictEqual(
            withoutMigrationFlag(targetDoc),
            withoutMigrationFlag(sourceDoc),
          )
        )
      )
        throw error;
    }
  }

  await manifest.updateOne(manifestKey, {
    $set: {status: 'target_inserted', updatedAt: new Date()},
    $unset: {error: ''},
  });
  const sourceUpdate = await src.updateOne(
    {_id: sourceDoc._id},
    {$set: {migration_done: true}},
  );
  if (sourceUpdate.matchedCount !== 1)
    throw new Error(
      `Source document disappeared before marker update: ${name}/${sourceIdKey}`,
    );
  await manifest.updateOne(manifestKey, {
    $set: {status: 'completed', updatedAt: new Date(), completedAt: new Date()},
    $unset: {error: ''},
  });
  return 'migrated';
}

async function applyMigration(source, target, identity) {
  const manifest = await ensureManifest(target);
  const outcomes = [];
  let failedDocuments = 0;
  const auditPreflight = await inspectCollection(
    'auditTrails',
    source,
    target,
    identity,
    true,
  );
  const skipAuditTrails = auditPreflight.overlapCount > 0;
  for (const name of COLLECTIONS) {
    if (name === 'auditTrails' && skipAuditTrails) {
      outcomes.push({
        collection: name,
        newlyMigrated: 0,
        alreadyCompleted: auditPreflight.alreadyMigratedCount,
        failed: 0,
        skipped: auditPreflight.pendingCount,
        skipReason:
          'auditTrails has unregistered _id overlaps; collection skipped per migration decision',
        overlaps: auditPreflight.overlaps,
        failures: [],
      });
      continue;
    }
    const src = source.collection(name);
    const result = {
      collection: name,
      newlyMigrated: 0,
      alreadyCompleted: 0,
      failed: 0,
      failures: [],
    };
    // const cursor = src.find({}).batchSize(BATCH_SIZE);
    const cursor = src
      .find({
        migration_done: {$ne: true},
      })
      .batchSize(BATCH_SIZE);
    await cursorBatches(cursor, async docs => {
      for (const doc of docs) {
        try {
          const status = await migrateOne(
            name,
            source,
            target,
            manifest,
            identity,
            doc,
          );
          if (status === 'migrated') result.newlyMigrated++;
          else result.alreadyCompleted++;
        } catch (error) {
          result.failed++;
          failedDocuments++;
          result.failures.push({
            sourceId: printableId(doc._id),
            error: error.message,
          });
          const failedKey = {
            sourceIdentity: identity,
            sourceCollection: name,
            sourceIdKey: idKey(doc._id),
          };
          await (async () => {
            const state = await manifest.findOne(failedKey);
            let status = 'failed';
            if (
              state &&
              ['in_progress', 'target_inserted'].includes(state.status)
            ) {
              const targetDoc = await target
                .collection(name)
                .findOne({_id: state.targetId});
              if (
                targetDoc?.migration_done === true &&
                isDeepStrictEqual(
                  withoutMigrationFlag(targetDoc),
                  withoutMigrationFlag(doc),
                )
              )
                status = 'target_inserted';
            }
            await manifest.updateOne(failedKey, {
              $set: {status, error: error.message, updatedAt: new Date()},
            });
          })().catch(manifestError => {
            console.error(
              `Could not persist failure state for ${name}/${idKey(doc._id)}: ${manifestError.message}`,
            );
          });
          console.error(`Failed ${name}/${idKey(doc._id)}: ${error.message}`);
        }
      }
    });
    outcomes.push(result);
  }

  const report = {
    mode: 'apply',
    generatedAt: new Date().toISOString(),
    sourceDatabase: source.databaseName,
    targetDatabase: target.databaseName,
    skippedCollections: [
      'users',
      'crop_master',
      'chemical_master',
      'districts',
      'states',
    ],
    auditTrailsSkippedForOverlaps: skipAuditTrails,
    collections: outcomes,
    totals: {
      newlyMigratedCount: outcomes.reduce(
        (sum, item) => sum + item.newlyMigrated,
        0,
      ),
      alreadyCompletedCount: outcomes.reduce(
        (sum, item) => sum + item.alreadyCompleted,
        0,
      ),
      failedCount: failedDocuments,
    },
  };
  const reportPath = await writeReport(report);
  console.log(JSON.stringify({reportPath, totals: report.totals}, null, 2));
  if (failedDocuments) process.exitCode = 1;
}

async function main() {
  validateUri('source_db_url', source_db_url);
  validateUri('target_db_url', target_db_url);
  if (source_db_url === target_db_url)
    throw new Error('Source and target URIs are identical.');

  const sourceClient = new MongoClient(source_db_url, {
    appName: 'mongodb-data-migration',
  });
  const targetClient = new MongoClient(target_db_url, {
    appName: 'mongodb-data-migration',
  });
  try {
    await Promise.all([sourceClient.connect(), targetClient.connect()]);
    const source = sourceClient.db();
    const target = targetClient.db();
    const identity = sourceIdentity(source_db_url, source);
    const targetIdentity = sourceIdentity(target_db_url, target);
    if (identity === targetIdentity)
      throw new Error(
        'Source and target resolve to the same MongoDB host and database.',
      );
    const manifestExists = await target
      .listCollections({name: MANIFEST_COLLECTION}, {nameOnly: true})
      .hasNext();

    if (!process.argv.includes('--apply')) {
      await dryRun(source, target, identity, manifestExists);
      return;
    }

    console.log(
      'APPLY mode enabled: target inserts and source migration_done markers will be written.',
    );
    await applyMigration(source, target, identity);
  } finally {
    await Promise.allSettled([sourceClient.close(), targetClient.close()]);
  }
}

main().catch(error => {
  console.error(`Migration utility failed: ${error.message}`);
  process.exitCode = 1;
});
