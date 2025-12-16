import { Telegraf, TelegramError } from 'telegraf'
import { InputFile, InlineKeyboardButton } from 'telegraf/typings/core/types/typegram'
import {
    environment,
    MAX_MESSAGE_IMAGE_CAPTION_SIZE,
    MAX_MESSAGE_TEXT_SIZE,
    OPENAI_BATCH_MODE_ENABLED,
    SEND_PARSED_EVENTS_TO_TELEGRAM,
    TECHNICAL_INFO_SEPARATOR,
    TELEGRAM_CHANNEL_ID,
    TELEGRAM_DELAY_BETWEEN_MESSAGES_IN_CHUNK,
    WEBSITES,
    WEBSITES_API
} from '../utils/constants'
import { InputMediaPhoto } from 'telegraf/typings/core/types/typegram'
import { getLogger } from '../utils/logger'
import { websitesService } from './websites'
import { cronService } from './cron'
import { jsonService } from './json'
import {
    IMessageQueueRecord,
    ITelegramBotRecord,
    ITelegramMessage,
    MESSAGE_PART_ID
} from '../utils/interfaces/telegram'
import { Utils } from '../utils/utils'
import { eventsService } from './events'
import { aiQueueService } from './ai/aiQueue'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedEventRecordBody,
    VALIDATION_REASON
} from '../utils/interfaces/events'
import { websiteServiceUtils } from './websites/utils'
import { csDuplicationCheckService } from './csDuplicationCheck'
import { imageValidationService } from './imageValidation'
import { imageOcrService } from './imageOcr'
import { aiBatchesService } from './ai/aiBatches'
import { AI_BATCH_STATUS } from '../utils/interfaces/ai'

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

async function init() {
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

    Object.keys(botRecords).map(_setupBot)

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

async function _setupBot(botId: string) {
    const bot = botRecords[botId].bot

    bot.on('text', async (ctx) => {
        const message = ctx.message.text

        if (message === 'parse') {
            ctx.reply('Parsing...')
            websitesService.parseWebsites()
        } else if (message.startsWith('parse')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            const enabled = jsonService.getWebsiteDetails(WEBSITES[websiteLabel]).enabled
            if (enabled) {
                websitesService.parseWebsite(WEBSITES[websiteLabel])
            } else {
                ctx.reply(`${websiteLabel} website parsing is disabled. Enable first`)
            }
        } else if (message === 'stop_cron') {
            cronService.stopCron()
            await ctx.reply('Cron stopped')
        } else if (message === 'start_cron') {
            cronService.init()
            await ctx.reply('Cron started')
        } else if (message === 'stop_ai') {
            aiQueueService.stopQueue()
            aiBatchesService.stopQueue()
            await ctx.reply('AI queue stopped')
        } else if (message === 'start_ai') {
            aiQueueService.startQueue()
            aiBatchesService.startQueue()
            await ctx.reply('AI queue started')
        } else if (message.startsWith('set_date')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            if (websiteLabel) {
                let date = splitted[2]
                if (!date.endsWith('Z')) {
                    date = new Date(date).toISOString()
                }
                jsonService.setLastDatePickedForWebsite(WEBSITES[websiteLabel], date)

                await ctx.reply(`Last event parsed date successfully updated for ${websiteLabel}.`)
            } else {
                await ctx.reply('Missing website label')
            }
        } else if (message.startsWith('get_batches')) {
            // Fetch all batches, sort them by createdAt DESC, and display in list, where each item includes _id, status and inputData array size
            try {
                // TODO: Remove?
                // // MOCK DATA
                // const mockBatches = [
                //     {
                //         _id: 'mock_id_1',
                //         status: AI_BATCH_STATUS.ACTIVE,
                //         inputData: new Array(20),
                //         createdAt: new Date(),
                //         inputSentAt: new Date(),
                //         checkedAt: new Date(Date.now() - 3600 * 1000),
                //         outputReceivedAt: new Date()
                //     },
                //     {
                //         _id: 'mock_id_2',
                //         status: AI_BATCH_STATUS.REMOTE_PROCESSING,
                //         inputData: new Array(15),
                //         createdAt: new Date(Date.now() - 3600 * 1000),
                //         inputSentAt: new Date(Date.now() - 3600 * 1000),
                //         checkedAt: new Date(Date.now() - 3600 * 1000),
                //         outputReceivedAt: null
                //     },
                //     {
                //         _id: 'mock_id_3',
                //         status: AI_BATCH_STATUS.READY_TO_SEND,
                //         inputData: new Array(50),
                //         createdAt: new Date(Date.now() - 7200 * 1000),
                //         inputSentAt: null,
                //         checkedAt: new Date(Date.now() - 3600 * 1000),
                //         outputReceivedAt: null
                //     }
                // ]
                // const totalBatches = mockBatches.length
                // const topBatches = mockBatches

                const totalBatches = await aiBatchesService.countAllBatches()
                const topBatches = await aiBatchesService.getAllBatches(10)

                const getStatusIcon = (batchStatus: AI_BATCH_STATUS) => {
                    switch (batchStatus) {
                        case AI_BATCH_STATUS.ACTIVE: {
                            return '🚩'
                        }
                        case AI_BATCH_STATUS.READY_TO_SEND: {
                            return '➡️'
                        }
                        case AI_BATCH_STATUS.REMOTE_PROCESSING: {
                            return '⏳'
                        }
                        case AI_BATCH_STATUS.ERROR: {
                            return '🚨'
                        }
                        case AI_BATCH_STATUS.POST_PROCESSING: {
                            return '⌛'
                        }
                        case AI_BATCH_STATUS.COMPLETED: {
                            return '✅'
                        }
                    }
                }

                let response = `Found ${totalBatches} batches. Showing top ${topBatches.length}.\n`
                if (topBatches.length > 0) {
                    response += topBatches
                        .map((batch) => {
                            let batchInfo = `\n${getStatusIcon(batch.status)} Status: ${
                                batch.status
                            }\n> ID: ${batch._id}\n>> Inputs: ${batch.inputData.length}\n> Created At: ${new Date(
                                batch.createdAt
                            ).toISOString()}`
                            if (batch.inputSentAt) {
                                batchInfo += `\n> Sent At: ${new Date(
                                    batch.inputSentAt
                                ).toISOString()}`
                            }
                            if (batch.checkedAt) {
                                batchInfo += `\n> Checked At: ${new Date(
                                    batch.checkedAt
                                ).toISOString()}`
                            }
                            if (batch.outputReceivedAt) {
                                batchInfo += `\n> Finished At: ${new Date(
                                    batch.outputReceivedAt
                                ).toISOString()}`
                            }
                            return batchInfo
                        })
                        .join('\n')
                } else {
                    response = 'No batches found.'
                }

                await ctx.reply(response)
            } catch (error) {
                logger.error('Error fetching batches status:', error)
                await ctx.reply('An error occurred while fetching batches status.')
            }
        } else if (message.startsWith('get_status')) {
            const websites = jsonService.getData().websites

            const shortEvents = await eventsService.getAllShortEvents()

            const counters = {
                postedEventsCount: 0,
                notPostedEventsCount: 0,
                eventsWithErrorCount: 0,
                eventsCountByStatuses: {
                    [EVENT_STATUS.READY]: 0,
                    [EVENT_STATUS.BUILD]: 0,
                    [EVENT_STATUS.AI_TAGS_GENERATION]: 0,
                    [EVENT_STATUS.VALIDATION]: 0,
                    [EVENT_STATUS.ERROR]: 0
                } as Record<EVENT_STATUS, number>,
                eventsCountByDuplicationStatuses: {
                    [EVENT_DUPLICATION_STATUS.READY]: 0,
                    [EVENT_DUPLICATION_STATUS.CS_DUPLICATION]: 0,
                    [EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING]: 0
                } as Record<EVENT_DUPLICATION_STATUS, number>,
                eventsCountByImageValidationStatuses: {
                    [EVENT_IMAGE_VALIDATION_STATUS.READY]: 0,
                    [EVENT_IMAGE_VALIDATION_STATUS.PENDING]: 0,
                    [EVENT_IMAGE_VALIDATION_STATUS.INVALID]: 0
                } as Record<EVENT_IMAGE_VALIDATION_STATUS, number>,
                eventsCountByImageOcrStatuses: {
                    [EVENT_IMAGE_OCR_STATUS.SKIPPED]: 0,
                    [EVENT_IMAGE_OCR_STATUS.PENDING]: 0,
                    [EVENT_IMAGE_OCR_STATUS.ERROR]: 0,
                    [EVENT_IMAGE_OCR_STATUS.READY]: 0
                } as Record<EVENT_IMAGE_OCR_STATUS, number>,
                eventsCountByReadyDuplicationStatus: {
                    [EVENT_STATUS.READY]: 0,
                    [EVENT_STATUS.BUILD]: 0,
                    [EVENT_STATUS.AI_TAGS_GENERATION]: 0,
                    [EVENT_STATUS.VALIDATION]: 0,
                    [EVENT_STATUS.ERROR]: 0
                } as Record<EVENT_STATUS, number>,
                eventsCountByWebsitesReadyDuplication: {
                    [WEBSITES.RA]: 0,
                    [WEBSITES.DICE]: 0,
                    [WEBSITES.TICKETMASTER]: 0,
                    [WEBSITES.AXS]: 0,
                    [WEBSITES.EVENTBRITE]: 0,
                    [WEBSITES.ALLEVENTS]: 0,
                    [WEBSITES.TODAYTIX]: 0,
                    [WEBSITES.STUBHUB]: 0,
                    [WEBSITES.LIVENATION]: 0,
                    [WEBSITES.SEATGEEK]: 0,
                    [WEBSITES.VIVIDSEATS]: 0,
                    OTHER: 0
                } as Record<WEBSITES | 'OTHER', number>,
                eventsWithEmptyTagsCount: 0,
                eventsCountByWebsites: {
                    [WEBSITES.RA]: 0,
                    [WEBSITES.DICE]: 0,
                    [WEBSITES.TICKETMASTER]: 0,
                    [WEBSITES.AXS]: 0,
                    [WEBSITES.EVENTBRITE]: 0,
                    [WEBSITES.ALLEVENTS]: 0,
                    [WEBSITES.TODAYTIX]: 0,
                    [WEBSITES.STUBHUB]: 0,
                    [WEBSITES.LIVENATION]: 0,
                    [WEBSITES.SEATGEEK]: 0,
                    [WEBSITES.VIVIDSEATS]: 0,
                    OTHER: 0
                } as Record<WEBSITES | 'OTHER', number>,
                eventsCountByWebsitesAndPostedAt: {
                    [WEBSITES.RA]: 0,
                    [WEBSITES.DICE]: 0,
                    [WEBSITES.TICKETMASTER]: 0,
                    [WEBSITES.AXS]: 0,
                    [WEBSITES.EVENTBRITE]: 0,
                    [WEBSITES.ALLEVENTS]: 0,
                    [WEBSITES.TODAYTIX]: 0,
                    [WEBSITES.STUBHUB]: 0,
                    [WEBSITES.LIVENATION]: 0,
                    [WEBSITES.SEATGEEK]: 0,
                    [WEBSITES.VIVIDSEATS]: 0,
                    OTHER: 0
                } as Record<WEBSITES | 'OTHER', number>
            }

            for (const shortEvent of shortEvents) {
                // getCountOfEventsByPostedAtExist(true) and getCountOfEventsByPostedAtExist(false)
                if (
                    (shortEvent.status === EVENT_STATUS.READY ||
                        shortEvent.status === EVENT_STATUS.VALIDATION) &&
                    shortEvent.postedAt
                ) {
                    counters.postedEventsCount++

                    if (
                        shortEvent.event.websiteBaseUrl in counters.eventsCountByWebsitesAndPostedAt
                    ) {
                        counters.eventsCountByWebsitesAndPostedAt[shortEvent.event.websiteBaseUrl]++
                    } else {
                        counters.eventsCountByWebsitesAndPostedAt.OTHER = 1
                    }
                } else if (
                    (shortEvent.status === EVENT_STATUS.READY ||
                        shortEvent.status === EVENT_STATUS.VALIDATION) &&
                    !shortEvent.error
                ) {
                    counters.notPostedEventsCount++
                }

                // getCountOfErroredEvents
                if (shortEvent.error) {
                    counters.eventsWithErrorCount++
                }

                // getCountOfEventsWithEmptyTags
                if (shortEvent.status in counters.eventsCountByStatuses) {
                    counters.eventsCountByStatuses[shortEvent.status]++
                }

                // Count events by duplication statuses
                if (shortEvent.duplicationStatus in counters.eventsCountByDuplicationStatuses) {
                    counters.eventsCountByDuplicationStatuses[shortEvent.duplicationStatus]++
                }

                // Count events by image validation statuses
                if (
                    shortEvent.imageValidationStatus in
                    counters.eventsCountByImageValidationStatuses
                ) {
                    counters.eventsCountByImageValidationStatuses[
                        shortEvent.imageValidationStatus
                    ]++
                }

                // Count events by image ocr statuses
                if (shortEvent.imageOcrStatus in counters.eventsCountByImageOcrStatuses) {
                    counters.eventsCountByImageOcrStatuses[shortEvent.imageOcrStatus]++
                }

                if (shortEvent.duplicationStatus === EVENT_DUPLICATION_STATUS.READY) {
                    // Count events by statuses (event duplication status is READY)
                    if (shortEvent.status in counters.eventsCountByReadyDuplicationStatus) {
                        counters.eventsCountByReadyDuplicationStatus[shortEvent.status]++
                    }

                    // Count events by websites (event duplication status is READY)
                    if (
                        shortEvent.event.websiteBaseUrl in
                        counters.eventsCountByWebsitesReadyDuplication
                    ) {
                        counters.eventsCountByWebsitesReadyDuplication[
                            shortEvent.event.websiteBaseUrl
                        ]++
                    } else {
                        counters.eventsCountByWebsitesReadyDuplication.OTHER++
                    }
                }

                // getCountOfEventsWithEmptyTags
                if (
                    shortEvent.status === EVENT_STATUS.VALIDATION &&
                    ((shortEvent.event.tags && shortEvent.event.tags.length === 0) ||
                        shortEvent.event.tags === null)
                ) {
                    counters.eventsWithEmptyTagsCount++
                }

                // Count events by websites
                if (counters.eventsCountByWebsites) {
                    if (shortEvent.event.websiteBaseUrl in counters.eventsCountByWebsites) {
                        counters.eventsCountByWebsites[shortEvent.event.websiteBaseUrl]++
                    } else {
                        counters.eventsCountByWebsites.OTHER = 1
                    }
                }
            }

            let message = `Env: ${environment}.\n`
            message += `\nServices:`
            message += `\n${telegramService.isActive() ? '✅' : '❌'} Telegram posting service (queue)`
            message += `\n${cronService.isActive() ? '✅' : '❌'} Websites parsing service (queue)`
            message += `\n${csDuplicationCheckService.isActive() ? '✅' : '❌'} CS duplication check service`
            message += `\n${imageValidationService.isActive() ? '✅' : '❌'} Image validation service`
            message += `\n${imageOcrService.isActive() ? '✅' : '❌'} Image OCR service`
            message += `\n${aiQueueService.isActive() ? '✅' : '❌'} AI tags generation service (queue)`
            message += `\n${aiBatchesService.isBatchesQueueActive() ? '✅' : '❌'} AI batches service (queue)`
            message += `\n${aiBatchesService.isBatchesStatusCheckActive() ? '✅' : '❌'} AI batches service (status check)`

            message += `\n\nBots (count of bots: ${Object.keys(botRecords).length}):\n${Object.values(
                botRecords
            )
                .map((botRecord) => {
                    const botName = `${botRecord.bot.botInfo?.first_name} (${botRecord.queuedMessages})`
                    return `${
                        botRecord.locked
                            ? `❌ ${botName}. ${
                                  botRecord.retryAfter
                                      ? `Retry After ${botRecord.retryAfter.toFixed(2)}s`
                                      : ''
                              }`
                            : `✅ ${botName}`
                    }`
                })
                .join('\n')}`

            message += '\n\nWebsites:'

            let url: WEBSITES
            for (url in websites) {
                message += `\n${websites[url].enabled ? '✅' : '❌'} ${Utils.getEnumKeyByValue(
                    WEBSITES,
                    url
                )}: ${websites[url].lastDatePicked} (${WEBSITES_API[url].dateType})${
                    websites[url].maxEventsPerSession
                        ? ` ${websites[url].maxEventsPerSession} events per session`
                        : ''
                }`
            }

            message += `\n\nPosted events: ${counters.postedEventsCount}`
            message += `\nNot posted events: ${counters.notPostedEventsCount}`
            message += `\nEvents with empty tags: ${counters.eventsWithEmptyTagsCount}`
            message += `\nEvents with error (with / without ERROR status): ${counters.eventsWithErrorCount}`

            message += `\n\nEvents by statuses:`
            Object.keys(counters.eventsCountByStatuses).length
                ? Object.entries(counters.eventsCountByStatuses).forEach((entry) => {
                      message += `
- ${entry[0]}: ${entry[1]}`
                  })
                : '\n-'

            message += `\n\nEvents by statuses (duplication status is READY):`
            Object.keys(counters.eventsCountByReadyDuplicationStatus).length
                ? Object.entries(counters.eventsCountByReadyDuplicationStatus).forEach((entry) => {
                      message += `\n- ${entry[0]}: ${entry[1]}`
                  })
                : '\n-'

            message += `\n\nEvents by duplication statuses:`
            Object.keys(counters.eventsCountByDuplicationStatuses).length
                ? Object.entries(counters.eventsCountByDuplicationStatuses).forEach((entry) => {
                      message += `\n- ${entry[0]}: ${entry[1]}`
                  })
                : '\n-'

            message += `\n\nEvents by image validation statuses:`
            Object.keys(counters.eventsCountByImageValidationStatuses).length
                ? Object.entries(counters.eventsCountByImageValidationStatuses).forEach((entry) => {
                      message += `\n- ${entry[0]}: ${entry[1]}`
                  })
                : '\n-'

            message += `\n\nEvents by image OCR statuses:`
            Object.keys(counters.eventsCountByImageOcrStatuses).length
                ? Object.entries(counters.eventsCountByImageOcrStatuses).forEach((entry) => {
                      message += `\n- ${entry[0]}: ${entry[1]}`
                  })
                : '\n-'

            message += `\n\nEvents by WEBSITES:`
            Object.keys(counters.eventsCountByWebsites).length
                ? Object.entries(counters.eventsCountByWebsites).forEach((entry) => {
                      message += `\n- ${Utils.getEnumKeyByValue(WEBSITES, entry[0]) || 'OTHER'}: ${entry[1]}`
                  })
                : '\n-'

            message += `\n\nEvents by WEBSITES (duplication status is READY):`
            Object.keys(counters.eventsCountByWebsitesReadyDuplication).length
                ? Object.entries(counters.eventsCountByWebsitesReadyDuplication).forEach(
                      (entry) => {
                          message += `\n- ${Utils.getEnumKeyByValue(WEBSITES, entry[0]) || 'OTHER'}: ${entry[1]}`
                      }
                  )
                : '\n-'

            message += `\n\nEvents by WEBSITES (posted):`
            Object.keys(counters.eventsCountByWebsitesAndPostedAt).length
                ? Object.entries(counters.eventsCountByWebsitesAndPostedAt).forEach((entry) => {
                      message += `\n- ${Utils.getEnumKeyByValue(WEBSITES, entry[0]) || 'OTHER'}: ${entry[1]}`
                  })
                : '\n-'

            const messagesInQueue = _getTotalMessagesOnQueue()
            message += `\n\nMessages queue items: ${messagesInQueue}`
            message += `\nGenerate tags queue items: ${aiQueueService.getGenerateTagsQueueItemsCount()}`
            message += `\nImage OCR queue items: ${imageOcrService.getQueueItemsCount()}`

            await ctx.reply(message)
        } else if (message === 'getstat') {
            const websites = jsonService.getData().websites

            const shortEvents = await eventsService.getAllShortEvents()

            const counters = {
                postedEventsCount: 0,
                eventsCountByWebsitesReadyDuplication: {
                    [WEBSITES.RA]: 0,
                    [WEBSITES.DICE]: 0,
                    [WEBSITES.TICKETMASTER]: 0,
                    [WEBSITES.AXS]: 0,
                    [WEBSITES.EVENTBRITE]: 0,
                    [WEBSITES.ALLEVENTS]: 0,
                    [WEBSITES.TODAYTIX]: 0,
                    [WEBSITES.STUBHUB]: 0,
                    [WEBSITES.LIVENATION]: 0,
                    [WEBSITES.SEATGEEK]: 0,
                    [WEBSITES.VIVIDSEATS]: 0,
                    OTHER: 0
                } as Record<WEBSITES | 'OTHER', number>,
                eventsCountByWebsites: {
                    [WEBSITES.RA]: 0,
                    [WEBSITES.DICE]: 0,
                    [WEBSITES.TICKETMASTER]: 0,
                    [WEBSITES.AXS]: 0,
                    [WEBSITES.EVENTBRITE]: 0,
                    [WEBSITES.ALLEVENTS]: 0,
                    [WEBSITES.TODAYTIX]: 0,
                    [WEBSITES.STUBHUB]: 0,
                    [WEBSITES.LIVENATION]: 0,
                    [WEBSITES.SEATGEEK]: 0,
                    [WEBSITES.VIVIDSEATS]: 0,
                    OTHER: 0
                } as Record<WEBSITES | 'OTHER', number>,
                eventsCountByWebsitesAndPostedAt: {
                    [WEBSITES.RA]: 0,
                    [WEBSITES.DICE]: 0,
                    [WEBSITES.TICKETMASTER]: 0,
                    [WEBSITES.AXS]: 0,
                    [WEBSITES.EVENTBRITE]: 0,
                    [WEBSITES.ALLEVENTS]: 0,
                    [WEBSITES.TODAYTIX]: 0,
                    [WEBSITES.STUBHUB]: 0,
                    [WEBSITES.LIVENATION]: 0,
                    [WEBSITES.SEATGEEK]: 0,
                    [WEBSITES.VIVIDSEATS]: 0,
                    OTHER: 0
                } as Record<WEBSITES | 'OTHER', number>
            }

            for (const shortEvent of shortEvents) {
                // getCountOfEventsByPostedAtExist(true) and getCountOfEventsByPostedAtExist(false)
                if (
                    (shortEvent.status === EVENT_STATUS.READY ||
                        shortEvent.status === EVENT_STATUS.VALIDATION) &&
                    shortEvent.postedAt
                ) {
                    counters.postedEventsCount++

                    if (
                        shortEvent.event.websiteBaseUrl in counters.eventsCountByWebsitesAndPostedAt
                    ) {
                        counters.eventsCountByWebsitesAndPostedAt[shortEvent.event.websiteBaseUrl]++
                    } else {
                        counters.eventsCountByWebsitesAndPostedAt.OTHER = 1
                    }
                }

                if (shortEvent.duplicationStatus === EVENT_DUPLICATION_STATUS.READY) {
                    // Count events by websites (event duplication status is READY)
                    if (
                        shortEvent.event.websiteBaseUrl in
                        counters.eventsCountByWebsitesReadyDuplication
                    ) {
                        counters.eventsCountByWebsitesReadyDuplication[
                            shortEvent.event.websiteBaseUrl
                        ]++
                    } else {
                        counters.eventsCountByWebsitesReadyDuplication.OTHER++
                    }
                }

                // Count events by websites
                if (counters.eventsCountByWebsites) {
                    if (shortEvent.event.websiteBaseUrl in counters.eventsCountByWebsites) {
                        counters.eventsCountByWebsites[shortEvent.event.websiteBaseUrl]++
                    } else {
                        counters.eventsCountByWebsites.OTHER = 1
                    }
                }
            }

            let message = `Env: ${environment}.\n`

            message += `\nPosted events: ${counters.postedEventsCount}`

            message += `\n\nEvents by WEBSITES:`
            Object.keys(counters.eventsCountByWebsites).length
                ? Object.entries(counters.eventsCountByWebsites).forEach((entry) => {
                      message += `\n- ${Utils.getEnumKeyByValue(WEBSITES, entry[0]) || 'OTHER'}: ${entry[1]}`
                  })
                : '\n-'

            message += `\n\nEvents by WEBSITES (duplication status is READY):`
            Object.keys(counters.eventsCountByWebsitesReadyDuplication).length
                ? Object.entries(counters.eventsCountByWebsitesReadyDuplication).forEach(
                      (entry) => {
                          message += `\n- ${Utils.getEnumKeyByValue(WEBSITES, entry[0]) || 'OTHER'}: ${entry[1]}`
                      }
                  )
                : '\n-'

            message += `\n\nEvents by WEBSITES (posted):`
            Object.keys(counters.eventsCountByWebsitesAndPostedAt).length
                ? Object.entries(counters.eventsCountByWebsitesAndPostedAt).forEach((entry) => {
                      message += `\n- ${Utils.getEnumKeyByValue(WEBSITES, entry[0]) || 'OTHER'}: ${entry[1]}`
                  })
                : '\n-'

            const messagesInQueue = _getTotalMessagesOnQueue()
            message += `\n\nMessages queue items: ${messagesInQueue}`
            message += `\nGenerate tags queue items: ${aiQueueService.getGenerateTagsQueueItemsCount()}`

            await ctx.reply(message)
        } else if (message === 'ping') {
            await ctx.reply("I'm alive")
        } else if (message.startsWith('start_all_services')) {
            const splitted = message.split(' ')
            const exceptions =
                splitted.length > 2 && splitted[1] === 'except' ? splitted.slice(2) : []

            if (!exceptions.includes('telegram_queue')) {
                telegramService.startQueue()
            }
            if (!exceptions.includes('parsing_cron')) {
                cronService.init()
            }
            if (!exceptions.includes('AI')) {
                aiQueueService.startQueue()
                aiBatchesService.startQueue()
            }
            if (!exceptions.includes('OCR')) {
                imageOcrService.init()
            }
            if (!exceptions.includes('image_validation')) {
                imageValidationService.init()
            }
            if (!exceptions.includes('CSDC')) {
                csDuplicationCheckService.init()
            }
            await ctx.reply('All services started.')
        } else if (message.startsWith('stop_all_services')) {
            const splitted = message.split(' ')
            const exceptions =
                splitted.length > 2 && splitted[1] === 'except' ? splitted.slice(2) : []

            if (!exceptions.includes('parsing_cron')) {
                cronService.stopCron()
            }
            if (!exceptions.includes('AI')) {
                aiQueueService.stopQueue()
                aiBatchesService.stopQueue()
            }
            if (!exceptions.includes('OCR')) {
                imageOcrService.stop()
            }
            if (!exceptions.includes('image_validation')) {
                imageValidationService.stop()
            }
            if (!exceptions.includes('CSDC')) {
                csDuplicationCheckService.stop()
            }
            if (!exceptions.includes('telegram_queue')) {
                telegramService.stopQueue()
            }
            await ctx.reply('All services stopped.')
        } else if (message.startsWith('start_service ')) {
            const splitted = message.split(' ')
            const serviceName = splitted[1]
            let reply = 'Unknown service'

            switch (serviceName) {
                case 'telegram_queue':
                    telegramService.startQueue()
                    reply = 'Telegram queue started'
                    break
                case 'parsing_cron':
                    cronService.init()
                    reply = 'Cron service started'
                    break
                case 'AI':
                    aiQueueService.startQueue()
                    aiBatchesService.startQueue()
                    reply = 'AI queue started'
                    break
                case 'OCR':
                    imageOcrService.init()
                    reply = 'Image OCR service started'
                    break
                case 'image_validation':
                    imageValidationService.init()
                    reply = 'Image validation service started'
                    break
                case 'CSDC':
                    csDuplicationCheckService.init()
                    reply = 'CS duplication check started'
                    break
            }
            await ctx.reply(reply)
        } else if (message.startsWith('stop_service ')) {
            const splitted = message.split(' ')
            const serviceName = splitted[1]
            let reply = 'Unknown service'

            switch (serviceName) {
                case 'telegram_queue':
                    telegramService.stopQueue()
                    reply = 'Telegram queue stopped'
                    break
                case 'parsing_cron':
                    cronService.stopCron()
                    reply = 'Cron service stopped'
                    break
                case 'AI':
                    aiQueueService.stopQueue()
                    aiBatchesService.stopQueue()
                    reply = 'AI queue stopped'
                    break
                case 'OCR':
                    imageOcrService.stop()
                    reply = 'Image OCR service stopped'
                    break
                case 'image_validation':
                    imageValidationService.stop()
                    reply = 'Image validation service stopped'
                    break
                case 'CSDC':
                    csDuplicationCheckService.stop()
                    reply = 'CS duplication check stopped'
                    break
            }
            await ctx.reply(reply)
        } else if (message === 'enable_all_websites') {
            const data = jsonService.getData()
            for (const key in data.websites) {
                data.websites[key as WEBSITES].enabled = true
            }
            jsonService.saveData(data)
            await ctx.reply('Updated')
        } else if (message === 'disable_all_websites') {
            const data = jsonService.getData()
            for (const key in data.websites) {
                data.websites[key as WEBSITES].enabled = false
            }
            jsonService.saveData(data)
            await ctx.reply('Updated')
        } else if (message.startsWith('enable_website')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            if (websiteLabel) {
                jsonService.setWebsiteEnabled(WEBSITES[websiteLabel], true)
                await ctx.reply('Updated')
            } else {
                await ctx.reply('Missing website label')
            }
        } else if (message.startsWith('disable_website')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            if (websiteLabel) {
                jsonService.setWebsiteEnabled(WEBSITES[websiteLabel], false)
                await ctx.reply('Updated')
            } else {
                await ctx.reply('Missing website label')
            }
        } else if (message === 'process_unposted') {
            const messagesQueueRecords = await _pushNotPostedEventsToQueue()
            await ctx.reply(`Queued ${messagesQueueRecords.length} unposted events`)
        } else if (message.startsWith('delete_spam_events')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            const eventUrl = splitted[2]
            const deletedCount = await eventsService.deleteSpamEventsByUrl(
                WEBSITES[websiteLabel],
                eventUrl
            )
            await ctx.reply(`Deleted ${deletedCount} events.`)
        } else if (message.startsWith('count_spam_events_by_url')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            const eventUrl = splitted[2]
            const count = await eventsService.getCountOfSpamEventsByUrl(
                WEBSITES[websiteLabel],
                eventUrl
            )
            await ctx.reply(`${count} spam events by URL.`)
        } else if (message.startsWith('count_spam_events')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            const count = await eventsService.getCountOfSpamEvents(WEBSITES[websiteLabel])
            await ctx.reply(`${count} spam events.`)
        } else if (message.startsWith('set_cookies')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            const cookies = splitted.slice(2).join(' ')
            if (websiteLabel && cookies) {
                const websiteDetails = jsonService.getWebsiteDetails(WEBSITES[websiteLabel])
                jsonService.setWebsiteDetails(WEBSITES[websiteLabel], {
                    ...websiteDetails,
                    cookies
                })
                await ctx.reply(`Cookies updated.`)
            } else {
                await ctx.reply('Missing website label or cookies.')
            }
        } else if (message.startsWith('clear_cookies')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            if (websiteLabel) {
                const { cookies, ...websiteDetails } = jsonService.getWebsiteDetails(
                    WEBSITES[websiteLabel]
                )
                jsonService.setWebsiteDetails(WEBSITES[websiteLabel], websiteDetails)
                await ctx.reply(`Cookies updated.`)
            } else {
                await ctx.reply('Missing website label')
            }
        } else if (message.startsWith('get_cookies')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            if (websiteLabel) {
                const cookies = jsonService.getWebsiteDetails(WEBSITES[websiteLabel])?.cookies
                await ctx.reply(cookies ? `Cookies: "${cookies}".` : 'Cookies not set.')
            } else {
                await ctx.reply('Missing website label')
            }
        } else if (message === 'load_ai_queue') {
            const processingEventRecords = await eventsService.getEventsByStatus(
                EVENT_STATUS.AI_TAGS_GENERATION,
                EVENT_DUPLICATION_STATUS.READY,
                EVENT_IMAGE_VALIDATION_STATUS.READY,
                { $ne: EVENT_IMAGE_OCR_STATUS.PENDING },
                [{ $exists: false }, { $eq: null }]
            )
            if (processingEventRecords.length > 0) {
                const addedCount =
                    aiQueueService.addEventsToGenerateTagsQueue(processingEventRecords)
                await ctx.reply(`Added ${addedCount} events to the AI generate tags queue.`)
            } else {
                await ctx.reply('No events with "PROCESSING" status found.')
            }
        } else if (message === 'process_ai') {
            ctx.reply(`Processing AI queue`)
            aiQueueService.processQueue(true)
        } else if (message === 'process_ai_batch') {
            ctx.reply(`Processing AI batches queue`)
            aiBatchesService.processQueue(true)
        } else if (message === 'check_ai_batches') {
            ctx.reply(`Updating AI batches status`)
            aiBatchesService._updateBatchStatuses(true)
        } else if (message.startsWith('cancel_ai_batch')) {
            const splitted = message.split(' ')
            const batchId = splitted[1]
            if (batchId) {
                ctx.reply(`Cancelling AI batch ${batchId}`)
                const eventIdsToRequeue = await aiBatchesService.cancelBatchById(batchId)
                if (eventIdsToRequeue && eventIdsToRequeue.length) {
                    const eventRecords = await eventsService.getEventsByIds(eventIdsToRequeue)
                    aiQueueService.addEventsToGenerateTagsQueue(eventRecords)
                    ctx.reply(`Re-queued ${eventIdsToRequeue.length} events.`)
                } else {
                    ctx.reply(`No events to re-queue.`)
                }
            } else {
                ctx.reply('Missing batch ID.')
            }
        } else if (message === 'cancel_all_ai_batches') {
            ctx.reply(`Cancelling all AI batches`)
            const eventIdsToRequeue = await aiBatchesService.cancelAllBatches()
            if (eventIdsToRequeue.length) {
                const eventRecords = await eventsService.getEventsByIds(eventIdsToRequeue)
                aiQueueService.addEventsToGenerateTagsQueue(eventRecords)
                ctx.reply(`Re-queued ${eventIdsToRequeue.length} events.`)
            } else {
                ctx.reply(`No events to re-queue.`)
            }
        } else if (message === 'process_build') {
            ctx.reply('Processing "BUILD" status events...')
            eventsService.processBuildStatusEvents()
        } else if (message.startsWith('stop_parsing_all')) {
            const splitted = message.split(' ')
            const exceptions =
                splitted.length > 2 && splitted[1] === 'except'
                    ? splitted[2]
                          .split(',')
                          .map((label) => WEBSITES[label.trim() as keyof typeof WEBSITES])
                    : []
            websiteServiceUtils.addStopAllParsingRequests(exceptions)
            await ctx.reply(
                `Added stop parsing request for all websites${
                    exceptions.length ? ` except ${splitted[2]}` : ''
                }.`
            )
        } else if (message.startsWith('stop_parsing')) {
            const splitted = message.split(' ')
            const websiteLabel = splitted[1] as keyof typeof WEBSITES
            if (websiteLabel && WEBSITES[websiteLabel]) {
                websiteServiceUtils.addStopParsingRequest(WEBSITES[websiteLabel])
                await ctx.reply(`Added stop parsing request for ${websiteLabel}`)
            } else {
                await ctx.reply('Missing website label')
            }
        } else if (message === 'get_source_event_id_duplications_per_website') {
            const shortEvents = await eventsService.getAllShortEvents()

            const eventsObj: Record<string, true> = {}
            const duplicationsObj: Record<string, number> = {}

            let duplicationsCount = 0

            for (const shortEvent of shortEvents) {
                const key =
                    `${Utils.getEnumKeyByValue(WEBSITES, shortEvent.event.websiteBaseUrl) || shortEvent.event.websiteBaseUrl}_` +
                    shortEvent.event.sourceEventId

                if (eventsObj[key]) {
                    duplicationsCount++
                    if (duplicationsObj[key]) {
                        duplicationsObj[key]++
                    } else {
                        duplicationsObj[key] = 2
                    }
                } else {
                    eventsObj[key] = true
                }
            }

            const message = `Found ${duplicationsCount} duplications in events.`
            logger.warn(
                `get_source_event_id_duplications_per_website command result: ${message}`,
                duplicationsObj
            )
            await ctx.reply(message)
        } else if (message === 'start_cs_duplication_check') {
            csDuplicationCheckService.init()
            await ctx.reply('CS duplication check started')
        } else if (message === 'stop_cs_duplication_check') {
            csDuplicationCheckService.stop()
            await ctx.reply('CS duplication check stopped')
        } else if (message === 'run_cs_duplication_check') {
            ctx.reply('Manual CS duplication check initiated...')
            csDuplicationCheckService.runManualCheck()
        } else if (message === 'run_cs_duplication_check_test_mode') {
            ctx.reply('Manual CS duplication check initiated in TEST MODE (queuing disabled)...')
            csDuplicationCheckService.runTestModeCheck()
        } else if (message === 'start_ocr') {
            imageOcrService.start()
            await ctx.reply('Image OCR service started')
        } else if (message === 'stop_ocr') {
            imageOcrService.stop()
            await ctx.reply('Image OCR service stopped')
        }
    })

    process.once('SIGINT', () => bot.stop('SIGINT'))
    process.once('SIGTERM', () => bot.stop('SIGTERM'))

    await bot
        .launch(() =>
            logger.info(
                `Telegram bot successfully started, username=${bot.botInfo?.username} id=${botId}`
            )
        )
        .catch((error) => logger.error('Error starting telegram bot:', error))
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
