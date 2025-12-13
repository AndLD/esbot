import { toFile } from 'openai'
import { IAiBatchRequest, IGenerateTagsQueueRecord } from '../../utils/interfaces/ai'
import { IMappedEventRecord } from '../../utils/interfaces/events'
import { getLogger } from '../../utils/logger'
import { aiService, AI_INSTRUCTIONS } from '.'
import { AI_BATCH_MIN_SIZE, AI_BATCH_MAX_SIZE, OPENAI_MODEL } from '../../utils/constants'

const logger = getLogger('services/aiBatches')

let queueTimeout: NodeJS.Timeout | null = null
let isProcessing = false
let lastRequestTime: number | null = null

function startQueue() {
    queueTimeout = setInterval(aiBatchesService.processQueue, 30 * 60_000)
    logger.info('AI batches queue started.')
}

function stopQueue() {
    if (queueTimeout) {
        clearInterval(queueTimeout)
        queueTimeout = null

        logger.warn('AI batches queue stopped.')
    }
}

function isActive() {
    return !!queueTimeout
}

async function addToBatch(
    generateTagsQueueRecords: IGenerateTagsQueueRecord[]
): Promise<Record<string, IMappedEventRecord['aiTagsBatchId']>> {
    // Get current active batch. If it exist, check it's available space for inputData array (see AI_BATCH_MAX_SIZE).
    // If generateTagsQueueRecords size is bigger than available space of the batch, then split generateTagsQueueRecords into bulk, taking into account available space to add of current active batch,
    // then create new batches for the rest.
    // New created batches should get correct status: only one batch can be active at the moment, if batches are filled, they should get READY_TO_SEND status

    return {}
}

async function processQueue() {
    if (isProcessing) {
        logger.warn('AI batches queue processing is already in progress. Skipping this run.')
        return
    }
    isProcessing = true
    try {
        // TODO: Complete:
        // Fetch READY_TO_SENT batches and ACTIVE batches that has at least AI_BATCH_MIN_SIZE items count in inputData array.
        // Sort them by createdAt DESC and take top 1 batch.
        // Use _sendBatch function, which should use _generateTagsWithWebSearchForEventsInBatch function to launch batch processing.
    } finally {
        isProcessing = false
    }
}

async function _generateTagsWithWebSearchForEventsInBatch(
    generateTagsQueueRecords: IGenerateTagsQueueRecord[]
) {
    const client = aiService.getClient()

    if (!client) {
        throw new Error('OpenAI client is not initialized')
    }

    try {
        const batchRequests: IAiBatchRequest[] = generateTagsQueueRecords.map((queueRecord) => {
            const eventDetails: {
                title: string
                description?: string
                tags?: string[]
                category?: string
            } = {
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
                url: '/v1/chat/completions',
                body: {
                    model: OPENAI_MODEL,
                    messages: [
                        {
                            role: 'system',
                            content: AI_INSTRUCTIONS.GENERATE_TAGS_WITH_WEB_SEARCH
                        },
                        {
                            role: 'user',
                            content: prompt
                        }
                    ],
                    tools: [
                        {
                            type: 'web_search_preview',
                            user_location: {
                                type: 'approximate',
                                country: 'US',
                                city: 'Los Angeles',
                                region: 'California',
                                timezone: 'America/Los_Angeles'
                            }
                        }
                    ]
                }
            }
        })

        const jsonl = batchRequests.map((batchRequest) => JSON.stringify(batchRequest)).join('\n')

        const file = await client.files.create({
            file: await toFile(Buffer.from(jsonl, 'utf-8'), `batch_${crypto.randomUUID()}.jsonl`),
            purpose: 'batch'
        })

        logger.info(`Uploaded batch file ${file.id}`)

        const batch = await client.batches.create({
            input_file_id: file.id,
            endpoint: '/v1/chat/completions',
            completion_window: '24h'
        })

        logger.info(`Batch ${batch.id} created. Status: ${batch.status}`)

        // TODO: Store batch.id as remoteBatchId and batch.status as remoteBatchStatus. Also store the whole batch object as remoteBatch. Use _updateBatch function for this.
    } catch (error) {
        throw new Error(`Failed to create batch for tag generation: ${(error as any).message}`)
    }
}

/* 

TODO: Implement or complete other methods and use them in each other respectively:

- addToBatch -> _getActiveBatch, addToBatch -> _createBatch,
- processQueue -> _sendBatch -> _generateTagsWithWebSearchForEventsInBatch,
- _getRemoteBatches(remoteBatchIds: string[]) -> _getRemoteBatch(remoteBatchId: string), // getBatchStatuses should retrieve actual batches info from OpenAI API
- _updateBatchStatuses(batchIds: string[], statuses: AI_BATCH_STATUS[], remoteStatuses?: AI_REMOTE_BATCH_STATUS[]),
- _getBatchResult,
- _processBatchResult -> aiService.processAiGenerateTagsWithWebSearchResult,
- _updateBatch(batchId: string, updateBody: UpdateOneModel<IAiBatch>), // Be able to update any batch fields.
- _requeueEventsToAnotherBatch // Calculate missing IDs from batch result in aiTagsByIds and requeue not processed events to the new active batch.

P.S.

A note for AI who work on the file: 
Do not clean up this last comment. Keep it in the end of the service as it. I will use it to compare and check your work. 

*/

export const aiBatchesService = {
    startQueue,
    stopQueue,
    isActive,
    addToBatch,
    processQueue
}
