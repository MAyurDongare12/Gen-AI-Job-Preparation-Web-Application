/**
 * @file migrateBlacklistUniqueIndex.js
 * @description Standalone migration to deduplicate JWT blacklist records and
 * replace the non-unique `token_1` index with a unique `token_1` index
 * while preserving the 86,400-second `createdAt_1` TTL index.
 *
 * Defaults to DRY-RUN mode. Pass `--apply` and `--target-db=<dbName>`
 * with `MIGRATION_MONGO_URI` (or `--uri=<uri>`) pointing to an isolated target.
 */

const { MongoClient } = require('mongodb');

const COLLECTION_NAME = 'blacklisttokens';
const EXPECTED_TTL_SECONDS = 86400;
const DISALLOWED_DB_NAMES = new Set([
    'admin',
    'local',
    'config',
    'test',
    'genai_pro',
    'genai-pro',
    'production',
    'prod',
    'staging'
]);

/**
 * Extracts and validates the database name from a MongoDB URI without exposing credentials.
 */
function parseDbNameFromUri(uri) {
    try {
        const parsed = new URL(uri);
        const pathName = (parsed.pathname || '').replace(/^\/+/, '').split('/')[0];
        return decodeURIComponent(pathName || '').trim();
    } catch {
        return '';
    }
}

function assertSafeTargetConfig({ uri, expectedDbName }) {
    if (process.env.NODE_ENV === 'production') {
        throw new Error('Migration aborted: execution is prohibited when NODE_ENV=production.');
    }

    if (!uri || typeof uri !== 'string' || !uri.trim()) {
        throw new Error(
            'Migration aborted: MIGRATION_MONGO_URI (or --uri) must be explicitly provided. ' +
            'Application MONGO_URI is intentionally not used.'
        );
    }

    const trimmedUri = uri.trim();
    if (process.env.MONGO_URI && trimmedUri === process.env.MONGO_URI.trim()) {
        throw new Error('Migration aborted: target connection matches shared application MONGO_URI.');
    }

    if (/^mongodb\+srv:/i.test(trimmedUri) || /\.mongodb\.net/i.test(trimmedUri)) {
        throw new Error('Migration aborted: shared/cloud Atlas targets are prohibited without separate operational procedure.');
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(trimmedUri);
    } catch {
        throw new Error('Migration aborted: invalid MongoDB connection URI format.');
    }

    if (!['mongodb:'].includes(parsedUrl.protocol)) {
        throw new Error('Migration aborted: unsupported database URI protocol.');
    }

    const hostname = (parsedUrl.hostname || '').toLowerCase();
    if (!['localhost', '127.0.0.1', '::1'].includes(hostname)) {
        throw new Error('Migration aborted: unapproved non-local database host target rejected.');
    }

    const uriDbName = parseDbNameFromUri(trimmedUri);
    if (!uriDbName) {
        throw new Error('Migration aborted: target database name must be explicitly present in the connection URI.');
    }

    if (!expectedDbName || typeof expectedDbName !== 'string' || !expectedDbName.trim()) {
        throw new Error('Migration aborted: --target-db=<name> (expectedDbName) is required to positively identify the database target.');
    }

    const cleanExpectedDb = expectedDbName.trim();
    if (uriDbName !== cleanExpectedDb) {
        throw new Error(`Migration aborted: URI database "${uriDbName}" does not match expected target "${cleanExpectedDb}".`);
    }

    if (DISALLOWED_DB_NAMES.has(cleanExpectedDb.toLowerCase())) {
        throw new Error(`Migration aborted: database "${cleanExpectedDb}" is a protected system or shared environment name.`);
    }

    return cleanExpectedDb;
}

function inspectUnexpectedIndexes(indexes) {
    let tokenIndex = null;
    let ttlIndex = null;

    for (const idx of indexes) {
        const keyEntries = Object.entries(idx.key || {});
        if (idx.name === '_id_' && keyEntries.length === 1 && idx.key._id === 1) {
            continue;
        }
        if (
            idx.name === 'token_1' &&
            keyEntries.length === 1 &&
            idx.key.token === 1
        ) {
            tokenIndex = idx;
            continue;
        }
        if (
            idx.name === 'createdAt_1' &&
            keyEntries.length === 1 &&
            idx.key.createdAt === 1 &&
            idx.expireAfterSeconds === EXPECTED_TTL_SECONDS
        ) {
            ttlIndex = idx;
            continue;
        }
        throw new Error(
            `Migration stopped: unexpected index definition encountered on "${COLLECTION_NAME}" (${idx.name}: ${JSON.stringify(idx.key)}).`
        );
    }

    return { tokenIndex, ttlIndex };
}

/**
 * Runs dry-run inspection or applies deduplication + unique token index migration.
 */
async function migrateBlacklistUniqueIndex({
    uri = process.env.MIGRATION_MONGO_URI,
    expectedDbName,
    apply = false,
    logger = console
} = {}) {
    const validatedExpectedDb = assertSafeTargetConfig({ uri, expectedDbName });

    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
    try {
        await client.connect();
        const db = client.db();

        if (!db.databaseName || db.databaseName !== validatedExpectedDb) {
            throw new Error(
                `Migration aborted: connected database "${db.databaseName || '<empty>'}" failed positive verification against "${validatedExpectedDb}".`
            );
        }

        const existingCollections = await db.listCollections({ name: COLLECTION_NAME }, { nameOnly: true }).toArray();
        const collectionExists = existingCollections.some(c => c.name === COLLECTION_NAME);

        if (!collectionExists) {
            const summary = {
                mode: apply ? 'apply' : 'dry-run',
                databaseName: db.databaseName,
                collectionExists: false,
                duplicateGroupCount: 0,
                duplicateDocumentsToRemove: 0,
                deletedCount: 0,
                tokenIndexReplaced: false,
                ttlIndexPreserved: true,
                verifiedUniqueTokenIndex: false,
                indexesBefore: [],
                indexesAfter: []
            };
            logger?.log?.(
                `[migrateBlacklistUniqueIndex] (${summary.mode}) Database "${db.databaseName}" has no "${COLLECTION_NAME}" collection; nothing to migrate.`
            );
            return summary;
        }

        const col = db.collection(COLLECTION_NAME);
        const indexesBefore = await col.indexes();
        const { tokenIndex, ttlIndex } = inspectUnexpectedIndexes(indexesBefore);

        // Identify duplicate token groups while keeping the record with the latest createdAt
        const duplicateGroups = await col.aggregate([
            { $sort: { createdAt: -1, _id: -1 } },
            {
                $group: {
                    _id: '$token',
                    count: { $sum: 1 },
                    keepId: { $first: '$_id' },
                    allIds: { $push: '$_id' }
                }
            },
            { $match: { count: { $gt: 1 } } }
        ]).toArray();

        const duplicateGroupCount = duplicateGroups.length;
        const duplicateDocumentsToRemove = duplicateGroups.reduce((acc, g) => acc + (g.count - 1), 0);
        const needsTokenIndexChange = !tokenIndex || tokenIndex.unique !== true;

        if (!apply) {
            const drySummary = {
                mode: 'dry-run',
                databaseName: db.databaseName,
                collectionExists: true,
                duplicateGroupCount,
                duplicateDocumentsToRemove,
                deletedCount: 0,
                tokenIndexReplaced: false,
                needsTokenIndexChange,
                ttlIndexPreserved: Boolean(ttlIndex && ttlIndex.expireAfterSeconds === EXPECTED_TTL_SECONDS),
                verifiedUniqueTokenIndex: Boolean(tokenIndex && tokenIndex.unique === true),
                indexesBefore,
                indexesAfter: indexesBefore
            };
            logger?.log?.(
                `[migrateBlacklistUniqueIndex] DRY-RUN summary for "${db.databaseName}.${COLLECTION_NAME}": ` +
                `${duplicateGroupCount} duplicate token group(s), ${duplicateDocumentsToRemove} duplicate doc(s) to remove, ` +
                `unique token_1 index needed=${needsTokenIndexChange}, TTL present=${drySummary.ttlIndexPreserved}.`
            );
            return drySummary;
        }

        // Apply deduplication: keep latest createdAt record per token, remove older duplicates only
        let deletedCount = 0;
        for (const group of duplicateGroups) {
            const idsToDelete = group.allIds.filter(id => String(id) !== String(group.keepId));
            if (idsToDelete.length > 0) {
                const delRes = await col.deleteMany({ _id: { $in: idsToDelete } });
                deletedCount += delRes.deletedCount || 0;
            }
        }

        // Replace non-unique token_1 index without modifying createdAt_1 TTL index
        let tokenIndexReplaced = false;
        if (tokenIndex && tokenIndex.unique !== true) {
            await col.dropIndex('token_1');
            await col.createIndex({ token: 1 }, { unique: true, name: 'token_1' });
            tokenIndexReplaced = true;
        } else if (!tokenIndex) {
            await col.createIndex({ token: 1 }, { unique: true, name: 'token_1' });
            tokenIndexReplaced = true;
        }

        const indexesAfter = await col.indexes();
        const postInspection = inspectUnexpectedIndexes(indexesAfter);
        const verifiedUniqueTokenIndex = Boolean(
            postInspection.tokenIndex &&
            postInspection.tokenIndex.key?.token === 1 &&
            postInspection.tokenIndex.unique === true
        );
        if (!verifiedUniqueTokenIndex) {
            throw new Error('Migration verification failed: token_1 index does not report unique: true after migration.');
        }

        const ttlIndexPreserved = ttlIndex
            ? Boolean(
                postInspection.ttlIndex &&
                postInspection.ttlIndex.expireAfterSeconds === EXPECTED_TTL_SECONDS
            )
            : true;
        if (!ttlIndexPreserved) {
            throw new Error('Migration verification failed: createdAt_1 TTL index was unexpectedly altered.');
        }

        const applySummary = {
            mode: 'apply',
            databaseName: db.databaseName,
            collectionExists: true,
            duplicateGroupCount,
            duplicateDocumentsToRemove,
            deletedCount,
            tokenIndexReplaced,
            needsTokenIndexChange: false,
            ttlIndexPreserved,
            verifiedUniqueTokenIndex,
            indexesBefore,
            indexesAfter
        };

        logger?.log?.(
            `[migrateBlacklistUniqueIndex] APPLIED on "${db.databaseName}.${COLLECTION_NAME}": ` +
            `removed ${deletedCount} duplicate doc(s), tokenIndexReplaced=${tokenIndexReplaced}, ` +
            `verifiedUniqueTokenIndex=${verifiedUniqueTokenIndex}, ttlIndexPreserved=${ttlIndexPreserved}.`
        );
        return applySummary;
    } finally {
        await client.close().catch(() => {});
    }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const dbArg = args.find(a => a.startsWith('--target-db='));
    const uriArg = args.find(a => a.startsWith('--uri='));
    const expectedDbName = dbArg ? dbArg.slice('--target-db='.length) : process.env.MIGRATION_TARGET_DB;
    const uri = uriArg ? uriArg.slice('--uri='.length) : process.env.MIGRATION_MONGO_URI;

    migrateBlacklistUniqueIndex({ uri, expectedDbName, apply })
        .then(() => {
            process.exit(0);
        })
        .catch((err) => {
            console.error(err.message);
            process.exit(1);
        });
}

module.exports = {
    migrateBlacklistUniqueIndex,
    assertSafeTargetConfig,
    inspectUnexpectedIndexes,
    COLLECTION_NAME,
    EXPECTED_TTL_SECONDS
};
