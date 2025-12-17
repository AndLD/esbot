import { Telegraf, TelegramError } from 'telegraf'
import {
    InputFile,
    InlineKeyboardButton,
    InputMediaPhoto
} from 'telegraf/typings/core/types/typegram'
import {
    MAX_MESSAGE_IMAGE_CAPTION_SIZE,
    MAX_MESSAGE_TEXT_SIZE,
    SEND_PARSED_EVENTS_TO_TELEGRAM,
    TECHNICAL_INFO_SEPARATOR,
    TELEGRAM_CHANNEL_ID,
    TELEGRAM_DELAY_BETWEEN_MESSAGES_IN_CHUNK
} from '../../utils/constants'
import {
    IMessageQueueRecord,
    ITelegramBotRecord,
    ITelegramMessage,
    MESSAGE_PART_ID
} from '../../utils/interfaces/telegram'
import {
    EVENT_STATUS,
    IMappedEventRecordBody,
    VALIDATION_REASON
} from '../../utils/interfaces/events'
import type { getSetupTelegramBot } from './getSetupTelegramBot'

import { getLogger } from '../../utils/logger'
import { Utils } from '../../utils/utils'
import { eventsService } from '../events'

const logger = getLogger('services/telegram')

const RATE_LIMITS = {
    BOT_SEND_MESSAGES_TO_CHANNEL_PER_MINUTE_LIMIT: 20
}
const SECONDS_PER_CHUNK = 60
const CHUNK_SIZE = 20

const botRecords: Record<string, ITelegramBotRecord> = {}

let queueTimeout: NodeJS.Timeout | null = null
let cleanupInterval: NodeJS.Timeout | null = null
// Use a Map for efficient lookups and deduplication. Key is event _id as a string.
const messagesQueue: Map<string, IMessageQueueRecord> = new Map()
const recentlyPostedMessages: Map<string, number> = new Map()

const MESSAGE_TTL = 3 * 60 * 60 * 1000 // 3 hours
const CLEANUP_INTERVAL = 0.5 * 60 * 60 * 1000 // 30 minutes

async function init(_setupBot: ReturnType<typeof getSetupTelegramBot>) {
    if (!process.env.TELEGRAM_BOT_TOKENS) {
        throw new Error('No TELEGRAM_BOT_TOKENS')
    }

    const tokens = process.env.TELEGRAM_BOT_TOKENS.split(',')

    tokens.forEach((token) => {
        const botRecord: ITelegramBotRecord = {
            bot: new Telegraf(token),
            queuedMessages: 0,
            locked: false,
            retryAfter: 0,
            lastMessageProcessedAt: Date.now()
        }
        const botRecordId = crypto.randomUUID()
        botRecords[botRecordId] = botRecord
    })

    Object.keys(botRecords).map((botId) =>
        _setupBot({
            botId,
            botRecords,
            isActive,
            _getTotalMessagesOnQueue,
            _pushNotPostedEventsToQueue,
            startQueue,
            stopQueue
        })
    )

    if (SEND_PARSED_EVENTS_TO_TELEGRAM) {
        startQueue()
    }
}

function _cleanupRecentlyPostedMessages() {
    const now = Date.now()
    let deletedCount = 0
    for (const [messageKey, timestamp] of recentlyPostedMessages.entries()) {
        if (now - timestamp > MESSAGE_TTL) {
            recentlyPostedMessages.delete(messageKey)
            deletedCount++
        }
    }
    if (deletedCount > 0) {
        logger.info(`Cleaned up ${deletedCount} old messages from recentlyPostedMessages.`)
    }
}

const _prepareMediaItems = async (imageUrls: string[]) => {
    const buffers = (
        await Promise.all(imageUrls.map((imageUrl) => Utils.downloadAsBuffer(imageUrl)))
    ).filter((item) => item)
    const media = []
    for (const buffer of buffers) {
        media.push({
            type: 'photo',
            media: {
                source: buffer
            } as InputFile
        } as InputMediaPhoto)
    }

    return media
}

async function postMediaGroup(
    bot: Telegraf,
    imageUrls: string[],
    message?: string,
    buttons?: InlineKeyboardButton[],
    options?: {
        throwError?: boolean
    }
) {
    if (!TELEGRAM_CHANNEL_ID) {
        throw new Error('No TELEGRAM_CHANNEL_ID specified')
    }

    try {
        if (!imageUrls.length) {
            if (message) {
                await _postMessage(bot, message, buttons)
            }

            return
        }

        const mediaGroup: InputMediaPhoto[] = await _prepareMediaItems(imageUrls)

        if (!mediaGroup.length) {
            if (message) {
                await _postMessage(bot, message, buttons)
            }

            return
        }

        if (message) {
            mediaGroup[0].caption = message
            mediaGroup[0].parse_mode = 'Markdown'
        }

        await bot.telegram.sendMediaGroup(TELEGRAM_CHANNEL_ID, mediaGroup)
    } catch (error) {
        if (options?.throwError) {
            throw error
        } else {
            logger.error(error)
        }
    }
}

async function _postMessage(bot: Telegraf, message: string, buttons: InlineKeyboardButton[] = []) {
    if (!TELEGRAM_CHANNEL_ID) {
        throw new Error('No TELEGRAM_CHANNEL_ID specified')
    }

    await bot.telegram.sendMessage(TELEGRAM_CHANNEL_ID, message, {
        parse_mode: 'Markdown',
        reply_markup: {
            inline_keyboard: [buttons]
        }
    })
}

function _getMessageKey(messageRecord: IMessageQueueRecord): string {
    return `${messageRecord._id.toString()}${messageRecord.messagePartId ? '_' + messageRecord.messagePartId : ''}`
}

function _splitMessage(messageRecord: IMessageQueueRecord, botId: string): IMessageQueueRecord[] {
    const technicalInfoIndex = messageRecord.message.text?.indexOf(TECHNICAL_INFO_SEPARATOR) ?? -1

    if (technicalInfoIndex !== -1) {
        const mainText = messageRecord.message.text.substring(0, technicalInfoIndex).trim()
        const technicalInfo = messageRecord.message.text.substring(technicalInfoIndex)
        const eventTitle = messageRecord.mappedEvent.title
        const technicalInfoWithHeader = `Event ID: ${messageRecord._id}\nTitle: ${eventTitle}${technicalInfo}`

        const technicalInfoMessage: IMessageQueueRecord = {
            ...messageRecord,
            message: {
                text: technicalInfoWithHeader,
                imageUrl: null
            },
            messagePartId: MESSAGE_PART_ID.TECH_INFO
        }

        if (mainText.length > MAX_MESSAGE_IMAGE_CAPTION_SIZE) {
            logger.warn(
                `Message caption with technical info is too long for event ${messageRecord._id}. Splitting into three messages.`
            )
            // Increment for two additional messages (main text, tech info)
            telegramService.__private__._incrementBotQueuedMessages(botId, 2)

            const imageMessage: IMessageQueueRecord = {
                ...messageRecord,
                message: {
                    ...messageRecord.message,
                    text: '' // Image only
                },
                messagePartId: MESSAGE_PART_ID.IMAGE
            }

            if (messageRecord.message.text.length > MAX_MESSAGE_TEXT_SIZE) {
                const textAndTechInfoMessage: IMessageQueueRecord = {
                    ...messageRecord,
                    message: {
                        text: messageRecord.message.text,
                        imageUrl: null
                    },
                    messagePartId: MESSAGE_PART_ID.TEXT
                }

                return [imageMessage, textAndTechInfoMessage]
            } else {
                const mainTextMessage: IMessageQueueRecord = {
                    ...messageRecord,
                    message: {
                        text: mainText,
                        imageUrl: null
                    },
                    messagePartId: MESSAGE_PART_ID.TEXT
                }

                return [imageMessage, mainTextMessage, technicalInfoMessage]
            }
        } else {
            logger.warn(
                `Message caption with technical info is too long for event ${messageRecord._id}. Splitting into two messages.`
            )
            // Increment for one additional message
            telegramService.__private__._incrementBotQueuedMessages(botId)

            const imageAndMainTextMessage: IMessageQueueRecord = {
                ...messageRecord,
                message: {
                    ...messageRecord.message,
                    text: mainText
                },
                messagePartId: MESSAGE_PART_ID.MAIN
            }
            return [imageAndMainTextMessage, technicalInfoMessage]
        }
    } else {
        logger.warn(
            `Message caption is too long for event ${messageRecord._id}. Splitting into image and text messages.`
        )
        // Increment for one additional message
        telegramService.__private__._incrementBotQueuedMessages(botId)

        const imageMessageRecord: IMessageQueueRecord = {
            ...messageRecord,
            message: {
                ...messageRecord.message,
                text: '' // Only image, no caption
            },
            messagePartId: MESSAGE_PART_ID.IMAGE
        }

        const textMessageRecord: IMessageQueueRecord = {
            ...messageRecord,
            message: {
                ...messageRecord.message,
                imageUrl: null // Only text, no image
            },
            messagePartId: MESSAGE_PART_ID.TEXT
        }

        return [imageMessageRecord, textMessageRecord]
    }
}

function _chunkMessages(
    messages: IMessageQueueRecord[],
    botId: string,
    chunkSize: number
): IMessageQueueRecord[][] {
    const messageChunks: IMessageQueueRecord[][] = []
    let currentChunk: IMessageQueueRecord[] = []

    for (const messageRecord of messages) {
        // Determine the parts for the current message
        const messageParts =
            messageRecord.message.text &&
            messageRecord.message.imageUrl &&
            messageRecord.message.text.length > MAX_MESSAGE_IMAGE_CAPTION_SIZE
                ? _splitMessage(messageRecord, botId)
                : [messageRecord]

        // Check if adding these parts would overflow the current chunk
        if (currentChunk.length + messageParts.length > chunkSize && currentChunk.length > 0) {
            messageChunks.push(currentChunk)
            currentChunk = messageParts
        } else {
            currentChunk.push(...messageParts)
        }
    }

    // Add the last chunk if it's not empty
    if (currentChunk.length > 0) {
        messageChunks.push(currentChunk)
    }

    return messageChunks
}

async function postMessagesBulk(botId: string, messages: IMessageQueueRecord[]) {
    const bot = botRecords[botId].bot

    const messageChunks = _chunkMessages(messages, botId, CHUNK_SIZE)

    const processedMessagesCount = messageChunks.reduce((acc, chunk) => acc + chunk.length, 0)

    logger.info(
        `Sending Telegram messages in a bulk. Prepared ${messageChunks.length} chunk${
            messageChunks.length !== 1 ? 's' : ''
        } from ${processedMessagesCount} messages, bot id=${botId}`
    )

    const postedEventIds = new Set<string>()

    for (const chunk of messageChunks) {
        const startTime = Date.now()
        let shouldBreakOuterLoop = false

        for (const messagesQueueRecord of chunk) {
            const message = messagesQueueRecord.message
            let retried = false

            try {
                const messageKey = _getMessageKey(messagesQueueRecord)
                if (recentlyPostedMessages.has(messageKey)) {
                    logger.info(`Message ${messageKey} has been already posted recently. Skipping.`)
                    continue
                }
                await telegramService.postMediaGroup(
                    bot,
                    message.imageUrl ? [message.imageUrl] : [],
                    message.text,
                    undefined,
                    {
                        throwError: true
                    }
                )
                if (!postedEventIds.has(messagesQueueRecord._id.toString())) {
                    await eventsService.setEventPostedAt(
                        messagesQueueRecord.mappedEvent.websiteBaseUrl,
                        messagesQueueRecord.mappedEvent.sourceEventId,
                        Date.now()
                    )
                    postedEventIds.add(messagesQueueRecord._id.toString())
                }
                recentlyPostedMessages.set(messageKey, Date.now())

                await Utils.sleep(TELEGRAM_DELAY_BETWEEN_MESSAGES_IN_CHUNK)
            } catch (error) {
                // Combine the left part of the current chunk and all next chunks into one array
                const remainingMessagesQueueRecords = chunk
                    .slice(chunk.indexOf(messagesQueueRecord))
                    .concat(...messageChunks.slice(messageChunks.indexOf(chunk) + 1))

                const endTime = Date.now()
                const elapsedSeconds = (endTime - startTime) / 1000
                const remainingSeconds =
                    (SECONDS_PER_CHUNK / CHUNK_SIZE) * (chunk.indexOf(messagesQueueRecord) + 1) -
                    elapsedSeconds

                const retry = async (
                    retryAfter: number,
                    remainingMessagesQueueRecords: IMessageQueueRecord[]
                ) => {
                    retried = true
                    shouldBreakOuterLoop = true
                    botRecords[botId].retryAfter = retryAfter
                    await Utils.sleep(retryAfter * 1000)
                    botRecords[botId].retryAfter = 0

                    logger.info('Retrying now...')

                    await postMessagesBulk(botId, remainingMessagesQueueRecords)
                }

                const showWarnLog = (
                    status: number | string,
                    remainingMessagesLength: number,
                    retryAfter: number,
                    error?: TelegramError
                ) => {
                    if (error) {
                        logger.error(error)
                    }
                    logger.warn(
                        `Got ${status} error from Telegram API for ${
                            messages.length - remainingMessagesLength
                        }/${messages.length}. Retrying after ${retryAfter.toFixed(2)} s...`
                    )
                }

                if ((error as TelegramError)?.response?.error_code === 429) {
                    const retryAfter =
                        (error as TelegramError).response.parameters?.retry_after ||
                        remainingSeconds

                    showWarnLog(429, remainingMessagesQueueRecords.length, retryAfter)

                    await retry(retryAfter, remainingMessagesQueueRecords)
                    break
                } else if ((error as TelegramError)?.response?.error_code === 400) {
                    const errorDesc = (error as TelegramError).description || ''
                    let validationReason: VALIDATION_REASON | undefined

                    if (errorDesc.includes('PHOTO_INVALID_DIMENSIONS')) {
                        validationReason = VALIDATION_REASON.IMAGE_ASPECT_RATIO_INVALID
                    } else if (errorDesc.includes('IMAGE_PROCESS_FAILED')) {
                        validationReason = VALIDATION_REASON.IMAGE_PROCESS_FAILED
                    } else if (errorDesc.includes('PHOTO_EXT_INVALID')) {
                        validationReason = VALIDATION_REASON.IMAGE_EXT_INVALID
                    }

                    if (validationReason) {
                        await eventsService.setEventError(
                            messagesQueueRecord.mappedEvent.websiteBaseUrl,
                            messagesQueueRecord.mappedEvent.sourceEventId,
                            error?.toString() || 'unknown error',
                            EVENT_STATUS.VALIDATION,
                            validationReason
                        )
                        messagesQueueRecord.validationReasons = [
                            ...(messagesQueueRecord.validationReasons || []),
                            validationReason
                        ]
                        messagesQueueRecord.message.text =
                            Utils.convertMappedEventToTelegramMessage(messagesQueueRecord).text
                    }

                    if (error?.toString().includes('message caption is too long')) {
                        logger.warn('Handling "message caption is too long" error reactively.')

                        const originalFailedRecord = remainingMessagesQueueRecords[0]

                        if (originalFailedRecord.messagePartId) {
                            logger.error(
                                `Message part ${originalFailedRecord.messagePartId} for event ${originalFailedRecord._id} is still too long. Setting event to error status.`
                            )
                            await eventsService.setEventError(
                                originalFailedRecord.mappedEvent.websiteBaseUrl,
                                originalFailedRecord.mappedEvent.sourceEventId,
                                'Split message part caption is too long',
                                EVENT_STATUS.VALIDATION,
                                VALIDATION_REASON.POSTING_EVENTS_FOR_VALIDATION_ERROR
                            )
                            // Continue to the next message in the chunk, do not retry this one.
                            continue
                        }

                        // Call the new unified function
                        const splitRecords = _splitMessage(originalFailedRecord, botId)

                        if (splitRecords.length > 1) {
                            // A split actually happened
                            // Replace the single failed message with the new split messages
                            remainingMessagesQueueRecords.splice(0, 1, ...splitRecords)
                        }

                        const retryAfter =
                            (SECONDS_PER_CHUNK / chunk.length) *
                            (chunk.indexOf(messagesQueueRecord) + 1)

                        showWarnLog(
                            400,
                            remainingMessagesQueueRecords.length,
                            retryAfter,
                            error as TelegramError
                        )

                        await retry(retryAfter, remainingMessagesQueueRecords)
                        break
                    } else if (validationReason) {
                        remainingMessagesQueueRecords[0].message.imageUrl = null
                        const retryAfter =
                            (SECONDS_PER_CHUNK / chunk.length) *
                            (chunk.indexOf(messagesQueueRecord) + 1)

                        showWarnLog(
                            400,
                            remainingMessagesQueueRecords.length,
                            retryAfter,
                            error as TelegramError
                        )

                        await retry(retryAfter, remainingMessagesQueueRecords)
                        break
                    } else {
                        logger.error(
                            `Telegram error for event ${messagesQueueRecord._id}: ${error}`
                        )
                    }
                } else if (
                    (error as any).toString().match(/(\/sendMediaGroup|\/sendMessage) failed/) ||
                    (error as any).code === 'ETIMEDOUT'
                ) {
                    const retryAfter =
                        (SECONDS_PER_CHUNK / chunk.length) *
                        (chunk.indexOf(messagesQueueRecord) + 1)

                    showWarnLog(
                        'TIMEOUT',
                        remainingMessagesQueueRecords.length,
                        retryAfter,
                        error as TelegramError
                    )

                    await retry(retryAfter, remainingMessagesQueueRecords)
                    break
                } else if (error) {
                    logger.error(error)

                    eventsService.setEventError(
                        messagesQueueRecord.mappedEvent.websiteBaseUrl,
                        messagesQueueRecord.mappedEvent.sourceEventId,
                        error?.toString() || 'unknown error',
                        EVENT_STATUS.VALIDATION,
                        VALIDATION_REASON.POSTING_EVENTS_FOR_VALIDATION_ERROR
                    )
                }
            } finally {
                if (!retried) {
                    telegramService.__private__._decrementBotQueuedMessages(botId)
                    botRecords[botId].lastMessageProcessedAt = Date.now()
                }
            }
        }

        if (shouldBreakOuterLoop) {
            break
        }

        const i = messageChunks.indexOf(chunk)

        const endTime = Date.now()
        const elapsedSeconds = (endTime - startTime) / 1000
        let remainingSeconds = (SECONDS_PER_CHUNK / CHUNK_SIZE) * (i + 1) - elapsedSeconds

        logger.info(
            `Chunk ${i + 1}/${messageChunks.length} processed. ${elapsedSeconds.toFixed(2)} s elapsed`
        )

        if (i === messageChunks.length - 1) {
            if (remainingSeconds > 0) {
                logger.info(
                    `Waiting for ${remainingSeconds.toFixed(2)} s before bot unlock, id=${botId}`
                )
                await Utils.sleep(remainingSeconds * 1000)
                logger.info(`Bot unlocked, id=${botId}`)
            }

            continue
        }

        if (remainingSeconds > 0) {
            logger.info(`Waiting for ${remainingSeconds.toFixed(2)} s before next chunk processing`)
            await Utils.sleep(remainingSeconds * 1000)
            logger.info('Next chunk processing now...')
        }
    }
}

/** Depreceted, use addEventsToQueue instead */
function addMessagesToQueue(messagesQueueRecords: IMessageQueueRecord[]) {
    if (!messagesQueueRecords.length) {
        return []
    }

    let addedCount = 0
    for (const record of messagesQueueRecords) {
        const recordId = record._id.toString()
        const messageKey = _getMessageKey(record)
        if (!messagesQueue.has(recordId) && !recentlyPostedMessages.has(messageKey)) {
            messagesQueue.set(recordId, record)
            addedCount++
        }
    }

    if (addedCount > 0) {
        logger.debug(`Queued ${addedCount} new messages.`)
    }
    if (messagesQueueRecords.length > addedCount) {
        logger.info(
            `Skipped ${
                messagesQueueRecords.length - addedCount
            } messages already in the queue or recently posted.`
        )
    }

    return messagesQueueRecords.filter((record) => messagesQueue.has(record._id.toString()))
}

function addEventsToQueue(
    eventRecordBodies: IMappedEventRecordBody[],
    callback?: (messages: ITelegramMessage[]) => void
) {
    const messageQueueRecords: IMessageQueueRecord[] = eventRecordBodies
        .filter(Utils.eventServiceFilters.filterTelegramQueueCandidates)
        .map((eventRecordBody) => ({
            _id: eventRecordBody._id,
            message: Utils.convertMappedEventToTelegramMessage(eventRecordBody),
            mappedEvent: eventRecordBody.event,
            status: eventRecordBody.status,
            duplicationStatus: eventRecordBody.duplicationStatus,
            imageValidationStatus: eventRecordBody.imageValidationStatus,
            validationReasons: eventRecordBody.validationReasons
        }))

    if (callback) {
        callback(messageQueueRecords.map((messageQueueRecord) => messageQueueRecord.message))
    }

    return telegramService.addMessagesToQueue(messageQueueRecords)
}

let i = 0
async function _processQueue() {
    const STALLED_TIMEOUT = 5 * 60 * 1000 // 5 minutes

    // Watchdog for stalled bots
    for (const botId in botRecords) {
        const botRecord = botRecords[botId]
        if (
            botRecord.queuedMessages > 0 &&
            !botRecord.locked &&
            Date.now() - botRecord.lastMessageProcessedAt > STALLED_TIMEOUT
        ) {
            logger.warn(
                `Bot ${botId} appears to be stalled with ${botRecord.queuedMessages} queued messages. Resetting counter.`
            )
            botRecord.queuedMessages = 0
            botRecord.lastMessageProcessedAt = Date.now() // Update timestamp to prevent immediate re-triggering
        }
    }

    i++
    const botIds = Object.keys(botRecords)

    if (i % 30 === 0) {
        i = 0
        logger.info(`Processing messages queue. ${messagesQueue.size} items on queue`)
    }

    if (!botIds.length || messagesQueue.size === 0) {
        return
    }

    for (const botId of botIds) {
        const botRecord = botRecords[botId]

        if (botRecord.queuedMessages === 0 && !botRecord.locked) {
            const messagesToSend: IMessageQueueRecord[] = []
            const keys = Array.from(messagesQueue.keys()).slice(
                0,
                RATE_LIMITS.BOT_SEND_MESSAGES_TO_CHANNEL_PER_MINUTE_LIMIT
            )
            for (const key of keys) {
                messagesToSend.push(messagesQueue.get(key)!)
                messagesQueue.delete(key)
            }

            if (messagesToSend.length > 0) {
                botRecord.queuedMessages += messagesToSend.length
                botRecord.locked = true
                telegramService.postMessagesBulk(botId, messagesToSend).finally(async () => {
                    // Wait for a random time between 0 and 1 seconds before unlocking
                    const jitter = Math.random() * 1000
                    await Utils.sleep(jitter)
                    botRecord.locked = false
                    botRecord.lastMessageProcessedAt = Date.now()
                })
            }
        }
    }
}

function _decrementBotQueuedMessages(botId: string) {
    if (botRecords[botId].queuedMessages > 0) {
        botRecords[botId].queuedMessages--
    }
}

function _incrementBotQueuedMessages(botId: string, value = 1) {
    botRecords[botId].queuedMessages += value
}

function stopQueue() {
    if (queueTimeout) {
        clearInterval(queueTimeout)
        queueTimeout = null
    }
    if (cleanupInterval) {
        clearInterval(cleanupInterval)
        cleanupInterval = null
    }
}

function startQueue() {
    if (SEND_PARSED_EVENTS_TO_TELEGRAM && !queueTimeout) {
        queueTimeout = setInterval(telegramService.__private__._processQueue, 1000)
        cleanupInterval = setInterval(_cleanupRecentlyPostedMessages, CLEANUP_INTERVAL)
    }
}

function _getTotalMessagesOnQueue() {
    return (
        messagesQueue.size +
        Object.values(botRecords).reduce((acc, curr) => acc + curr.queuedMessages, 0)
    )
}

async function _pushNotPostedEventsToQueue() {
    const eventRecords = await eventsService.getNotPostedEvents()

    const messagesQueueRecords = telegramService.addEventsToQueue(eventRecords)

    return messagesQueueRecords
}

function isActive() {
    return !!queueTimeout
}

export const telegramService = {
    init,
    postMediaGroup,
    postMessagesBulk,
    addMessagesToQueue,
    addEventsToQueue,
    stopQueue,
    startQueue,
    isActive,
    __private__: {
        _processQueue,
        botRecords,
        messagesQueue,
        recentlyPostedMessages,
        _decrementBotQueuedMessages,
        _incrementBotQueuedMessages
    }
}
