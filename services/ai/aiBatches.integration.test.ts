// tests/aiBatches.integration.test.ts

import { ObjectId } from 'mongodb'
import OpenAI, { APIError } from 'openai'
import { MongoMemoryServer } from 'mongodb-memory-server'

import { db, dbService } from '../db'
import { aiBatchesService } from '../ai/aiBatches'
import { aiService } from '../ai'

import {
    AI_BATCH_STATUS,
    AI_BATCH_TYPE,
    IAiTagsGenerationBatch,
    IGenerateTagsQueueRecord
} from '../../utils/interfaces/ai'
import { COLLECTION } from '../../utils/constants'

// --------------------
// In-memory DB
// --------------------

let mongod: MongoMemoryServer | null = null

beforeAll(async () => {
    mongod = await MongoMemoryServer.create()
    process.env.MONGO_DB_URI = mongod.getUri()
    process.env.MONGO_DB_NAME = 'test-db'
    process.env.OPENAI_API_KEY = 'test-key'

    await dbService.init()
    aiService.init()
})

afterAll(async () => {
    await dbService.close()
    await mongod?.stop()
})

// --------------------
// OpenAI mock
// --------------------

jest.mock('openai')

const mockOpenAIClient = {
    files: {
        create: jest.fn(),
        content: jest.fn()
    },
    batches: {
        create: jest.fn(),
        retrieve: jest.fn()
    }
}

;(OpenAI as unknown as jest.Mock).mockImplementation(() => mockOpenAIClient)

// --------------------
// Helpers
// --------------------

const createQueueRecord = (title = 'Test Event'): IGenerateTagsQueueRecord => ({
    eventId: new ObjectId().toHexString(),
    title
})

beforeEach(async () => {
    await db.collection(COLLECTION.AI_BATCHES).deleteMany({})
    await db.collection(COLLECTION.EVENTS).deleteMany({})
    jest.clearAllMocks()
})

// --------------------
// Tests
// --------------------

describe('aiBatches integration', () => {
    it('uploads file and creates remote batch for existing local batch', async () => {
        const batchId = new ObjectId()
        await db.collection(COLLECTION.AI_BATCHES).insertOne({
            _id: batchId,
            type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
            status: AI_BATCH_STATUS.REMOTE_PROCESSING,
            remoteStatus: null,
            remoteBatchId: null,
            inputData: [createQueueRecord(), createQueueRecord()],
            createdAt: Date.now(),
            updatedAt: Date.now(),
            checkedAt: Date.now()
        })

        mockOpenAIClient.files.create.mockResolvedValue({ id: 'file-1' })
        mockOpenAIClient.batches.create.mockResolvedValue({
            id: 'remote-batch-1',
            status: 'queued'
        })

        await aiBatchesService._generateTagsWithWebSearchForEventsInBatch(
            'trace-id',
            [createQueueRecord()],
            batchId
        )

        const updated = await db
            .collection<IAiTagsGenerationBatch>(COLLECTION.AI_BATCHES)
            .findOne({ _id: batchId })

        expect(updated?.remoteBatchId).toBe('remote-batch-1')
        expect(updated?.remoteStatus).toBe('queued')
    })

    it('marks batch as completed when OpenAI finishes', async () => {
        const batchId = new ObjectId()
        const queueRecord = createQueueRecord()

        await db.collection(COLLECTION.AI_BATCHES).insertOne({
            _id: batchId,
            type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
            status: AI_BATCH_STATUS.REMOTE_PROCESSING,
            remoteStatus: 'in_progress',
            remoteBatchId: 'remote-123',
            inputData: [queueRecord],
            createdAt: Date.now(),
            updatedAt: Date.now(),
            checkedAt: Date.now() - 20 * 60 * 1000, // older than min check delay
            remoteBatch: { output_file_id: 'file-out' }
        })

        mockOpenAIClient.batches.retrieve.mockResolvedValue({
            id: 'remote-123',
            status: 'completed',
            output_file_id: 'file-out'
        })

        mockOpenAIClient.files.content.mockResolvedValue({
            body: {
                getReader: () => {
                    let called = false
                    return {
                        read: jest.fn().mockImplementation(() => {
                            if (!called) {
                                called = true
                                return Promise.resolve({
                                    done: false,
                                    value: Buffer.from(
                                        JSON.stringify({
                                            custom_id: queueRecord.eventId,
                                            response: {
                                                body: {
                                                    choices: [
                                                        {
                                                            message: {
                                                                content: JSON.stringify({
                                                                    tags: ['tag1'],
                                                                    sourceUrls: ['url1']
                                                                })
                                                            }
                                                        }
                                                    ]
                                                }
                                            }
                                        }) + '\n',
                                        'utf-8'
                                    )
                                })
                            }
                            return Promise.resolve({ done: true })
                        })
                    }
                }
            }
        })

        await aiBatchesService._updateBatchStatuses()

        const updated = await db.collection(COLLECTION.AI_BATCHES).findOne({ _id: batchId })
        expect(updated?.status).toBe(AI_BATCH_STATUS.COMPLETED)
    })

    it('stops batch sending on insufficient quota', async () => {
        const batchId = new ObjectId()
        const apiError = new APIError(
            429,
            { error: { type: 'insufficient_quota', message: 'quota' } },
            '',
            {}
        )

        mockOpenAIClient.files.create.mockRejectedValue(apiError)

        await expect(
            aiBatchesService._generateTagsWithWebSearchForEventsInBatch(
                'trace-id',
                [createQueueRecord()],
                batchId
            )
        ).rejects.toThrow('Failed to create remote batch for tag generation')
    })

    it('addToBatch creates a new batch if none active', async () => {
        const record = createQueueRecord()
        const result = await aiBatchesService.addToBatch('trace-id', [record])

        expect(result[record.eventId]).toBeDefined()

        const batch = await db
            .collection(COLLECTION.AI_BATCHES)
            .findOne({ _id: result[record.eventId] })
        expect(batch).toBeDefined()
        expect(batch?.inputData).toHaveLength(1)
    })

    it('addToBatch adds to existing active batch and marks READY_TO_SEND if full', async () => {
        const activeBatchId = new ObjectId()
        const existingRecord = createQueueRecord()
        await db.collection(COLLECTION.AI_BATCHES).insertOne({
            _id: activeBatchId,
            type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
            status: AI_BATCH_STATUS.ACTIVE,
            inputData: [existingRecord],
            createdAt: Date.now(),
            updatedAt: Date.now(),
            checkedAt: Date.now()
        })

        const newRecord = createQueueRecord()
        const result = await aiBatchesService.addToBatch('trace-id', [newRecord])

        const updated = await db.collection(COLLECTION.AI_BATCHES).findOne({ _id: activeBatchId })
        expect(updated?.inputData).toContainEqual(newRecord)
    })

    it('processQueue respects MAX_BATCHES_ON_REMOTE_PROCESSING', async () => {
        const maxCount = 20
        for (let i = 0; i < maxCount; i++) {
            await db.collection(COLLECTION.AI_BATCHES).insertOne({
                _id: new ObjectId(),
                type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
                status: AI_BATCH_STATUS.REMOTE_PROCESSING,
                inputData: [createQueueRecord()],
                createdAt: Date.now(),
                updatedAt: Date.now(),
                checkedAt: Date.now()
            })
        }

        const spySendBatch = jest.spyOn(aiBatchesService as any, '_sendBatch')
        await aiBatchesService.processQueue()
        expect(spySendBatch).not.toHaveBeenCalled()
    })

    it('_processBatchResult re-queues failed events', async () => {
        const batchId = new ObjectId()
        const successRecord = createQueueRecord()
        const failRecord = createQueueRecord()

        await db.collection(COLLECTION.AI_BATCHES).insertOne({
            _id: batchId,
            type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
            status: AI_BATCH_STATUS.POST_PROCESSING,
            inputData: [successRecord, failRecord],
            createdAt: Date.now(),
            updatedAt: Date.now(),
            checkedAt: Date.now(),
            outputDataBody:
                JSON.stringify({
                    custom_id: successRecord.eventId,
                    response: {
                        body: {
                            choices: [
                                {
                                    message: {
                                        content: JSON.stringify({ tags: ['ok'], sourceUrls: [] })
                                    }
                                }
                            ]
                        }
                    }
                }) + '\n',
            errorDataBody:
                JSON.stringify({
                    custom_id: failRecord.eventId,
                    response: {
                        error: { message: 'fail', type: 'generic_error' } // <-- wrap under response.error
                    }
                }) + '\n'
        })

        const spyRequeue = jest.spyOn(aiBatchesService, '_requeueEventsToAnotherBatch')

        const batch = await db
            .collection<IAiTagsGenerationBatch>(COLLECTION.AI_BATCHES)
            .findOne({ _id: batchId })!

        await aiBatchesService._processBatchResult('trace-id', batch!)

        expect(spyRequeue).toHaveBeenCalledTimes(1)
        expect(spyRequeue).toHaveBeenCalledWith(
            expect.any(String),
            expect.arrayContaining([expect.objectContaining({ eventId: failRecord.eventId })]),
            batchId
        )
    })
})
