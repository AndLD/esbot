import {
    MongoClient,
    Db,
    ObjectId,
    Filter,
    Document,
    UpdateFilter,
    FindOptions,
    Abortable,
    AnyBulkWriteOperation
} from 'mongodb'
import { getLogger } from '../utils/logger'
import { COLLECTION } from '../utils/constants'

export let mongoClient: MongoClient
export let db: Db

const logger = getLogger('services/db')

type WithoutId<T> = Omit<T, '_id'>

async function init() {
    mongoClient = new MongoClient(process.env.MONGO_DB_URI || 'mongodb://localhost:27017')
    await mongoClient.connect()
    db = mongoClient.db(process.env.MONGO_DB_NAME)

    logger.info('MongoDB successfully connected')
}

async function getDocById<T>(collection: COLLECTION, id: string) {
    try {
        const document = await db.collection(collection).findOne({ _id: new ObjectId(id) })
        return document as T | null
    } catch (error) {
        logger.error(`Failed to get document by ID: ${id}`, error)
        throw error
    }
}

async function getDocsByIds<T>(collection: COLLECTION, ids: (string | ObjectId)[]) {
    try {
        const objectIds = ids.map((id) => new ObjectId(id))
        const documents = await db
            .collection(collection)
            .find({ _id: { $in: objectIds } })
            .toArray()
        return documents as T[]
    } catch (error) {
        logger.error(`Failed to get documents by IDs: ${ids.join(', ')}`, error)
        throw error
    }
}

async function getDocsByFilter<T extends Document>(
    collection: COLLECTION,
    filter: Filter<T>,
    options?: FindOptions & Abortable
) {
    try {
        return await db.collection<T>(collection).find(filter, options).toArray()
    } catch (error) {
        logger.error(`Failed to get documents by filter: ${JSON.stringify(filter)}`, error)
        throw error
    }
}

async function addDocsBatch<T extends Document>(
    collection: COLLECTION,
    docs: (WithoutId<T> | T)[]
) {
    try {
        const result = await db.collection(collection).insertMany(docs)
        logger.debug(`Successfully added ${result.insertedCount} documents to ${collection}`)
        return await dbService.getDocsByIds<T>(collection, Object.values(result.insertedIds))
    } catch (error) {
        logger.error(`Failed to add documents to ${collection}`, error)
        throw error
    }
}

async function updateDocByFilter<T extends Document>(
    collection: COLLECTION,
    filter: Filter<T>,
    update: UpdateFilter<T>
) {
    try {
        return await db.collection<T>(collection).updateOne(filter, update)
    } catch (error) {
        logger.error(`Failed to update document in ${collection}`, error)
        throw error
    }
}

async function updateDocsByFilter<T extends Document>(
    collection: COLLECTION,
    filter: Filter<T>,
    update: UpdateFilter<T>
) {
    try {
        return await db.collection<T>(collection).updateMany(filter, update)
    } catch (error) {
        logger.error(`Failed to update documents in ${collection}`, error)
        throw error
    }
}

async function getDocsCountByFilter<T extends Document>(
    collection: COLLECTION,
    filter: Filter<T>
): Promise<number> {
    try {
        return await db.collection<T>(collection).countDocuments(filter)
    } catch (error) {
        logger.error(`Failed to count documents in ${collection}`, error)
        throw error
    }
}

async function deleteDocsByIds<T extends Document>(
    collection: COLLECTION,
    ids: (string | ObjectId)[]
): Promise<{ deletedCount: number }> {
    try {
        const objectIds = ids.map((id) => new ObjectId(id))
        const result = await db
            .collection<T>(collection)
            .deleteMany({ _id: { $in: objectIds } } as Filter<T>)
        return { deletedCount: result.deletedCount }
    } catch (error) {
        logger.error(`Failed to delete documents by IDs: ${ids.join(', ')}`, error)
        throw error
    }
}

async function bulkWrite<T extends Document>(
    collection: COLLECTION,
    operations: AnyBulkWriteOperation<T>[]
) {
    try {
        return await db.collection<T>(collection).bulkWrite(operations)
    } catch (error) {
        logger.error(`Failed to perform bulk operation in ${collection}`, error)
        throw error
    }
}

async function close() {
    if (mongoClient) {
        await mongoClient.close()
        logger.info('MongoDB connection closed.')
    }
}

export const dbService = {
    init,
    getDocById,
    getDocsByIds,
    getDocsByFilter,
    getDocsCountByFilter,
    addDocsBatch,
    updateDocByFilter,
    updateDocsByFilter,
    deleteDocsByIds,
    bulkWrite,
    close
}
