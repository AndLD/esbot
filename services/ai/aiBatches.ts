import { toFile } from 'openai'
import { IAiBatchRequest, IGenerateTagsQueueRecord } from '../../utils/interfaces/ai'
import { IMappedEventRecord } from '../../utils/interfaces/events'
import { getLogger } from '../../utils/logger'
import { aiService, AI_INSTRUCTIONS } from '.'
import { OPENAI_MODEL } from '../../utils/constants'

const logger = getLogger('services/aiBatches')

let queueTimeout: NodeJS.Timeout | null = null
let isProcessing = false
let lastRequestTime: number | null = null

function startQueue() {
    queueTimeout = setInterval(aiBatchesService.processQueue, 2 * 60_000)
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
    // Get current active batch. If it exist, check it's available space.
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
        // ...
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
        // Note: Batch processing is asynchronous.
        // A separate mechanism is needed to check the batch status and retrieve the results.
        // For example, a cron job that periodically checks the status of batches.
    } catch (error) {
        throw new Error(`Failed to create batch for tag generation: ${(error as any).message}`)
    }
}

export const aiBatchesService = {
    startQueue,
    stopQueue,
    isActive,
    addToBatch,
    processQueue
}
