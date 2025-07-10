import OpenAI from 'openai'
import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import { EVENT_STATUS, IMappedEventRecord, VALIDATION_REASON } from '../utils/interfaces/events'
import { Utils } from '../utils/utils'
import { CATEGORIES_SUBCATEGORIES, OPENAI_MODEL } from '../utils/constants'
import { IGenerateTagsQueueRecord } from '../utils/interfaces/ai'
import { ITelegramMessage } from '../utils/interfaces/telegram'
import { telegramService } from './telegram'

const logger = getLogger('services/ai')

interface ITagsByEventIds {
    [eventId: string]: string[]
}

const BULK_SIZE = 20

// Array of event ids where tags are needed to be generated
let generateTagsQueue: IGenerateTagsQueueRecord[] = []
let queueTimeout: NodeJS.Timeout | null = null

let client: OpenAI | null = null // Placeholder for the ChatGPT SDK client

async function init() {
    try {
        const apiKey = process.env.OPENAI_API_KEY

        if (!apiKey) {
            throw new Error('API key for ChatGPT is missing')
        }

        client = new OpenAI({
            apiKey
        })

        logger.info('ChatGPT service successfully initialized')

        _startQueue()
    } catch (error) {
        logger.error(`Failed to initialize ChatGPT: ${(error as any).message}`)
        throw error
    }
}

function _startQueue() {
    queueTimeout = setInterval(_processQueue, 2 * 60_000)
}

function _stopQueue() {
    if (queueTimeout) {
        clearInterval(queueTimeout)
        queueTimeout = null
    }
}

async function _processQueue() {
    logger.info(`Processing generate tags queue. ${generateTagsQueue.length} items on queue`)

    if (generateTagsQueue.length === 0) {
        return
    }

    const queueRecords = generateTagsQueue.splice(0, BULK_SIZE)
    const tagsResponse = await _generateTags(queueRecords)
    const initialTagsByIds = queueRecords.reduce(
        (acc, record) => {
            acc[record.eventId] = record.tags || null
            return acc
        },
        {} as Record<string, string[] | null>
    )
    // Update tags in DB
    await eventsService.setEventsTagsBulk(tagsResponse, initialTagsByIds, true)
    const eventIds = Object.keys(tagsResponse)

    try {
        // Add messages to queue
        let eventRecords = await eventsService.getEventsByIds(eventIds)
        await eventsService.processBuildStatusEvents(
            eventRecords,
            EVENT_STATUS.VALIDATION,
            VALIDATION_REASON.TAGS_FROM_AI
        )
        eventRecords = await eventsService.getEventsByIds(eventIds)

        const messages = eventRecords.map<ITelegramMessage>(({ event }) =>
            Utils.convertMappedEventToTelegramMessage(event)
        )
        telegramService.addMessagesToQueue(
            messages.map((message, i) => ({
                mappedEvent: eventRecords[i].event,
                message,
                status: eventRecords[i].status
            }))
        )
    } catch {
        // Set STATUS="BUILD" for processed event IDs
        await eventsService.setEventsStatusBulk(eventIds, EVENT_STATUS.BUILD)
    }
}

async function addEventsToGenerateTagsQueue(eventRecords: IMappedEventRecord[]) {
    generateTagsQueue.push(
        ...eventRecords.map((eventRecord) => {
            let description = eventRecord.event.description || eventRecord.event.summary || ''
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

            if (eventRecord.event.tags?.length) {
                queueRecord.tags = eventRecord.event.tags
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
                if (eventRecord.event.venue?.title) {
                    description += `Venue name: "${eventRecord.event.venue.title}".`
                }
            }

            if (description) {
                queueRecord.description = description
            }

            return queueRecord
        })
    )
    logger.info(`Added ${eventRecords.length} events to the generate tags queue`)
}

async function _generateTags(events: IGenerateTagsQueueRecord[]) {
    if (!client) {
        throw new Error('ChatGPT client is not initialized')
    }

    try {
        // Prepare the prompt
        const eventDetails = events.reduce(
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
            instructions: `You are tags picker assistant. Your task is to choose up to 2 tags for event titles, descriptions, current tags array and categories string input based available tags list:\n\`\`\`${JSON.stringify(
                CATEGORIES_SUBCATEGORIES
            )}\n\`\`\`.\nPay attention to current tags and categories string input as current tags and categories string input may include one tag which is valid category or subcategory\nYour response must include exactly one category and exactly one subcategory tag relevant to this category. Category tags are top-level keys in available tags list. Subcategory tags are nested keys in available tags list. For example, if you choose "concerts" as a category tag, you must also choose one of its subcategories, such as "rock", "pop", etc. The subcategory tag must be a direct child of the category tag in the available tags list.\nRespond in the following pure json format:\n\`\`\`{"eventId1": ["tag1", "tag2", ...], "eventIdN": ["tag1", "tag2", ...], }\`\`\``,
            input: prompt
        })

        const messageContent = response.output_text?.replace(/```json\s*/gi, '').replace(/```/g, '')
        if (!messageContent) {
            throw new Error('AI response content is null or undefined')
        }

        const tagsResponse: ITagsByEventIds = JSON.parse(messageContent)

        logger.debug(`AI tags generation. AI result: \`${messageContent}\``)

        logger.info(`Tags generated and updated for ${Object.keys(tagsResponse).length} events`)

        return tagsResponse
    } catch (error) {
        throw new Error(`Failed to generate tags: ${(error as any).message}`)
    }
}

function getGenerateTagsQueueItemsCount() {
    return generateTagsQueue.length
}

export const aiService = {
    init,
    addEventsToGenerateTagsQueue,
    getGenerateTagsQueueItemsCount
}
