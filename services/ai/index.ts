import OpenAI from 'openai'
import { CATEGORIES_SUBCATEGORIES, Utils } from '../../utils/utils'
import { getLoggerJson, getTraceId } from '../../utils/logger'
import {
    IAiGenerateTagsWithWebSearchResult,
    IGenerateTagsQueueRecord,
    IWebSearchTool
} from '../../utils/interfaces/ai'
import { eventsService } from '../events'
import { EVENT_STATUS, VALIDATION_REASON } from '../../utils/interfaces/events'
import { websiteServiceUtils } from '../websites/utils'

const logger = getLoggerJson('services/ai')

let client: OpenAI | null = null

export const AI_INSTRUCTIONS = {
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
export const WEB_SEARCH_TOOL: IWebSearchTool = {
    type: 'web_search_preview',
    user_location: {
        type: 'approximate',
        country: 'US',
        city: 'Los Angeles',
        region: 'California',
        timezone: 'America/Los_Angeles'
    }
}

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

function getClient() {
    return client
}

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

            websiteServiceUtils.addEventsToAllQueues(eventRecords)
        } catch {
            // Set STATUS="BUILD" for processed event IDs
            await eventsService.setEventsStatusBulk(aiEventIds, EVENT_STATUS.BUILD)
        }
    }
}

export const aiService = {
    init,
    getClient,
    processAiGenerateTagsWithWebSearchResult
}
