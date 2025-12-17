import OpenAI from 'openai'
import { CATEGORIES_SUBCATEGORIES, Utils } from '../../utils/utils'
import { getLoggerJson, getTraceId } from '../../utils/logger'
import {
    IAiGenerateTagsWithWebSearchResult,
    IAiService,
    IGenerateTagsQueueRecord
} from '../../utils/interfaces/ai'
import { eventsService } from '../events'
import { EVENT_STATUS, VALIDATION_REASON } from '../../utils/interfaces/events'
import { eventServiceUtils } from '../events/utils'

const logger = getLoggerJson('services/ai')

// TODO AL: Resolve circular deps to be able to use getClient getter
// let client: OpenAI | null = null

async function init() {
    const traceId = getTraceId()
    try {
        const apiKey = process.env.OPENAI_API_KEY

        if (!apiKey) {
            throw new Error('API key for ChatGPT is missing')
        }

        const client = new OpenAI({
            apiKey
        })

        logger.info({ traceId, message: 'ChatGPT service successfully initialized' })

        return client
    } catch (error) {
        logger.error({
            traceId,
            message: `Failed to initialize ChatGPT: ${(error as any).message}`
        })
        throw error
    }
}

// TODO AL: Resolve circular deps to be able to use getClient getter
// function getClient() {
//     return client
// }

async function processAiGenerateTagsWithWebSearchResult(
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

            eventServiceUtils.addEventsToAllQueues(eventRecords)
        } catch {
            // Set STATUS="BUILD" for processed event IDs
            await eventsService.setEventsStatusBulk(aiEventIds, EVENT_STATUS.BUILD)
        }
    }
}

export const aiService: IAiService = {
    init,
    processAiGenerateTagsWithWebSearchResult
}
