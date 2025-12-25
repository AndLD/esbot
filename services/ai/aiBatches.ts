import OpenAI, { APIError, toFile } from 'openai'
import {
    AI_BATCH_STATUS,
    AI_BATCH_TYPE,
    IAiBatchRequest,
    IAiGenerateTagsWithWebSearchResult,
    IAiTagsGenerationBatch,
    IGenerateTagsInputBody,
    IGenerateTagsQueueRecord
} from '../../utils/interfaces/ai'
import { getLoggerJson, getTraceId } from '../../utils/logger'
import {
    AI_BATCH_MIN_SIZE,
    AI_BATCH_MAX_SIZE,
    COLLECTION,
    OPENAI_MODEL,
    OPENAI_BATCH_MODE_ENABLED
} from '../../utils/constants'
import { db, dbService } from '../db'
import { eventsService } from '../events'
import { MatchKeysAndValues, ObjectId } from 'mongodb'
import {
    AI_INSTRUCTIONS,
    CATEGORIES_SUBCATEGORIES,
    Utils,
    WEB_SEARCH_TOOL
} from '../../utils/utils'
import { EVENT_STATUS, VALIDATION_REASON } from '../../utils/interfaces/events'
import { telegramService } from '../telegram'

const logger = getLoggerJson<{ batchId?: string }>('services/aiBatches')

let client: OpenAI | null = null

let queueTimeout: NodeJS.Timeout | null = null
let statusUpdateTimeout: NodeJS.Timeout | null = null
let isProcessing = false
let lastRequestTime: number | null = null

const MAX_BATCHES_TO_SEND_IN_ONE_ROW = 3
const MAX_BATCHES_ON_REMOTE_PROCESSING = 20
const MAX_BATCHES_TO_CHECK_IN_ONE_ROW = 10
const BATCHES_QUEUE_INTERVAL = 20 * 60 * 1000 // 20 min
const MIN_BATCHES_STATUS_UPDATE_DELAY = 10 * 60 * 1000 // 10 min
const BATCHES_STATUS_UPDATE_INTERVAL = 20 * 60 * 1000 // 20 min
const MAX_REMOTE_PROCESSING_WAIT_TIME = (24 + 1) * 60 * 60 * 1000 // 24+1 hours
const FORCE_QUEUE_PROCESSING_TIMEOUT = 30 * 60 * 1000 // 30 min

async function init() {
    const traceId = getTraceId()
    try {
        if (!client) {
            const apiKey = process.env.OPENAI_API_KEY

            if (!apiKey) {
                throw new Error('API key for ChatGPT is missing')
            }

            client = new OpenAI({
                apiKey
            })

            logger.info({ traceId, message: 'ChatGPT service successfully initialized' })
        }
    } catch (error) {
        logger.error({
            traceId,
            message: `Failed to initialize ChatGPT: ${(error as any).message}`
        })
        throw error
    }
}

function startQueue() {
    const traceId = getTraceId()

    if (!OPENAI_BATCH_MODE_ENABLED) {
        logger.warn({
            traceId,
            message: 'AI batches queue is disabled as OPENAI_BATCH_MODE_ENABLED is false.'
        })
        return
    }

    if (!queueTimeout) {
        queueTimeout = setInterval(aiBatchesService.processQueue, BATCHES_QUEUE_INTERVAL)
    }
    if (!statusUpdateTimeout) {
        statusUpdateTimeout = setInterval(
            aiBatchesService._updateBatchStatuses,
            BATCHES_STATUS_UPDATE_INTERVAL
        )
    }
    logger.info({ traceId, message: 'AI batches queue started.' })
}

function _setQueueTimeout(timeout: NodeJS.Timeout | null) {
    queueTimeout = timeout
}

function stopSendingNewBatches(traceId: string) {
    if (queueTimeout) {
        clearInterval(queueTimeout)
        queueTimeout = null
        logger.warn({
            traceId,
            message: 'Stopped sending new AI batches due to insufficient quota.'
        })
    }
}

function stopQueue() {
    const traceId = getTraceId()

    if (!OPENAI_BATCH_MODE_ENABLED) {
        logger.warn({
            traceId,
            message: 'AI batches queue is disabled as OPENAI_BATCH_MODE_ENABLED is false.'
        })
        return
    }

    stopSendingNewBatches(traceId)
    if (statusUpdateTimeout) {
        clearInterval(statusUpdateTimeout)
        statusUpdateTimeout = null
    }
    logger.warn({ traceId, message: 'AI batches service stopped completely.' })
}

function isBatchesQueueActive() {
    return !!queueTimeout
}
function isBatchesStatusCheckActive() {
    return !!statusUpdateTimeout
}

async function _getBatch(traceId: string, batchId: string): Promise<IAiTagsGenerationBatch | null> {
    logger.debug({ traceId, unit: _getBatch.name, message: 'Unit is called', batchId })
    const batch = await db.collection(COLLECTION.AI_BATCHES).findOne({ _id: new ObjectId(batchId) })
    return batch as IAiTagsGenerationBatch | null
}

async function _getActiveBatch(traceId: string): Promise<IAiTagsGenerationBatch | null> {
    logger.debug({ traceId, unit: _getActiveBatch.name, message: 'Unit is called' })
    const batch = await db
        .collection(COLLECTION.AI_BATCHES)
        .findOne({ status: AI_BATCH_STATUS.ACTIVE })
    return batch as IAiTagsGenerationBatch | null
}

async function _createBatch(
    traceId: string,
    generateTagsQueueRecords: IGenerateTagsQueueRecord[]
): Promise<IAiTagsGenerationBatch> {
    logger.debug({ traceId, unit: _createBatch.name, message: 'Unit is called' })

    const now = Date.now()
    const status =
        generateTagsQueueRecords.length >= AI_BATCH_MAX_SIZE
            ? AI_BATCH_STATUS.READY_TO_SEND
            : AI_BATCH_STATUS.ACTIVE
    const newBatch: Omit<IAiTagsGenerationBatch, '_id'> = {
        type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
        status,
        remoteStatus: null,
        remoteBatchId: null,
        createdAt: now,
        updatedAt: now,
        checkedAt: now,
        inputData: generateTagsQueueRecords
    }

    const result = await db
        .collection<Omit<IAiTagsGenerationBatch, '_id'>>(COLLECTION.AI_BATCHES)
        .insertOne(newBatch)

    logger.debug({
        traceId,
        message: `Created AI batch with id=${result.insertedId}`
    })

    return { ...newBatch, _id: result.insertedId }
}

async function _createBatchesInBulk(
    traceId: string,
    chunks: IGenerateTagsQueueRecord[][]
): Promise<IAiTagsGenerationBatch[]> {
    logger.debug({ traceId, unit: _createBatchesInBulk.name, message: 'Unit is called' })

    const now = Date.now()
    const newBatches: Omit<IAiTagsGenerationBatch, '_id'>[] = chunks.map((chunk) => {
        const status =
            chunk.length >= AI_BATCH_MAX_SIZE
                ? AI_BATCH_STATUS.READY_TO_SEND
                : AI_BATCH_STATUS.ACTIVE
        return {
            type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH,
            status,
            remoteStatus: null,
            remoteBatchId: null,
            createdAt: now,
            updatedAt: now,
            checkedAt: now,
            inputData: chunk
        }
    })

    const operations = newBatches.map((batch) => ({ insertOne: { document: batch } }))
    const bulkResult = await dbService.bulkWrite(COLLECTION.AI_BATCHES, operations)

    const insertedIds = bulkResult.insertedIds
    const createdBatches = newBatches.map((batch, index) => {
        return { ...batch, _id: insertedIds[index] } as IAiTagsGenerationBatch
    })

    logger.debug({
        traceId,
        message: `Created AI batches in bulk for ${chunks.length} chunks. Batch ids: [${Object.values(insertedIds).join(', ')}]`
    })

    return createdBatches
}

async function _updateBatch(
    traceId: string,
    batchId: string | ObjectId,
    updateBody: MatchKeysAndValues<IAiTagsGenerationBatch>
) {
    logger.debug({
        traceId,
        unit: _updateBatch.name,
        message: 'Unit is called',
        batchId: batchId.toString()
    })

    await dbService.updateDocByFilter(
        COLLECTION.AI_BATCHES,
        { _id: new ObjectId(batchId) },
        { $set: { ...updateBody, updatedAt: Date.now() } }
    )
}

async function _setError(traceId: string, batchId: string | ObjectId, error: Error | string) {
    logger.debug({
        traceId,
        unit: _setError.name,
        message: 'Unit is called'
    })

    const errorMessage = error instanceof Error ? error.message : error
    await _updateBatch(traceId, batchId, {
        status: AI_BATCH_STATUS.ERROR,
        error: errorMessage,
        erroredAt: Date.now()
    })
    logger.error({
        traceId,
        unit: _setError.name,
        message: `Batch ${batchId} set to ERROR state: ${errorMessage}`
    })
}

async function addToBatch(
    traceId: string,
    generateTagsQueueRecords: IGenerateTagsQueueRecord[]
): Promise<Record<string, ObjectId>> {
    logger.debug({
        traceId,
        unit: addToBatch.name,
        message: 'Unit is called'
    })

    const result: Record<string, ObjectId> = {}
    let activeBatch = await _getActiveBatch(traceId)

    if (activeBatch) {
        const availableSpace = AI_BATCH_MAX_SIZE - activeBatch.inputData.length
        const recordsToAdd = generateTagsQueueRecords.splice(0, availableSpace)

        if (recordsToAdd.length > 0) {
            activeBatch.inputData.push(...recordsToAdd)

            for (const record of recordsToAdd) {
                result[record.eventId] = activeBatch._id
            }
        }

        const needsUpdate = recordsToAdd.length > 0
        const isFull = activeBatch.inputData.length >= AI_BATCH_MAX_SIZE
        const needsStatusUpdate = isFull && activeBatch.status !== AI_BATCH_STATUS.READY_TO_SEND

        if (needsUpdate || needsStatusUpdate) {
            const updateQuery: MatchKeysAndValues<IAiTagsGenerationBatch> = {
                ...(needsUpdate && { inputData: activeBatch.inputData }),
                ...(needsStatusUpdate && { status: AI_BATCH_STATUS.READY_TO_SEND })
            }
            await _updateBatch(traceId, activeBatch._id, updateQuery)
        }

        if (isFull) {
            activeBatch = null
        }
    }

    if (generateTagsQueueRecords.length > 0) {
        const chunks = Utils.chunkArray(generateTagsQueueRecords, AI_BATCH_MAX_SIZE)

        if (chunks.length === 1) {
            const recordsForNewBatch = chunks[0]
            const newBatch = await _createBatch(traceId, recordsForNewBatch)
            for (const record of recordsForNewBatch) {
                result[record.eventId] = newBatch._id
            }
        } else if (chunks.length > 1) {
            const newBatches = await _createBatchesInBulk(traceId, chunks)
            newBatches.forEach((batch, index) => {
                const chunk = chunks[index]
                for (const record of chunk) {
                    result[record.eventId] = batch._id
                }
            })
        }
    }

    return result
}

async function _sendBatch(traceId: string, batch: IAiTagsGenerationBatch) {
    logger.info({
        traceId,
        unit: _sendBatch.name,
        message: `Unit is called: Sending batch ${batch._id} for processing.`,
        batchId: batch._id.toString()
    })

    await _updateBatch(traceId, batch._id, {
        status: AI_BATCH_STATUS.REMOTE_PROCESSING,
        inputSentAt: Date.now()
    })

    try {
        await _generateTagsWithWebSearchForEventsInBatch(traceId, batch.inputData, batch._id)
    } catch (error) {
        await _setError(traceId, batch._id, `Failed to send batch ${batch._id}: ${error}`)
    }
}

async function _getBatchesInRemoteProcessingCount(): Promise<number> {
    return dbService.getDocsCountByFilter(COLLECTION.AI_BATCHES, {
        status: AI_BATCH_STATUS.REMOTE_PROCESSING,
        inputSentAt: { $gt: Date.now() - MAX_REMOTE_PROCESSING_WAIT_TIME }
    })
}

async function _getBatchesToSend(
    limit = MAX_BATCHES_TO_SEND_IN_ONE_ROW
): Promise<IAiTagsGenerationBatch[]> {
    logger.debug({
        traceId: getTraceId(),
        unit: _getBatchesToSend.name,
        message: 'Unit is called'
    })
    if (limit <= 0) {
        return []
    }
    return await dbService.getDocsByFilter<IAiTagsGenerationBatch>(
        COLLECTION.AI_BATCHES,
        {
            $or: [
                { status: AI_BATCH_STATUS.READY_TO_SEND },
                {
                    status: AI_BATCH_STATUS.ACTIVE
                    // TODO: Remove?
                    //[`inputData.${AI_BATCH_MIN_SIZE - 1}`]: { $exists: true }
                }
            ]
        },
        {
            sort: { createdAt: 1 },
            limit
        }
    )
}

async function _getBatchesByStatus(status: AI_BATCH_STATUS): Promise<IAiTagsGenerationBatch[]> {
    return dbService.getDocsByFilter<IAiTagsGenerationBatch>(COLLECTION.AI_BATCHES, {
        status
    })
}

async function processQueue(force = false) {
    const traceId = getTraceId()
    logger.debug({ traceId, unit: processQueue.name, message: 'Unit is called' })
    if (isProcessing) {
        logger.warn({
            traceId,
            message: 'AI batches queue processing is already in progress. Skipping this run.'
        })
        return
    }
    isProcessing = true
    try {
        const processingCount = await _getBatchesInRemoteProcessingCount()

        if (processingCount >= MAX_BATCHES_ON_REMOTE_PROCESSING) {
            logger.info({
                traceId,
                message: `Skipping queue processing as ${processingCount} batches are already in remote processing.`
            })
            return
        }

        const maxLimit = MAX_BATCHES_ON_REMOTE_PROCESSING - processingCount
        const limit = Math.min(MAX_BATCHES_TO_SEND_IN_ONE_ROW, maxLimit)
        const batchesToSend = await _getBatchesToSend(limit)

        if (batchesToSend.length > 0) {
            for (const batch of batchesToSend) {
                if (
                    force ||
                    batch.inputData.length >= AI_BATCH_MIN_SIZE ||
                    (Date.now() - batch.createdAt >= FORCE_QUEUE_PROCESSING_TIMEOUT &&
                        batch.inputData.length >= 10)
                ) {
                    await _sendBatch(traceId, batch)
                    if (batchesToSend.indexOf(batch) < batchesToSend.length - 1) {
                        logger.debug({
                            traceId,
                            message: 'Waiting 3s before sending next batch...'
                        })
                        await Utils.sleep(3000)
                    }
                }
            }
        }
    } finally {
        isProcessing = false
    }
}

async function _getRemoteBatch(remoteBatchId: string) {
    if (!client) {
        throw new Error('OpenAI client is not initialized')
    }
    return await client.batches.retrieve(remoteBatchId)
}

async function _cancelRemoteBatch(remoteBatchId: string) {
    if (!client) {
        throw new Error('OpenAI client is not initialized')
    }
    return await client.batches.cancel(remoteBatchId)
}

async function _getRemoteBatches(remoteBatchIds: string[]) {
    logger.debug({
        traceId: getTraceId(),
        unit: _getRemoteBatches.name,
        message: 'Unit is called'
    })
    // TODO [Scaling optimization]: Prevent 429 error or kind of this, in case many items in remoteBatchIds array
    const promises = remoteBatchIds.map((id) => _getRemoteBatch(id))
    return await Promise.all(promises)
}

async function _updateBatchStatuses(force = false) {
    const traceId = getTraceId()
    logger.debug({ traceId, unit: _updateBatchStatuses.name, message: 'Unit is called' })
    const minCheckTimeThreshold = Date.now() - MIN_BATCHES_STATUS_UPDATE_DELAY
    const batches = await dbService.getDocsByFilter<IAiTagsGenerationBatch>(
        COLLECTION.AI_BATCHES,
        {
            status: AI_BATCH_STATUS.REMOTE_PROCESSING,
            remoteBatchId: { $ne: null },
            ...(!force && { checkedAt: { $lt: minCheckTimeThreshold } })
        },
        {
            sort: { createdAt: 1 },
            limit: MAX_BATCHES_TO_CHECK_IN_ONE_ROW
        }
    )

    if (batches.length === 0) {
        return
    }

    const batchIdsToUpdate = batches.map((b) => b._id)
    await db
        .collection(COLLECTION.AI_BATCHES)
        .updateMany({ _id: { $in: batchIdsToUpdate } }, { $set: { checkedAt: Date.now() } })

    const remoteBatches = await _getRemoteBatches(
        batches.map((b) => b.remoteBatchId).filter(Boolean) as string[]
    )

    for (const remoteBatch of remoteBatches) {
        const localBatch = batches.find((b) => b.remoteBatchId === remoteBatch.id)
        if (
            localBatch &&
            (localBatch.remoteStatus !== remoteBatch.status ||
                (localBatch.remoteStatus === 'completed' &&
                    !(localBatch.outputDataBody || localBatch.errorDataBody)))
        ) {
            await _updateBatch(traceId, localBatch._id, {
                remoteStatus: remoteBatch.status,
                remoteBatch
            })

            localBatch.remoteStatus = remoteBatch.status
            localBatch.remoteBatch = remoteBatch

            switch (remoteBatch.status) {
                case 'completed':
                    const batchWithResult = await _getBatchResult(traceId, localBatch)
                    await _processBatchResult(traceId, batchWithResult)
                    break
                case 'failed':
                case 'expired':
                case 'cancelled':
                    await _setError(
                        traceId,
                        localBatch._id,
                        `Batch has remote status '${remoteBatch.status}'. Re-queuing events.`
                    )
                    await _requeueEventsToAnotherBatch(
                        traceId,
                        localBatch.inputData,
                        localBatch._id
                    )
                    break
            }
        }
    }
}

async function _downloadAndParseFileById(fileId: string): Promise<string> {
    logger.debug({
        traceId: getTraceId(),
        unit: _downloadAndParseFileById.name,
        message: 'Unit is called'
    })
    if (!client) {
        throw new Error('OpenAI client is not initialized')
    }
    const fileResponse = await client.files.content(fileId)

    return Buffer.from(await fileResponse.arrayBuffer()).toString('utf-8')
}

async function _getBatchResult(
    traceId: string,
    batch: IAiTagsGenerationBatch
): Promise<IAiTagsGenerationBatch> {
    logger.debug({
        traceId,
        unit: _getBatchResult.name,
        message: 'Unit is called',
        batchId: batch._id.toString()
    })
    if (!batch.remoteBatch) {
        const error = new Error(`Batch ${batch._id} has no remote batch data.`)
        await _setError(traceId, batch._id, error)
        throw error
    }

    const { output_file_id, error_file_id } = batch.remoteBatch

    if (!output_file_id && !error_file_id) {
        const error = new Error(`Batch ${batch._id} has no output or error file ID.`)
        await _setError(traceId, batch._id, error)
        throw error
    }

    try {
        const now = Date.now()

        const outputDataBody = output_file_id
            ? await _downloadAndParseFileById(output_file_id)
            : undefined
        const errorDataBody = error_file_id
            ? await _downloadAndParseFileById(error_file_id)
            : undefined

        const updatePayload: MatchKeysAndValues<IAiTagsGenerationBatch> = {
            status: AI_BATCH_STATUS.POST_PROCESSING,
            outputReceivedAt: now,
            ...(outputDataBody && { outputDataBody }),
            ...(errorDataBody && { errorDataBody })
        }

        await _updateBatch(traceId, batch._id, updatePayload)

        if (outputDataBody) {
            batch.outputDataBody = outputDataBody
        }
        if (errorDataBody) {
            batch.errorDataBody = errorDataBody
        }
        batch.status = AI_BATCH_STATUS.POST_PROCESSING
        batch.outputReceivedAt = now

        return batch
    } catch (error) {
        await _setError(traceId, batch._id, error as Error)
        throw error
    }
}

async function _processBatchResult(traceId: string, batch: IAiTagsGenerationBatch) {
    logger.debug({
        traceId,
        unit: _processBatchResult.name,
        message: 'Unit is called',
        batchId: batch._id.toString()
    })
    if (!batch.outputDataBody && !batch.errorDataBody) {
        logger.error({
            traceId,
            message: `Batch ${batch._id} has no output or error data. Re-queuing all events.`
        })
        await _requeueEventsToAnotherBatch(traceId, batch.inputData, batch._id)
        await _setError(traceId, batch._id, `Batch ${batch._id} has no output or error data.`)
        return
    }

    const successfulTagsByIds: Record<string, string[]> = {}
    const successfulSourceUrlsByIds: Record<string, string[]> = {}
    const failedRecords: IGenerateTagsQueueRecord[] = []
    const processedCustomIds = new Set<string>()

    const originalRecordsByEventId = batch.inputData.reduce(
        (acc, record) => {
            acc[record.eventId] = record
            return acc
        },
        {} as Record<string, IGenerateTagsQueueRecord>
    )

    if (batch.outputDataBody) {
        const lines = batch.outputDataBody.trim().split('\n')
        for (const line of lines) {
            try {
                const parsedLine = JSON.parse(line)
                const customId = parsedLine.custom_id
                processedCustomIds.add(customId)

                if (parsedLine.response.body.choices[0].message.content) {
                    const content = JSON.parse(parsedLine.response.body.choices[0].message.content)
                    successfulTagsByIds[customId] = content.tags
                    successfulSourceUrlsByIds[customId] = content.sourceUrls
                } else {
                    logger.warn({
                        traceId,
                        message: `Request ${customId} in batch ${batch._id} has no content in success response. Re-queuing.`
                    })
                    if (originalRecordsByEventId[customId]) {
                        failedRecords.push(originalRecordsByEventId[customId])
                    }
                }
            } catch (error) {
                logger.error({
                    traceId,
                    message: `Failed to parse line in batch result ${batch._id}: ${line}`
                })
            }
        }
    }

    if (batch.errorDataBody) {
        const errorLines = batch.errorDataBody.trim().split('\n')
        for (const line of errorLines) {
            try {
                const parsedLine = JSON.parse(line)
                const customId = parsedLine.custom_id
                processedCustomIds.add(customId)

                const error = parsedLine.response.body?.error || parsedLine.response.error

                if (error) {
                    const index = errorLines.indexOf(line)
                    if (index % 100 === 0) {
                        logger.error({
                            traceId,
                            message: `Request [${index}] ${customId} in batch ${batch._id} failed: ${error.message}`
                        })
                    }
                    if (error.type === 'insufficient_quota') {
                        stopSendingNewBatches(traceId)
                    }
                    if (originalRecordsByEventId[customId]) {
                        failedRecords.push(originalRecordsByEventId[customId])
                    }
                } else {
                    logger.warn({
                        traceId,
                        message: `Request ${customId} from error file for batch ${batch._id} does not contain an error object. Re-queuing.`
                    })
                    if (originalRecordsByEventId[customId]) {
                        failedRecords.push(originalRecordsByEventId[customId])
                    }
                }
            } catch (error) {
                logger.error({
                    traceId,
                    message: `Failed to parse line in batch error result ${batch._id}: ${line}`
                })
            }
        }
    }

    // Process successful records
    const successfulQueueRecords = batch.inputData.filter((r) => successfulTagsByIds[r.eventId])
    if (successfulQueueRecords.length > 0) {
        await aiBatchesService._processAiGenerateTagsWithWebSearchResult(
            traceId,
            successfulQueueRecords,
            {
                aiTagsByIds: successfulTagsByIds,
                aiTagsSourceUrlsByIds: successfulSourceUrlsByIds
            }
        )
    }

    if (failedRecords.length) {
        if (failedRecords.length === batch.inputData.length) {
            logger.warn({ traceId, message: 'All requests failed!', batchId: batch._id.toString() })
        }
        await _setError(
            traceId,
            batch._id,
            `Found ${failedRecords.length} failed records in batch ${batch._id.toString()}`
        )
        // TODO AL: Uncomment after dubugging finished and first AI batches stable version achieved
        // const eventIds = failedRecords.map((record) => record.eventId)
        // await eventsService.unsetAiTagsBatchId(eventIds)
    }

    const missingRecords = batch.inputData.filter(
        (record) => !processedCustomIds.has(record.eventId)
    )
    const recordsToRequeue = [/* ...failedRecords, */ ...missingRecords]

    if (recordsToRequeue.length > 0) {
        await _requeueEventsToAnotherBatch(traceId, recordsToRequeue, batch._id)
    }

    if (!failedRecords.length) {
        await _updateBatch(traceId, batch._id, { status: AI_BATCH_STATUS.COMPLETED })
    }
}

async function _requeueEventsToAnotherBatch(
    traceId: string,
    recordsToRequeue: IGenerateTagsQueueRecord[],
    batchId?: string | ObjectId
) {
    logger.debug({
        traceId,
        unit: _requeueEventsToAnotherBatch.name,
        message: 'Unit is called',
        batchId: batchId?.toString()
    })
    if (recordsToRequeue.length > 0) {
        logger.warn({
            traceId,
            message: `Re-queuing ${
                recordsToRequeue.length
            } events${batchId ? ` from batch ${batchId}` : ''}`
        })
        const newBatchIdsByEventId = await aiBatchesService.addToBatch(traceId, recordsToRequeue)

        const eventsByNewBatchId: { [key: string]: ObjectId[] } = {}
        for (const eventId in newBatchIdsByEventId) {
            const newBatchId = newBatchIdsByEventId[eventId]
            if (newBatchId) {
                const newBatchIdStr = newBatchId.toHexString()
                if (!eventsByNewBatchId[newBatchIdStr]) {
                    eventsByNewBatchId[newBatchIdStr] = []
                }
                eventsByNewBatchId[newBatchIdStr].push(new ObjectId(eventId))
            }
        }

        const eventUpdates = Object.entries(eventsByNewBatchId).map(([newBatchIdStr, eventIds]) => {
            return {
                updateMany: {
                    filter: { _id: { $in: eventIds } },
                    update: { $set: { aiTagsBatchId: new ObjectId(newBatchIdStr) } }
                }
            }
        })

        if (eventUpdates.length > 0) {
            await eventsService.bulkUpdateEvents(eventUpdates)
        }
    }
}

async function _generateTagsWithWebSearchForEventsInBatch(
    traceId: string,
    generateTagsQueueRecords: IGenerateTagsQueueRecord[],
    batchId: string | ObjectId
) {
    logger.debug({
        traceId,
        unit: _generateTagsWithWebSearchForEventsInBatch.name,
        message: 'Unit is called',
        batchId: batchId.toString()
    })

    if (!client) {
        throw new Error('OpenAI client is not initialized')
    }

    try {
        const batchRequests: IAiBatchRequest[] = generateTagsQueueRecords.map((queueRecord) => {
            const eventDetails: IGenerateTagsInputBody = {
                title: queueRecord.title
            }
            if (queueRecord.description) {
                eventDetails.description = queueRecord.description
            }
            if (queueRecord.tags) {
                eventDetails.tags = queueRecord.tags
            }
            if (queueRecord.category) {
                eventDetails.category = queueRecord.category
            }

            const prompt = `\`\`\`${JSON.stringify(eventDetails)}\`\`\``

            return {
                custom_id: queueRecord.eventId,
                method: 'POST',
                url: '/v1/responses',
                body: {
                    model: OPENAI_MODEL,
                    instructions: AI_INSTRUCTIONS.GENERATE_TAGS_WITH_WEB_SEARCH,
                    input: prompt,
                    tools: [WEB_SEARCH_TOOL],
                    tool_choice: { type: 'web_search_preview' }
                }
            }
        })

        const jsonl = batchRequests.map((batchRequest) => JSON.stringify(batchRequest)).join('\n')

        // TODO: Save jsonl string to IAiBatch.inputDataBody?

        const file = await client.files.create({
            file: await toFile(Buffer.from(jsonl, 'utf-8'), `batch_${crypto.randomUUID()}.jsonl`),
            purpose: 'batch'
        })

        logger.info({ traceId, message: `Uploaded batch file ${file.id}` })

        const batch = await client.batches.create({
            input_file_id: file.id,
            endpoint: '/v1/responses',
            completion_window: '24h'
        })

        logger.info({
            traceId,
            message: `Remote Batch ${batch.id} created. Status: ${batch.status}`
        })

        await _updateBatch(traceId, batchId, {
            remoteBatchId: batch.id,
            remoteStatus: batch.status,
            remoteBatch: batch
        })
    } catch (error) {
        if (error instanceof APIError && error.type === 'insufficient_quota') {
            stopSendingNewBatches(traceId)
        }
        throw new Error(
            `Failed to create remote batch for tag generation: ${(error as any).message}`
        )
    }
}

async function getAllBatches(limit?: number): Promise<IAiTagsGenerationBatch[]> {
    logger.debug({
        traceId: getTraceId(),
        unit: getAllBatches.name,
        message: 'Unit is called'
    })
    return dbService.getDocsByFilter<IAiTagsGenerationBatch>(
        COLLECTION.AI_BATCHES,
        {},
        {
            sort: { createdAt: -1 },
            ...(limit && { limit })
        }
    )
}

async function countAllBatches(): Promise<number> {
    return dbService.getDocsCountByFilter(COLLECTION.AI_BATCHES, {})
}

async function _cancelBatch(batch: IAiTagsGenerationBatch, shouldRequeueBatch = false) {
    const traceId = getTraceId()
    logger.debug({
        traceId,
        unit: _cancelBatch.name,
        message: 'Unit is called',
        batchId: batch._id.toString()
    })

    if (batch.status !== AI_BATCH_STATUS.REMOTE_PROCESSING) {
        logger.warn({
            traceId,
            message: `Batch cancellation rejected. Batch status is ${batch.status}. Only batches with ${AI_BATCH_STATUS.REMOTE_PROCESSING} status can be cancelled.`
        })
        return null
    }

    if (batch.remoteBatchId) {
        await _cancelRemoteBatch(batch.remoteBatchId)
    }

    await _updateBatch(traceId, batch._id, {
        status: AI_BATCH_STATUS.CANCELLED,
        updatedAt: Date.now()
    })

    if (shouldRequeueBatch) {
        await _requeueEventsToAnotherBatch(traceId, batch.inputData, batch._id)
        return null
    } else {
        const eventIds = batch.inputData.map((record) => record.eventId)
        await eventsService.unsetAiTagsBatchId(eventIds)
        return eventIds
    }
}

async function cancelAllBatches() {
    const traceId = getTraceId()
    logger.debug({ traceId, unit: cancelAllBatches.name, message: 'Unit is called' })
    const batches = await _getBatchesByStatus(AI_BATCH_STATUS.REMOTE_PROCESSING)
    const eventsToRequeue = []

    const chunks = Utils.chunkArray(batches, 10)

    for (const chunk of chunks) {
        const promises = chunk.map((batch) => _cancelBatch(batch))
        const chunkResults = await Promise.all(promises)
        for (const result of chunkResults) {
            if (result) {
                eventsToRequeue.push(...result)
            }
        }

        if (chunks.indexOf(chunk) < chunks.length - 1) {
            await Utils.sleep(2000)
        }
    }

    return eventsToRequeue
}

async function cancelBatchById(batchId: string) {
    const traceId = getTraceId()
    logger.debug({ traceId, unit: cancelBatchById.name, message: 'Unit is called' })
    const batch = await _getBatch(traceId, batchId)
    if (batch) {
        return await _cancelBatch(batch)
    }
    return null
}

async function _processAiGenerateTagsWithWebSearchResult(
    traceId: string,
    eventsForAi: IGenerateTagsQueueRecord[],
    aiTagsResult: IAiGenerateTagsWithWebSearchResult
) {
    const { aiTagsByIds, aiTagsSourceUrlsByIds } = aiTagsResult

    const processedTagsByIds = eventsForAi.reduce(
        (acc, record) => {
            acc[record.eventId] = record.tags || null
            return acc
        },
        {} as Record<string, string[] | null>
    )

    const aiEventIds = Object.keys(aiTagsByIds)

    if (aiEventIds.length) {
        const mergedTagsByIds: Record<string, string[]> = {}
        for (const eventId of aiEventIds) {
            const processedTags = processedTagsByIds[eventId] || []
            const aiTags = aiTagsByIds[eventId] || []
            // TODO: Remove?
            // const filteredProcessedTags = Utils.filterOutUnrecognizedTags(processedTags)
            const mergedTags = Utils.refineTags([...new Set(aiTags)])

            const category = mergedTags.find((tag) =>
                Object.keys(CATEGORIES_SUBCATEGORIES).includes(tag)
            )
            const subcategory = category
                ? mergedTags.find((tag) => CATEGORIES_SUBCATEGORIES[category].includes(tag))
                : undefined

            if (category && !subcategory) {
                mergedTags.push('#more')
            }

            mergedTagsByIds[eventId] = [...new Set(mergedTags)]
        }

        logger.debug({
            traceId,
            message: `Merged tags by event IDs: ${JSON.stringify(mergedTagsByIds, null, 2)}`
        })

        // Update tags in DB
        await eventsService.setEventsTagsBulk(mergedTagsByIds, aiTagsByIds, aiTagsSourceUrlsByIds)

        try {
            // Add messages to queue
            let eventRecords = await eventsService.getEventsByIds(aiEventIds)

            const validationReasons: VALIDATION_REASON[] = []
            const ratings: number[] = []

            for (const eventRecord of eventRecords) {
                if (aiTagsByIds[eventRecord._id.toString()]?.length) {
                    validationReasons.push(VALIDATION_REASON.TAGS_FROM_AI)
                    ratings.push(eventRecord.rating)
                } else {
                    validationReasons.push(VALIDATION_REASON.AI_COULD_NOT_CHOOSE_TAGS)

                    let rating = eventRecord.rating - 2
                    ratings.push(rating > 1 ? rating : 1)
                }
            }

            await eventsService.processBuildStatusEvents(
                eventRecords,
                EVENT_STATUS.VALIDATION,
                validationReasons,
                ratings
            )

            eventRecords = await eventsService.getEventsByIds(aiEventIds)

            telegramService.addEventsToQueue(eventRecords)
        } catch {
            // Set STATUS="BUILD" for processed event IDs
            await eventsService.setEventsStatusBulk(aiEventIds, EVENT_STATUS.BUILD)
        }
    }
}

export const aiBatchesService = {
    init,
    startQueue,
    stopQueue,
    isBatchesQueueActive,
    isBatchesStatusCheckActive,
    addToBatch,
    processQueue,
    getAllBatches,
    countAllBatches,
    cancelAllBatches,
    cancelBatchById,
    // For testing purposes
    _setQueueTimeout,
    _updateBatchStatuses,
    _getBatch,
    _getActiveBatch,
    _createBatch,
    _createBatchesInBulk,
    _updateBatch,
    _setError,
    _sendBatch,
    _getBatchesInRemoteProcessingCount,
    _getBatchesToSend,
    _getRemoteBatch,
    _cancelRemoteBatch,
    _getBatchesByStatus,
    _cancelBatch,
    _getRemoteBatches,
    _downloadAndParseFileById,
    _getBatchResult,
    _processBatchResult,
    _requeueEventsToAnotherBatch,
    _generateTagsWithWebSearchForEventsInBatch,
    _processAiGenerateTagsWithWebSearchResult
}
