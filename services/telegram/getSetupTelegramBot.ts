import {
    environment,
    OPENAI_BATCH_MODE_ENABLED,
    WEBSITES,
    WEBSITES_API
} from '../../utils/constants'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS
} from '../../utils/interfaces/events'
import { AI_BATCH_STATUS } from '../../utils/interfaces/ai'
import { IMessageQueueRecord, ITelegramBotRecord } from '../../utils/interfaces/telegram'

import type { cronService as _cronService } from '../cron'
import type { jsonService as _jsonService } from '../json'
import type { eventsService as _eventsService } from '../events'
import type { aiBatchesService as _aiBatchesService } from '../ai/aiBatches'
import type { websitesService as _websiteService } from '../websites'
import type { aiQueueService as _aiQueueService } from '../ai/aiQueue'
import type { websiteServiceUtils as _websiteServiceUtils } from '../websites/utils'
import type { csDuplicationCheckService as _csDuplicationCheckService } from '../csDuplicationCheck'
import type { imageValidationService as _imageValidationService } from '../imageValidation'
import type { imageOcrService as _imageOcrService } from '../imageOcr'

import { getLogger, getTraceId } from '../../utils/logger'
import { Utils } from '../../utils/utils'

const logger = getLogger('services/getSetupTelegramBot')

export function getSetupTelegramBot({
    cronService,
    jsonService,
    eventsService,
    aiBatchesService,
    websitesService,
    aiQueueService,
    websiteServiceUtils,
    csDuplicationCheckService,
    imageValidationService,
    imageOcrService
}: {
    cronService: typeof _cronService
    jsonService: typeof _jsonService
    eventsService: typeof _eventsService
    aiBatchesService: typeof _aiBatchesService
    websitesService: typeof _websiteService
    aiQueueService: typeof _aiQueueService
    websiteServiceUtils: typeof _websiteServiceUtils
    csDuplicationCheckService: typeof _csDuplicationCheckService
    imageValidationService: typeof _imageValidationService
    imageOcrService: typeof _imageOcrService
}) {
    async function setupTelegramBot({
        botId,
        botRecords,
        isActive: isTelegramServiceActive,
        _getTotalMessagesOnQueue,
        _pushNotPostedEventsToQueue,
        startQueue,
        stopQueue
    }: {
        botId: string
        botRecords: Record<string, ITelegramBotRecord>
        isActive: () => boolean
        _getTotalMessagesOnQueue: () => number
        _pushNotPostedEventsToQueue: () => Promise<IMessageQueueRecord[]>
        startQueue: () => void
        stopQueue: () => void
    }) {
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

                    await ctx.reply(
                        `Last event parsed date successfully updated for ${websiteLabel}.`
                    )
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
            } else if (message === 'OPENAI_BATCH_MODE_ENABLED') {
                ctx.reply(OPENAI_BATCH_MODE_ENABLED ? 'true' : 'false')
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
                            shortEvent.event.websiteBaseUrl in
                            counters.eventsCountByWebsitesAndPostedAt
                        ) {
                            counters.eventsCountByWebsitesAndPostedAt[
                                shortEvent.event.websiteBaseUrl
                            ]++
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
                message += `\n${isTelegramServiceActive() ? '✅' : '❌'} Telegram posting service (queue)`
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
                    ? Object.entries(counters.eventsCountByReadyDuplicationStatus).forEach(
                          (entry) => {
                              message += `\n- ${entry[0]}: ${entry[1]}`
                          }
                      )
                    : '\n-'

                message += `\n\nEvents by duplication statuses:`
                Object.keys(counters.eventsCountByDuplicationStatuses).length
                    ? Object.entries(counters.eventsCountByDuplicationStatuses).forEach((entry) => {
                          message += `\n- ${entry[0]}: ${entry[1]}`
                      })
                    : '\n-'

                message += `\n\nEvents by image validation statuses:`
                Object.keys(counters.eventsCountByImageValidationStatuses).length
                    ? Object.entries(counters.eventsCountByImageValidationStatuses).forEach(
                          (entry) => {
                              message += `\n- ${entry[0]}: ${entry[1]}`
                          }
                      )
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
                            shortEvent.event.websiteBaseUrl in
                            counters.eventsCountByWebsitesAndPostedAt
                        ) {
                            counters.eventsCountByWebsitesAndPostedAt[
                                shortEvent.event.websiteBaseUrl
                            ]++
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
                    startQueue()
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
                    stopQueue()
                }
                await ctx.reply('All services stopped.')
            } else if (message.startsWith('start_service ')) {
                const splitted = message.split(' ')
                const serviceName = splitted[1]
                let reply = 'Unknown service'

                switch (serviceName) {
                    case 'telegram_queue':
                        startQueue()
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
                        stopQueue()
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
                    {
                        $or: [{ aiTagsBatchId: { $exists: false } }, { aiTagsBatchId: null }]
                    }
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
            } else if (message.startsWith('unset_batch_id')) {
                const splitted = message.split(' ')
                const batchId = splitted[1]
                if (batchId) {
                    ctx.reply(`Unsetting aiTagsBatchId for events in batch ${batchId}`)
                    const batch = await aiBatchesService._getBatch(getTraceId(), batchId)
                    if (batch) {
                        const eventIdsInBatch = batch.inputData.map((record) => record.eventId)
                        if (eventIdsInBatch.length === 0) {
                            ctx.reply('The batch has no events.')
                        } else {
                            const events = await eventsService.getEventsByIds(eventIdsInBatch)
                            const eventIdsToUnset = events
                                .filter((event) => event.status === EVENT_STATUS.AI_TAGS_GENERATION)
                                .map((event) => event._id.toString())

                            if (eventIdsToUnset.length > 0) {
                                const modifiedCount =
                                    await eventsService.unsetAiTagsBatchId(eventIdsToUnset)
                                ctx.reply(`Unset aiTagsBatchId for ${modifiedCount} events.`)
                            } else {
                                ctx.reply(
                                    'No events in this batch have the AI_TAGS_GENERATION status.'
                                )
                            }
                        }
                    } else {
                        ctx.reply(`Batch with id ${batchId} not found.`)
                    }
                } else {
                    ctx.reply('Missing batch ID.')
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
                ctx.reply(
                    'Manual CS duplication check initiated in TEST MODE (queuing disabled)...'
                )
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

    return setupTelegramBot
}
