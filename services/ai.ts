import OpenAI from 'openai'
import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import {
    EVENT_IMAGE_OCR_STATUS,
    EVENT_STATUS,
    IMappedEventRecord,
    IMappedEventRecordBody,
    VALIDATION_REASON
} from '../utils/interfaces/events'
import { CATEGORIES_SUBCATEGORIES, Utils, QUESTIONABLE_TAGS_TO_VALIDATE } from '../utils/utils'
import { OPENAI_MODEL } from '../utils/constants'
import { IGenerateTagsQueueRecord } from '../utils/interfaces/ai'
import { websiteServiceUtils } from './websites/utils'
import { toFile } from 'openai/uploads'

const logger = getLogger('services/ai')

interface ITagsByEventIds {
    [eventId: string]: string[]
}

const BULK_SIZE = 20
const FORCE_QUEUE_PROCESSING_TIMEOUT = 1 * 60 * 60 * 1000 // 1 hour

// Array of event ids where tags are needed to be generated
let generateTagsQueue: Map<string, IGenerateTagsQueueRecord> = new Map()
let queueTimeout: NodeJS.Timeout | null = null
let isProcessing = false

let client: OpenAI | null = null

const INSTRUCTIONS = {
    GENERATE_TAGS: `You are a tag picker assistant. Your task is to select exactly one category and one subcategory for each event based on the provided information.

Follow these rules strictly:

1.  **Analyze Input in Order:** For each event, analyze the data in this specific order of priority:
    1.  \`category\` (string, if provided)
    2.  \`tags\` (array of strings, if provided)
    3.  \`title\` (string)
    4.  \`description\` (string, if provided)

2.  **Use the Available Tags List:** You MUST choose tags from this list:
    \`\`\`${JSON.stringify(CATEGORIES_SUBCATEGORIES)}\`\`\`
    -   **Category tags** are the top-level keys (e.g., 'Concerts', 'Sport').
    -   **Subcategory tags** are the nested keys (e.g., 'Rock', 'Basketball').

3.  **Selection Criteria:**
    *   Your primary goal is to find the most accurate category and subcategory based on the input, starting with the \`category\` string.
    *   If the \`category\` string or \`tags\` array provides a clear match, use it.
    *   If not, analyze the \`title\` and \`description\` to infer the best fit.

4.  **Handling Uncertainty:**
    *   **If you are confident** in your choice, return an array with the category tag followed by the subcategory tag. Example: \`["#concerts", "#rock"]\`.
    *   **If you are NOT confident** or cannot determine a clear category and subcategory from the provided information, you MUST return an empty array \`[]\` for that event.

5.  **Output Format:**
    *   Respond in pure JSON format, with no additional text or explanations.
    *   The JSON object should have event IDs as keys and the tag array as values.
    *   Example: \`{"eventId1": ["#concerts", "#rock"], "eventId2": [], "eventIdN": ["#sport", "#basketball"]}`,
    GENERATE_TAGS_WITH_WEB_SEARCH: `You are a tag picker assistant. Your task is to select exactly one category and one subcategory for each event based on the provided information.

Follow these rules strictly:

1. **Analyze Input in Order:** Analyze the data in this specific order of priority:
   1. \`category\` (string, if provided)
   2. \`tags\` (array of strings, if provided)
   3. \`title\` (string)
   4. \`description\` (string, if provided)
   - If a provided category or tag partially matches any in the available list, verify it using Web Search before finalizing.

2. **Use the Available Tags List:** You MUST choose **one pair of tags** from the following list:
   \`\`\`${JSON.stringify(CATEGORIES_SUBCATEGORIES, null, 2)}\`\`\`
   - **Category tags** are the top-level keys (e.g., \`#concerts\`, \`#sport\`).
   - **Subcategory tags** are the nested keys (e.g., \`#rock\`, \`#basketball\`).
   - You **may only select a pair that exists** in the list above.

3. **Selection Criteria:**
   - Your primary goal is to find the most accurate category and subcategory based on the input, starting with the \`category\` string.
   - If the \`category\` string or \`tags\` array provides a clear match, use it.
   - If not, analyze the \`title\` and \`description\` to infer the best fit.

4. **Web Search:** 
   - You MUST perform exactly one Web Search query using the event \`title\` and the phrase "Los Angeles" with the built-in Web Search tool before finalizing your answer.
   - Compare your initially selected tags with the event details extracted from web search results (titles, snippets, or descriptions).
   - If the event context in the search results contradicts your tags, adjust your choice accordingly.

5. **Handling Uncertainty:**
   - If you are confident in your choice, return an array with the category tag followed by the subcategory tag. Example: \`["#concerts", "#rock"]\`.
   - If you are NOT confident or cannot determine a clear category and subcategory from the provided information, you MUST return an empty array \`[]\`.

6. **Output Format:**
   - Respond in **pure JSON format**, with no markdown or explanations.
   - The JSON object must have a "tags" key (array) and a "sourceUrls" key (array of 1–3 source URLs).
   - Example: \`{"tags": ["#concerts", "#rock"], "sourceUrls": ["https://example.com"]}\`
   - Always include both keys, even if arrays are empty.
   - If you cannot determine suitable tags: \`{"tags": [], "sourceUrls": []}\`
   - Output only raw JSON, without markdown, code blocks, or commentary.`
}

async function init() {
    try {
        if (!client) {
            const apiKey = process.env.OPENAI_API_KEY

            if (!apiKey) {
                throw new Error('API key for ChatGPT is missing')
            }

            client = new OpenAI({
                apiKey
            })

            logger.info('ChatGPT service successfully initialized')
        }
    } catch (error) {
        logger.error(`Failed to initialize ChatGPT: ${(error as any).message}`)
        throw error
    }
}

function startQueue() {
    queueTimeout = setInterval(aiService.processQueue, 2 * 60_000)
    logger.info('AI processing queue started.')
}

function stopQueue() {
    if (queueTimeout) {
        clearInterval(queueTimeout)
        queueTimeout = null

        logger.warn('AI processing queue stopped.')
    }
}

function isActive() {
    return !!queueTimeout
}

let lastRequestTime: number | null = null

async function processQueue(force = false) {
    if (isProcessing) {
        logger.warn('AI queue processing is already in progress. Skipping this run.')
        return
    }

    isProcessing = true
    try {
        logger.info(`Processing generate tags queue. ${generateTagsQueue.size} items on queue`)

        if (generateTagsQueue.size === 0) {
            return
        }

        if (
            !force &&
            generateTagsQueue.size < BULK_SIZE &&
            lastRequestTime &&
            Date.now() - lastRequestTime < FORCE_QUEUE_PROCESSING_TIMEOUT
        ) {
            logger.info(
                `Queue size is less than bulk size, and it's been less than an hour since the last request. Skipping processing.`
            )
            return
        }

        const queueRecords = Array.from(generateTagsQueue.values()).slice(0, BULK_SIZE)
        for (const record of queueRecords) {
            generateTagsQueue.delete(record.eventId)
        }

        const splitRecords = async (
            queueRecordsToSplit: IGenerateTagsQueueRecord[]
        ): Promise<{
            forAi: IGenerateTagsQueueRecord[]
            toSkip: IMappedEventRecord[]
            skipStatuses: EVENT_STATUS[]
            skipReasons: VALIDATION_REASON[]
        }> => {
            const eventIds = queueRecordsToSplit.map((r) => r.eventId)
            if (eventIds.length === 0) {
                return { forAi: [], toSkip: [], skipStatuses: [], skipReasons: [] }
            }
            const eventRecords = await eventsService.getEventsByIds(eventIds)

            const forAi: IGenerateTagsQueueRecord[] = []
            const toSkip: IMappedEventRecord[] = []
            const skipStatuses: EVENT_STATUS[] = []
            const skipReasons: VALIDATION_REASON[] = []

            const qRecordsByEventId = queueRecordsToSplit.reduce(
                (acc, record) => {
                    acc[record.eventId] = record
                    return acc
                },
                {} as Record<string, IGenerateTagsQueueRecord>
            )

            for (const eventRecord of eventRecords) {
                if (
                    websiteServiceUtils.isCategorySubcategoryPairPresentInTags(
                        eventRecord.event.tags
                    )
                ) {
                    toSkip.push(eventRecord)
                    if (eventRecord.imageOcrStatus === EVENT_IMAGE_OCR_STATUS.READY) {
                        skipStatuses.push(EVENT_STATUS.VALIDATION)
                        skipReasons.push(
                            VALIDATION_REASON.TAGS_FROM_IMAGE_OCR_SKIP_AI_TAGS_GENERATION
                        )
                    } else {
                        skipStatuses.push(EVENT_STATUS.VALIDATION)
                        skipReasons.push(
                            VALIDATION_REASON.AI_TAGS_GENERATION_SKIPPED_FOR_UNEXPECTED_REASON
                        )
                    }
                } else {
                    const queueRecord = qRecordsByEventId[eventRecord._id.toString()]
                    if (queueRecord) {
                        forAi.push(queueRecord)
                    }
                }
            }
            return { forAi, toSkip, skipStatuses, skipReasons }
        }

        let {
            forAi: eventsForAi,
            toSkip: eventsToSkipAi,
            skipStatuses: eventsToSkipAi_statuses,
            skipReasons: eventsToSkipAi_validationReasons
        } = await splitRecords(queueRecords)

        while (eventsForAi.length < BULK_SIZE && generateTagsQueue.size > 0) {
            logger.info(
                `Batch not full (${eventsForAi.length}/${BULK_SIZE}). Need ${
                    BULK_SIZE - eventsForAi.length
                } more. Fetching another chunk.`
            )

            const additionalQueueRecords = Array.from(generateTagsQueue.values()).slice(
                0,
                BULK_SIZE
            )
            for (const record of additionalQueueRecords) {
                generateTagsQueue.delete(record.eventId)
            }

            const {
                forAi: newEventsForAi,
                toSkip: newEventsToSkip,
                skipStatuses: newSkipStatuses,
                skipReasons: newSkipReasons
            } = await splitRecords(additionalQueueRecords)

            eventsToSkipAi.push(...newEventsToSkip)
            eventsToSkipAi_statuses.push(...newSkipStatuses)
            eventsToSkipAi_validationReasons.push(...newSkipReasons)

            const needed = BULK_SIZE - eventsForAi.length
            const toAdd = newEventsForAi.slice(0, needed)
            const toRequeue = newEventsForAi.slice(needed)

            eventsForAi.push(...toAdd)

            if (toRequeue.length > 0) {
                logger.info(
                    `Re-queuing ${toRequeue.length} events that were not needed for this batch.`
                )
                const newQueue = new Map<string, IGenerateTagsQueueRecord>()
                for (const record of toRequeue) {
                    newQueue.set(record.eventId, record)
                }
                for (const [eventId, record] of generateTagsQueue) {
                    newQueue.set(eventId, record)
                }
                generateTagsQueue = newQueue
            }
        }

        logger.debug(`Queue size after preparing bulk = ${generateTagsQueue.size}`)

        if (eventsToSkipAi.length) {
            await eventsService.processBuildStatusEvents(
                eventsToSkipAi,
                eventsToSkipAi_statuses,
                eventsToSkipAi_validationReasons
            )

            const eventsToSkipAiIds = eventsToSkipAi.map((e) => e._id.toString())
            const updatedEventsToSkipAi = await eventsService.getEventsByIds(eventsToSkipAiIds)

            websiteServiceUtils.addEventsToAllQueues(updatedEventsToSkipAi)
        }

        if (eventsForAi.length === 0) {
            return
        }

        const aiTagsByIds = await _generateTagsWithWebSearch(eventsForAi)

        lastRequestTime = Date.now()
        // Processed tags are tags that have been sent to AI for tags generation
        const processedTagsByIds = eventsForAi.reduce(
            (acc, record) => {
                acc[record.eventId] = record.tags || null
                return acc
            },
            {} as Record<string, string[] | null>
        )

        const aiEventIds = Object.keys(aiTagsByIds)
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

        logger.debug(`Merged tags by event IDs: ${JSON.stringify(mergedTagsByIds, null, 2)}`)

        // Update tags in DB
        await eventsService.setEventsTagsBulk(mergedTagsByIds, aiTagsByIds)

        try {
            // Add messages to queue
            let eventRecords = await eventsService.getEventsByIds(aiEventIds)

            const validationReasons = eventRecords.map((eventRecord) => {
                if (aiTagsByIds[eventRecord._id.toString()]?.length) {
                    return VALIDATION_REASON.TAGS_FROM_AI
                } else {
                    return VALIDATION_REASON.AI_COULD_NOT_CHOOSE_TAGS
                }
            })

            await eventsService.processBuildStatusEvents(
                eventRecords,
                EVENT_STATUS.VALIDATION,
                validationReasons
            )

            eventRecords = await eventsService.getEventsByIds(aiEventIds)

            websiteServiceUtils.addEventsToAllQueues(eventRecords)
        } catch {
            // Set STATUS="BUILD" for processed event IDs
            await eventsService.setEventsStatusBulk(aiEventIds, EVENT_STATUS.BUILD)
        }
    } finally {
        isProcessing = false
    }
}

async function processQueueInBatch(force = false) {
    if (isProcessing) {
        logger.warn('AI queue processing is already in progress. Skipping this run.')
        return
    }

    isProcessing = true
    try {
        logger.info(`Processing generate tags queue. ${generateTagsQueue.size} items on queue`)

        if (generateTagsQueue.size === 0) {
            return
        }

        if (
            !force &&
            generateTagsQueue.size < BULK_SIZE &&
            lastRequestTime &&
            Date.now() - lastRequestTime < FORCE_QUEUE_PROCESSING_TIMEOUT
        ) {
            logger.info(
                `Queue size is less than bulk size, and it's been less than an hour since the last request. Skipping processing.`
            )
            return
        }

        const queueRecords = Array.from(generateTagsQueue.values()).slice(0, BULK_SIZE)
        for (const record of queueRecords) {
            generateTagsQueue.delete(record.eventId)
        }

        const splitRecords = async (
            queueRecordsToSplit: IGenerateTagsQueueRecord[]
        ): Promise<{
            forAi: IGenerateTagsQueueRecord[]
            toSkip: IMappedEventRecord[]
            skipStatuses: EVENT_STATUS[]
            skipReasons: VALIDATION_REASON[]
        }> => {
            const eventIds = queueRecordsToSplit.map((r) => r.eventId)
            if (eventIds.length === 0) {
                return { forAi: [], toSkip: [], skipStatuses: [], skipReasons: [] }
            }
            const eventRecords = await eventsService.getEventsByIds(eventIds)

            const forAi: IGenerateTagsQueueRecord[] = []
            const toSkip: IMappedEventRecord[] = []
            const skipStatuses: EVENT_STATUS[] = []
            const skipReasons: VALIDATION_REASON[] = []

            const qRecordsByEventId = queueRecordsToSplit.reduce(
                (acc, record) => {
                    acc[record.eventId] = record
                    return acc
                },
                {} as Record<string, IGenerateTagsQueueRecord>
            )

            for (const eventRecord of eventRecords) {
                if (
                    websiteServiceUtils.isCategorySubcategoryPairPresentInTags(
                        eventRecord.event.tags
                    )
                ) {
                    toSkip.push(eventRecord)
                    if (eventRecord.imageOcrStatus === EVENT_IMAGE_OCR_STATUS.READY) {
                        skipStatuses.push(EVENT_STATUS.VALIDATION)
                        skipReasons.push(
                            VALIDATION_REASON.TAGS_FROM_IMAGE_OCR_SKIP_AI_TAGS_GENERATION
                        )
                    } else {
                        skipStatuses.push(EVENT_STATUS.VALIDATION)
                        skipReasons.push(
                            VALIDATION_REASON.AI_TAGS_GENERATION_SKIPPED_FOR_UNEXPECTED_REASON
                        )
                    }
                } else {
                    const queueRecord = qRecordsByEventId[eventRecord._id.toString()]
                    if (queueRecord) {
                        forAi.push(queueRecord)
                    }
                }
            }
            return { forAi, toSkip, skipStatuses, skipReasons }
        }

        let {
            forAi: eventsForAi,
            toSkip: eventsToSkipAi,
            skipStatuses: eventsToSkipAi_statuses,
            skipReasons: eventsToSkipAi_validationReasons
        } = await splitRecords(queueRecords)

        while (eventsForAi.length < BULK_SIZE && generateTagsQueue.size > 0) {
            logger.info(
                `Batch not full (${eventsForAi.length}/${BULK_SIZE}). Need ${
                    BULK_SIZE - eventsForAi.length
                } more. Fetching another chunk.`
            )

            const additionalQueueRecords = Array.from(generateTagsQueue.values()).slice(
                0,
                BULK_SIZE
            )
            for (const record of additionalQueueRecords) {
                generateTagsQueue.delete(record.eventId)
            }

            const {
                forAi: newEventsForAi,
                toSkip: newEventsToSkip,
                skipStatuses: newSkipStatuses,
                skipReasons: newSkipReasons
            } = await splitRecords(additionalQueueRecords)

            eventsToSkipAi.push(...newEventsToSkip)
            eventsToSkipAi_statuses.push(...newSkipStatuses)
            eventsToSkipAi_validationReasons.push(...newSkipReasons)

            const needed = BULK_SIZE - eventsForAi.length
            const toAdd = newEventsForAi.slice(0, needed)
            const toRequeue = newEventsForAi.slice(needed)

            eventsForAi.push(...toAdd)

            if (toRequeue.length > 0) {
                logger.info(
                    `Re-queuing ${toRequeue.length} events that were not needed for this batch.`
                )
                const newQueue = new Map<string, IGenerateTagsQueueRecord>()
                for (const record of toRequeue) {
                    newQueue.set(record.eventId, record)
                }
                for (const [eventId, record] of generateTagsQueue) {
                    newQueue.set(eventId, record)
                }
                generateTagsQueue = newQueue
            }
        }

        logger.debug(`Queue size after preparing bulk = ${generateTagsQueue.size}`)

        if (eventsToSkipAi.length) {
            await eventsService.processBuildStatusEvents(
                eventsToSkipAi,
                eventsToSkipAi_statuses,
                eventsToSkipAi_validationReasons
            )

            const eventsToSkipAiIds = eventsToSkipAi.map((e) => e._id.toString())
            const updatedEventsToSkipAi = await eventsService.getEventsByIds(eventsToSkipAiIds)

            websiteServiceUtils.addEventsToAllQueues(updatedEventsToSkipAi)
        }

        if (eventsForAi.length === 0) {
            return
        }

        await _generateTagsWithWebSearchForEventsInBatch(eventsForAi)

        lastRequestTime = Date.now()

        // TODO: The rest of this function depends on the results from the AI.
        // Since the batch API is asynchronous, this part of the logic needs to be moved
        // to where the batch results are retrieved.
    } finally {
        isProcessing = false
    }
}

function addEventsToGenerateTagsQueue(
    eventRecords: (IMappedEventRecord | IMappedEventRecordBody)[]
) {
    const newQueueRecords = eventRecords
        .filter(Utils.eventServiceFilters.filterAiTagsGenerationQueueCandidates)
        .map((eventRecord) => {
            let description = (
                eventRecord.event.description ||
                eventRecord.event.summary ||
                ''
            ).slice(0, 200)
            const queueRecord: IGenerateTagsQueueRecord = {
                eventId: eventRecord._id.toString(),
                title: eventRecord.event.title
            }

            if (eventRecord.event.category) {
                if (Array.isArray(eventRecord.event.category)) {
                    queueRecord.category = eventRecord.event.category.join(' - ')
                } else {
                    queueRecord.category = eventRecord.event.category
                }
            }

            if (
                eventRecord.event.processedTags?.length &&
                !eventRecord.event.processedTags?.find((tag) =>
                    QUESTIONABLE_TAGS_TO_VALIDATE.includes(tag)
                )
            ) {
                queueRecord.tags = eventRecord.event.processedTags
            }

            if (!description) {
                if (Array.isArray(eventRecord.event.lineup)) {
                    const performerCategories = eventRecord.event.lineup
                        .map((artist) => artist.categories)
                        .flat()
                        .filter(Boolean)
                        .join(', ')

                    if (performerCategories) {
                        description += `Performer categories: ${performerCategories}.`
                    }
                }
            }

            if (description) {
                queueRecord.description = description
            }

            return queueRecord
        })

    let addedCount = 0
    for (const record of newQueueRecords) {
        if (!generateTagsQueue.has(record.eventId)) {
            generateTagsQueue.set(record.eventId, record)
            addedCount++
        }
    }

    if (addedCount > 0) {
        logger.info(`Added ${addedCount} new events to the generate tags queue.`)
    }

    return addedCount
}

async function _generateTags(generateTagsQueueRecords: IGenerateTagsQueueRecord[]) {
    if (!client) {
        throw new Error('ChatGPT client is not initialized')
    }

    try {
        // Prepare the prompt
        const eventDetails = generateTagsQueueRecords.reduce(
            (acc, queueRecord) => {
                acc[queueRecord.eventId] = {
                    title: queueRecord.title
                }
                if (queueRecord.description) {
                    acc[queueRecord.eventId].description = queueRecord.description
                }
                if (queueRecord.tags) {
                    acc[queueRecord.eventId].tags = queueRecord.tags
                }
                if (queueRecord.category) {
                    acc[queueRecord.eventId].category = queueRecord.category
                }
                return acc
            },
            {} as Record<
                string,
                { title: string; description?: string; tags?: string[]; category?: string }
            >
        )

        const prompt = `Here is titles, descriptions, current tags array and categories string by event ids:\`\`\`${JSON.stringify(
            eventDetails
        )}\`\`\``

        logger.debug(`AI tags generation. Sending prompt: \`${prompt}\``)

        // Send the prompt to AI
        const response = await client.responses.create({
            model: OPENAI_MODEL,
            instructions: INSTRUCTIONS.GENERATE_TAGS,
            input: prompt
        })

        const messageContent = response.output_text?.replace(/```json\s*/gi, '').replace(/```/g, '')
        if (!messageContent) {
            throw new Error('AI response content is null or undefined')
        }

        logger.info(
            `AI tags generation. Input tokens: ${response.usage?.input_tokens}, output tokens: ${response.usage?.output_tokens}`
        )

        const tagsResponse: ITagsByEventIds = JSON.parse(messageContent)

        const requestedEventIds = new Set(generateTagsQueueRecords.map((e) => e.eventId))
        const responseEventIds = new Set(Object.keys(tagsResponse))

        const returnedButNotRequested = [...responseEventIds].filter(
            (id) => !requestedEventIds.has(id)
        )
        const requestedButNotReturned = [...requestedEventIds].filter(
            (id) => !responseEventIds.has(id)
        )

        if (returnedButNotRequested.length === 1 && requestedButNotReturned.length === 1) {
            const incorrectId = returnedButNotRequested[0]
            const correctId = requestedButNotReturned[0]

            logger.warn(
                `AI returned a mismatched event ID. Replacing incorrect ID '${incorrectId}' with correct ID '${correctId}'.`
            )

            tagsResponse[correctId] = tagsResponse[incorrectId]
            delete tagsResponse[incorrectId]
        } else if (returnedButNotRequested.length > 0) {
            logger.warn(
                `AI response contains unrequested event IDs: [${returnedButNotRequested.join(
                    ', '
                )}]. Deleting them.`
            )
            for (const id of returnedButNotRequested) {
                delete tagsResponse[id]
            }
        }

        if (requestedButNotReturned.length > 0) {
            const recordsToRequeue = generateTagsQueueRecords.filter((event) =>
                requestedButNotReturned.includes(event.eventId)
            )
            const newQueue = new Map<string, IGenerateTagsQueueRecord>()
            for (const record of recordsToRequeue) {
                newQueue.set(record.eventId, record)
            }
            for (const [eventId, record] of generateTagsQueue) {
                newQueue.set(eventId, record)
            }
            generateTagsQueue = newQueue
            logger.warn(
                `Re-queued ${recordsToRequeue.length} events that were not returned by AI: [${requestedButNotReturned.join(', ')}]`
            )
        }

        logger.debug(`AI tags generation. AI result: \`${messageContent}\``)

        logger.info(`Tags generated and updated for ${Object.keys(tagsResponse).length} events`)

        return tagsResponse
    } catch (error) {
        throw new Error(`Failed to generate tags: ${(error as any).message}`)
    }
}

async function _generateTagsWithWebSearch(generateTagsQueueRecords: IGenerateTagsQueueRecord[]) {
    let aiTagsByIds: Record<string, string[]> = {}
    for (const eventForAi of generateTagsQueueRecords) {
        try {
            const aiTagsById = await _generateTagsWithWebSearchForQueueRecord(eventForAi)
            aiTagsByIds[eventForAi.eventId] = aiTagsById[eventForAi.eventId]
        } catch (error) {
            logger.error(error)
            if ((error as any).toString().includes('429 You exceeded your current quota')) {
                const newQueue = new Map<string, IGenerateTagsQueueRecord>()
                for (const record of generateTagsQueueRecords) {
                    newQueue.set(record.eventId, record)
                }
                for (const [eventId, record] of generateTagsQueue) {
                    newQueue.set(eventId, record)
                }
                generateTagsQueue = newQueue
                aiService.stopQueue()
            }

            return aiTagsByIds
        }
    }

    return aiTagsByIds
}

async function _generateTagsWithWebSearchForQueueRecord(queueRecord: IGenerateTagsQueueRecord) {
    if (!client) {
        throw new Error('ChatGPT client is not initialized')
    }

    try {
        // Prepare the prompt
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

        logger.debug(
            `AI tags generation. Event ID: ${queueRecord.eventId} Sending prompt: \`${prompt}\``
        )

        // Send the prompt to AI
        const response = await client.responses.create({
            model: OPENAI_MODEL,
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
            ],
            instructions: INSTRUCTIONS.GENERATE_TAGS_WITH_WEB_SEARCH,
            input: prompt
        })

        // === LOG TOOL USAGE (web search) ===
        if (response.output && Array.isArray(response.output)) {
            const toolCalls = response.output.filter((o) => o.type === 'web_search_call')
            if (toolCalls.length > 0) {
                logger.debug(`AI used ${toolCalls.length} tool(s) during generation.`)

                for (const call of toolCalls) {
                    logger.debug(`Tool call status: '${call.status}'`)
                }
            } else {
                logger.warn(`⚠️ No tool usage detected in response.`)
            }
        } else {
            logger.warn(`⚠️ Response output is not structured or missing.`)
        }

        // === PARSE FINAL TEXT OUTPUT ===
        const messageContent = response.output_text?.replace(/```json\s*/gi, '').replace(/```/g, '')
        if (!messageContent) {
            throw new Error('AI response content is null or undefined')
        }

        logger.info(
            `AI tags generation. Input tokens: ${response.usage?.input_tokens}, output tokens: ${response.usage?.output_tokens}`
        )

        const tagsResponse: string[] = JSON.parse(messageContent)?.tags

        logger.debug(
            `AI tags generation. Event ID: ${queueRecord.eventId}. AI result: \`${messageContent}\``
        )

        await Utils.sleep(5000)

        return { [queueRecord.eventId]: tagsResponse } as ITagsByEventIds
    } catch (error) {
        throw new Error(`Failed to generate tags: ${(error as any).message}`)
    }
}

async function _generateTagsWithWebSearchForEventsInBatch(
    generateTagsQueueRecords: IGenerateTagsQueueRecord[]
) {
    if (!client) {
        throw new Error('OpenAI client is not initialized')
    }

    try {
        const batchRequests = generateTagsQueueRecords.map((queueRecord) => {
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
                            content: INSTRUCTIONS.GENERATE_TAGS_WITH_WEB_SEARCH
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
            file: await toFile(Buffer.from(jsonl, 'utf-8'), 'batch.jsonl'),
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

function getGenerateTagsQueueItemsCount() {
    return generateTagsQueue.size
}

export const aiService = {
    init,
    startQueue,
    stopQueue,
    processQueue,
    processQueueInBatch,
    isActive,
    addEventsToGenerateTagsQueue,
    getGenerateTagsQueueItemsCount
}
