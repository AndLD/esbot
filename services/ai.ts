import OpenAI from 'openai'
import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import { EVENT_STATUS, IMappedEventRecord, VALIDATION_REASON } from '../utils/interfaces/events'
import { SUBCATEGORIES, Utils } from '../utils/utils'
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
    queueTimeout = setInterval(_processQueue, 30_000)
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
    // Update tags in DB
    await eventsService.setEventsTagsBulk(tagsResponse, true)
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
            messages.map((message, i) => ({ mappedEvent: eventRecords[i].event, message }))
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
                return acc
            },
            {} as Record<string, { title: string; description?: string }>
        )

        const prompt = `Here is titles and descriptions by event ids:\n\`\`\`${JSON.stringify(eventDetails)}\`\`\``

        // Send the prompt to AI
        const response = await client.responses.create({
            model: 'gpt-4o',
            instructions: `You are tags picker assistant. Your task is to choose 1-3 tags for event titles and descriptions input based available tags list:\n\`\`\`${JSON.stringify(
                SUBCATEGORIES
            )}\`\`\`. \nRespond in the following pure json format:\n\`\`\`{"eventId1": ["tag1", "tag2", ...], "eventIdN": ["tag1", "tag2", ...]}\`\`\``,
            input: prompt
        })

        const messageContent = response.output_text?.replace(/```json\s*/gi, '').replace(/```/g, '')
        if (!messageContent) {
            throw new Error('AI response content is null or undefined')
        }

        const tagsResponse: ITagsByEventIds = JSON.parse(messageContent)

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
