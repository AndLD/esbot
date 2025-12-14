import { ObjectId } from 'mongodb'
import { aiBatchesService } from './aiBatches'
import { db, dbService } from '../db'
import { aiService } from '.'
import { eventsService } from '../events'
import { getLoggerJson, getTraceId } from '../../utils/logger'
import {
    AI_BATCH_STATUS,
    AI_BATCH_TYPE,
    IAiTagsGenerationBatch,
    IGenerateTagsQueueRecord
} from '../../utils/interfaces/ai'
import { toFile, APIError } from 'openai'
import { Utils } from '../../utils/utils'
import { AI_BATCH_MAX_SIZE } from '../../utils/constants'

const validEventId1 = new ObjectId().toHexString()
const validEventId2 = new ObjectId().toHexString()
const validEventId3 = new ObjectId().toHexString()

/* ============================
   SHARED MOCK REFERENCES
============================ */

let mockCollection: any
let mockOpenAIClient: any

/* ============================
   MODULE MOCKS (HOISTED)
============================ */

jest.mock('../../utils/logger', () => ({
    getLogger: jest.fn().mockReturnValue({
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn()
    }),
    getLoggerJson: jest.fn().mockReturnValue({
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn()
    }),
    getTraceId: jest.fn().mockReturnValue('test-trace-id')
}))

jest.mock('../db', () => ({
    db: {
        collection: jest.fn(() => mockCollection)
    },
    dbService: {
        getDocsByFilter: jest.fn(),
        getDocsCountByFilter: jest.fn(),
        updateDocByFilter: jest.fn(),
        bulkWrite: jest.fn()
    }
}))

jest.mock('.', () => ({
    aiService: {
        getClient: jest.fn(() => mockOpenAIClient),
        processAiGenerateTagsWithWebSearchResult: jest.fn()
    },
    AI_INSTRUCTIONS: {
        GENERATE_TAGS_WITH_WEB_SEARCH: 'test-instructions'
    },
    WEB_SEARCH_TOOL: {}
}))

jest.mock('../events', () => ({
    eventsService: {
        bulkUpdateEvents: jest.fn()
    }
}))

jest.mock('../../utils/utils', () => ({
    Utils: {
        chunkArray: jest.fn((arr, size) => {
            const chunks = []
            for (let i = 0; i < arr.length; i += size) {
                chunks.push(arr.slice(i, i + size))
            }
            return chunks
        }),
        sleep: jest.fn().mockResolvedValue(undefined)
    }
}))

jest.mock('openai', () => {
    const originalModule = jest.requireActual('openai')
    return {
        ...originalModule,
        toFile: jest.fn().mockResolvedValue('mock-file'),
        APIError: originalModule.APIError
    }
})

/* ============================
   TEST HELPERS
============================ */

const logger = getLoggerJson('services/aiBatches')

const createMockBatch = (overrides: Partial<IAiTagsGenerationBatch>): IAiTagsGenerationBatch => {
    const now = Date.now()
    return {
        _id: new ObjectId(),
        type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
        status: AI_BATCH_STATUS.ACTIVE,
        remoteStatus: null,
        remoteBatchId: null,
        createdAt: now,
        updatedAt: now,
        checkedAt: now,
        inputData: [],
        ...overrides
    }
}

/* ============================
   GLOBAL SETUP
============================ */

beforeEach(() => {
    mockCollection = {
        findOne: jest.fn(),
        insertOne: jest.fn().mockResolvedValue({
            insertedId: new ObjectId('507f1f77bcf86cd799439011')
        }),
        updateMany: jest.fn()
    }

    mockOpenAIClient = {
        files: {
            create: jest.fn(),
            content: jest.fn()
        },
        batches: {
            create: jest.fn(),
            retrieve: jest.fn()
        }
    }

    jest.useFakeTimers()
    aiBatchesService._setQueueTimeout(setInterval(() => {}, 1000))
})

afterEach(() => {
    jest.useRealTimers()
    aiBatchesService._setQueueTimeout(null)
})

/* ============================
   TESTS
============================ */

describe('aiBatchesService', () => {
    beforeEach(() => {
        jest.clearAllMocks()
    })

    afterEach(() => {
        jest.useRealTimers()
    })

    describe('_setError', () => {
        it('should update batch status to ERROR and log the error message', async () => {
            const batchId = new ObjectId()
            const error = new Error('Test error')
            await aiBatchesService._setError('test-trace-id', batchId, error)

            expect(dbService.updateDocByFilter).toHaveBeenCalledWith(
                'aiBatches',
                { _id: batchId },
                expect.objectContaining({
                    $set: expect.objectContaining({
                        status: AI_BATCH_STATUS.ERROR,
                        error: 'Test error'
                    })
                })
            )
            expect(logger.error).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: `Batch ${batchId} set to ERROR state: Test error`
            })
        })
    })

    describe('addToBatch', () => {
        it('should add records to an existing active batch', async () => {
            const activeBatch = createMockBatch({ inputData: [{ eventId: validEventId1 } as any] })
            const newRecords = [{ eventId: validEventId2 }, { eventId: validEventId3 }]

            mockCollection.findOne.mockResolvedValue(activeBatch)

            await aiBatchesService.addToBatch(
                'test-trace-id',
                newRecords as IGenerateTagsQueueRecord[]
            )

            expect(dbService.updateDocByFilter).toHaveBeenCalled()
        })

        it('should create a new batch if no active batch exists', async () => {
            mockCollection.findOne.mockResolvedValue(null)
            mockCollection.insertOne.mockResolvedValue({ insertedId: new ObjectId() })

            const newRecords = [{ eventId: validEventId1 }] as IGenerateTagsQueueRecord[]
            await aiBatchesService.addToBatch('test-trace-id', newRecords)

            expect(mockCollection.insertOne).toHaveBeenCalled()
        })

        it('should create multiple new batches if records exceed max size', async () => {
            mockCollection.findOne.mockResolvedValue(null)
            jest.mocked(dbService.bulkWrite).mockResolvedValue({
                insertedIds: [new ObjectId(), new ObjectId()]
            } as any)

            const newRecords = Array(AI_BATCH_MAX_SIZE * 1.5).fill({} as any)
            await aiBatchesService.addToBatch('test-trace-id', newRecords)

            expect(dbService.bulkWrite).toHaveBeenCalledTimes(1)
        })
    })

    describe('processQueue', () => {
        it('should not process if remote processing limit is reached', async () => {
            jest.mocked(dbService.getDocsCountByFilter).mockResolvedValue(20)
            await aiBatchesService.processQueue()
            expect(logger.info).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: 'Skipping queue processing as 20 batches are already in remote processing.'
            })
        })

        it('should send a single ready batch', async () => {
            const batch = createMockBatch({})
            jest.mocked(dbService.getDocsCountByFilter).mockResolvedValue(0)
            jest.mocked(dbService.getDocsByFilter).mockResolvedValue([batch])
            jest.mocked(mockOpenAIClient.files.create).mockResolvedValue({ id: 'file-123' })
            jest.mocked(mockOpenAIClient.batches.create).mockResolvedValue({
                id: 'batch-123',
                status: 'queued'
            })

            await aiBatchesService.processQueue()

            expect(logger.info).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: `Sending batch ${batch._id} for processing.`
            })
            expect(mockOpenAIClient.batches.create).toHaveBeenCalledTimes(1)
        })

        it('should send multiple ready batches up to the limit', async () => {
            const batches = [createMockBatch({}), createMockBatch({}), createMockBatch({})]
            jest.mocked(dbService.getDocsCountByFilter).mockResolvedValue(0)
            jest.mocked(dbService.getDocsByFilter).mockResolvedValue(batches)
            jest.mocked(mockOpenAIClient.files.create).mockResolvedValue({ id: 'file-123' })
            jest.mocked(mockOpenAIClient.batches.create).mockResolvedValue({
                id: 'batch-123',
                status: 'queued'
            })

            await aiBatchesService.processQueue()

            const infoCalls = jest.mocked(logger.info).mock.calls

            for (const batch of batches) {
                expect(infoCalls.some(([arg]) => arg.message?.includes(batch._id.toString()))).toBe(
                    true
                )
            }
            expect(mockOpenAIClient.batches.create).toHaveBeenCalledTimes(3)
            expect(jest.mocked(Utils.sleep)).toHaveBeenCalledTimes(2)
        })

        it('should do nothing if no batches are ready to send', async () => {
            jest.mocked(dbService.getDocsCountByFilter).mockResolvedValue(0)
            jest.mocked(dbService.getDocsByFilter).mockResolvedValue([])

            await aiBatchesService.processQueue()

            expect(logger.info).not.toHaveBeenCalled()
            expect(mockOpenAIClient.batches.create).not.toHaveBeenCalled()
        })
    })

    describe('_updateBatchStatuses', () => {
        it('should update batch statuses and process completed batches', async () => {
            const localBatch = createMockBatch({
                remoteBatchId: 'remote-123',
                remoteStatus: 'validating',
                remoteBatch: { output_file_id: 'file-1', error_file_id: 'file-2' } as any,
                inputData: [{ eventId: validEventId1 } as any]
            })
            const remoteBatch = {
                id: 'remote-123',
                status: 'completed',
                output_file_id: 'file-out-123'
            }
            jest.mocked(dbService.getDocsByFilter).mockResolvedValue([localBatch])
            jest.mocked(mockOpenAIClient.batches.retrieve).mockResolvedValue(remoteBatch)
            jest.mocked(mockOpenAIClient.files.content).mockResolvedValue({
                body: {
                    getReader: () => ({
                        read: jest
                            .fn()
                            .mockResolvedValueOnce({
                                done: false,
                                value: new TextEncoder().encode(
                                    JSON.stringify({
                                        custom_id: validEventId1,
                                        response: {
                                            body: {
                                                choices: [
                                                    {
                                                        message: {
                                                            content: JSON.stringify({
                                                                tags: ['#tag1'],
                                                                sourceUrls: ['http://a.com']
                                                            })
                                                        }
                                                    }
                                                ]
                                            }
                                        }
                                    })
                                )
                            })
                            .mockResolvedValueOnce({ done: true })
                    })
                }
            })

            await aiBatchesService._updateBatchStatuses()

            expect(aiService.processAiGenerateTagsWithWebSearchResult).toHaveBeenCalled()
        })

        it('should handle failed batches and requeue events', async () => {
            const localBatch = createMockBatch({
                remoteBatchId: 'remote-456',
                remoteStatus: 'validating',
                remoteBatch: { output_file_id: 'file-1', error_file_id: 'file-2' } as any,
                inputData: [{ eventId: validEventId1 } as any]
            })
            const remoteBatch = { id: 'remote-456', status: 'failed' }
            jest.mocked(dbService.getDocsByFilter).mockResolvedValue([localBatch])
            jest.mocked(mockOpenAIClient.batches.retrieve).mockResolvedValue(remoteBatch)

            await aiBatchesService._updateBatchStatuses()

            expect(logger.error).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: `Batch ${localBatch._id} set to ERROR state: Batch has remote status 'failed'. Re-queuing events.`
            })
            expect(logger.warn).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: `Re-queuing 1 events from batch ${localBatch._id}`
            })
        })

        it('should process a completed batch with both output and error files', async () => {
            const localBatch = createMockBatch({
                remoteBatchId: 'remote-123',
                remoteStatus: 'validating',
                inputData: [{ eventId: validEventId1 }, { eventId: validEventId2 }] as any
            })
            const remoteBatch = {
                id: 'remote-123',
                status: 'completed',
                output_file_id: 'file-out-123',
                error_file_id: 'file-err-123'
            }
            jest.mocked(dbService.getDocsByFilter).mockResolvedValue([localBatch])
            jest.mocked(mockOpenAIClient.batches.retrieve).mockResolvedValue(remoteBatch)

            const successContent = JSON.stringify({
                custom_id: validEventId1,
                response: {
                    body: {
                        choices: [
                            {
                                message: {
                                    content: JSON.stringify({
                                        tags: ['#tag1'],
                                        sourceUrls: ['http://a.com']
                                    })
                                }
                            }
                        ]
                    }
                }
            })
            const errorContent = JSON.stringify({
                custom_id: validEventId2,
                response: { body: { error: { message: 'failed' } } }
            })

            const mockReader = (content: string) => ({
                read: jest
                    .fn()
                    .mockResolvedValueOnce({
                        done: false,
                        value: new TextEncoder().encode(content)
                    })
                    .mockResolvedValueOnce({ done: true })
            })

            jest.mocked(mockOpenAIClient.files.content)
                .mockResolvedValueOnce({ body: { getReader: () => mockReader(successContent) } })
                .mockResolvedValueOnce({ body: { getReader: () => mockReader(errorContent) } })

            await aiBatchesService._updateBatchStatuses()

            expect(aiService.processAiGenerateTagsWithWebSearchResult).toHaveBeenCalled()
            expect(logger.warn).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: expect.stringContaining('Re-queuing 1 events'),
                    traceId: 'test-trace-id'
                })
            )
        })

        it('should handle expired and cancelled batches', async () => {
            const expiredBatch = createMockBatch({
                remoteBatchId: 'remote-exp',
                remoteStatus: 'in_progress',
                inputData: [{ eventId: new ObjectId().toHexString() }] as any
            })
            const cancelledBatch = createMockBatch({
                remoteBatchId: 'remote-can',
                remoteStatus: 'in_progress',
                inputData: [{ eventId: new ObjectId().toHexString() }] as any
            })

            jest.mocked(dbService.getDocsByFilter).mockResolvedValue([expiredBatch, cancelledBatch])
            jest.mocked(mockOpenAIClient.batches.retrieve)
                .mockResolvedValueOnce({ id: 'remote-exp', status: 'expired' } as any)
                .mockResolvedValueOnce({ id: 'remote-can', status: 'cancelled' } as any)

            await aiBatchesService._updateBatchStatuses()

            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: expect.stringContaining("status 'expired'"),
                    traceId: 'test-trace-id'
                })
            )
            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: expect.stringContaining("status 'cancelled'"),
                    traceId: 'test-trace-id'
                })
            )
            expect(logger.warn).toHaveBeenCalledTimes(2) // For requeueing
        })
    })

    describe('_processBatchResult', () => {
        it('should handle malformed JSON in result files and requeue affected records', async () => {
            const batch = createMockBatch({
                outputDataBody: 'this is not json',
                errorDataBody: JSON.stringify({
                    custom_id: validEventId2,
                    response: { error: { message: 'failed' } }
                }),
                inputData: [{ eventId: validEventId1 }, { eventId: validEventId2 }] as any
            })

            await aiBatchesService._processBatchResult('test-trace-id', batch)

            expect(logger.error).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: `Failed to parse line in batch result ${batch._id}: this is not json`
            })
            // Should still process the valid error file and requeue the failed record
            expect(logger.warn).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: expect.stringContaining(`Re-queuing 2 events from batch ${batch._id}`),
                    traceId: 'test-trace-id'
                })
            )
        })

        it('should handle missing records that were not in output or error files', async () => {
            const batch = createMockBatch({
                outputDataBody: JSON.stringify({
                    custom_id: validEventId1,
                    response: {
                        body: {
                            choices: [
                                {
                                    message: {
                                        content: JSON.stringify({ tags: ['#tag1'], sourceUrls: [] })
                                    }
                                }
                            ]
                        }
                    }
                }),
                inputData: [{ eventId: validEventId1 }, { eventId: validEventId2 }] as any // Event 2 is missing
            })

            await aiBatchesService._processBatchResult('test-trace-id', batch)

            expect(logger.warn).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: expect.stringContaining('Re-queuing 1 events'),
                    traceId: 'test-trace-id'
                })
            )
        })

        it('should log an error and requeue all events if no output or error data is present', async () => {
            const batch = createMockBatch({
                outputDataBody: undefined,
                errorDataBody: undefined,
                inputData: [{ eventId: validEventId1 }, { eventId: validEventId2 }] as any
            })

            await aiBatchesService._processBatchResult('test-trace-id', batch)

            expect(logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: `Batch ${batch._id} has no output or error data. Re-queuing all events.`
                })
            )
            expect(logger.warn).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: expect.stringContaining('Re-queuing 2 events')
                })
            )
        })
    })

    describe('_generateTagsWithWebSearchForEventsInBatch', () => {
        it('should throw an error if the OpenAI client is not initialized', async () => {
            jest.mocked(aiService.getClient).mockReturnValue(null)
            await expect(
                aiBatchesService._generateTagsWithWebSearchForEventsInBatch(
                    'test-trace-id',
                    [],
                    new ObjectId()
                )
            ).rejects.toThrow('OpenAI client is not initialized')
        })

        it('should create and upload a batch file to OpenAI', async () => {
            jest.mocked(aiService.getClient).mockReturnValue(mockOpenAIClient)
            const records = [
                { eventId: validEventId1, title: 'Test Event' }
            ] as IGenerateTagsQueueRecord[]
            const batchId = new ObjectId()
            jest.mocked(mockOpenAIClient.files.create).mockResolvedValue({ id: 'file-123' })
            jest.mocked(mockOpenAIClient.batches.create).mockResolvedValue({
                id: 'batch-123',
                status: 'queued'
            })

            await aiBatchesService._generateTagsWithWebSearchForEventsInBatch(
                'test-trace-id',
                records,
                batchId
            )

            expect(toFile).toHaveBeenCalled()
            expect(mockOpenAIClient.files.create).toHaveBeenCalled()
            expect(mockOpenAIClient.batches.create).toHaveBeenCalled()
            expect(logger.info).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: 'Uploaded batch file file-123'
            })
        })

        it('should handle insufficient quota errors', async () => {
            jest.mocked(aiService.getClient).mockReturnValue(mockOpenAIClient)
            const records = [
                { eventId: validEventId1, title: 'Test Event' }
            ] as IGenerateTagsQueueRecord[]
            const batchId = new ObjectId()
            const errorResponse = {
                error: {
                    message: 'Insufficient quota',
                    type: 'insufficient_quota'
                }
            }
            const apiError = new APIError(429, errorResponse, '', {})
            ;(apiError as any).type = 'insufficient_quota'
            jest.mocked(mockOpenAIClient.files.create).mockRejectedValue(apiError)

            await expect(
                aiBatchesService._generateTagsWithWebSearchForEventsInBatch(
                    'test-trace-id',
                    records,
                    batchId
                )
            ).rejects.toThrow('Failed to create remote batch for tag generation')

            expect(logger.warn).toHaveBeenCalledWith({
                traceId: 'test-trace-id',
                message: 'Stopped sending new AI batches due to insufficient quota.'
            })
        })
    })
})
