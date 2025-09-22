import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_STATUS,
    ICSDuplicateGroup,
    IMappedEventRecord
} from '../utils/interfaces/events'
import { WEBSITES_ORIGINALITY_ORDER } from '../utils/constants'
import { Utils } from '../utils/utils'
import { aiService } from './ai'
import { telegramService } from './telegram'

const logger = getLogger('services/deduplication')

let duplicationCheckInterval: NodeJS.Timeout | null = null
let isChecking = false
let isSchedulerEnabled = false
let shouldCancelTask = false

const GROUPS_CHUNK_SIZE = 100

function init() {
    if (isSchedulerEnabled) {
        logger.warn('CS duplication check scheduler is already enabled.')
        return
    }
    logger.info('Enabling CS duplication check scheduler.')
    isSchedulerEnabled = true
    shouldCancelTask = false
    _startCrossSiteDuplicationProcessing()
}

function _startCrossSiteDuplicationProcessing() {
    logger.info('Starting cross-site duplication check interval.')
    duplicationCheckInterval = setInterval(checkCrossSiteDuplications, 5 * 60 * 1000) // 5 minutes
}

function _stopCrossSiteDuplicationProcessing() {
    if (duplicationCheckInterval) {
        clearInterval(duplicationCheckInterval)
        duplicationCheckInterval = null
    }
}

function stop() {
    if (!isSchedulerEnabled && !isChecking) {
        logger.warn('CS duplication check service is already disabled.')
        return
    }
    logger.info('Disabling CS duplication check service.')
    isSchedulerEnabled = false
    shouldCancelTask = true
    _stopCrossSiteDuplicationProcessing()
}

async function runManualCheck() {
    if (isChecking) {
        logger.warn('A duplication check is already in progress. Cannot start a manual run.')
        return
    }
    shouldCancelTask = false
    await checkCrossSiteDuplications()
}

async function runTestModeCheck() {
    if (isChecking) {
        logger.warn('A duplication check is already in progress. Cannot start a manual run.')
        return
    }
    shouldCancelTask = false
    await checkCrossSiteDuplications({ skipQueuing: true })
}

async function checkCrossSiteDuplications(options?: {
    skipQueuing?: boolean
    onChunkComplete?: (chunkIndex: number) => Promise<void>
}) {
    if (isChecking) {
        logger.warn('Cross-site duplication check is already in progress. Skipping.')
        return
    }

    isChecking = true
    logger.info(
        `Starting cross-site duplication check...${options?.skipQueuing ? ' (TEST MODE: Queuing disabled)' : ''}`
    )

    try {
        const idsToProcess = await eventsService.getIdsForCSCheck()

        if (!idsToProcess.length) {
            logger.info('No events to check for cross-site duplication.')
            return
        }

        const duplicateGroups: ICSDuplicateGroup[] =
            await eventsService.getCSDuplicateGroups(idsToProcess)
        const processedIds = new Set<string>()

        if (duplicateGroups.length > 0) {
            const chunks: ICSDuplicateGroup[][] = Utils.chunkArray(
                duplicateGroups,
                GROUPS_CHUNK_SIZE
            )
            logger.info(`Splitting ${duplicateGroups.length} groups into ${chunks.length} chunks.`)

            for (const chunk of chunks) {
                if (shouldCancelTask) {
                    logger.warn('Stop signal received, aborting duplication check.')
                    break
                }

                const chunkIndex = chunks.indexOf(chunk) + 1
                logger.info(`Processing chunk ${chunkIndex}/${chunks.length}...`)

                const candidates = await eventsService.getDuplicateCandidatesForGroups(chunk)
                const candidatesByGroup = Utils.groupBy(
                    candidates,
                    (c) =>
                        `${c.event.title.toLowerCase().trim()}|${c.event.startDate.substring(0, 19)}`
                )

                const updates: { eventId: string; duplicationStatus: EVENT_DUPLICATION_STATUS }[] =
                    []
                const newlyReadyEvents: IMappedEventRecord[] = []
                const eventsForAIQueue: IMappedEventRecord[] = []

                for (const group of Object.values(candidatesByGroup)) {
                    if (group.length <= 1) continue

                    group.forEach((event) => processedIds.add(event._id.toString()))

                    const existingOriginal = group.find(
                        (c) => c.duplicationStatus === EVENT_DUPLICATION_STATUS.READY
                    )

                    if (existingOriginal) {
                        logger.info(
                            `Existing original found: ${existingOriginal._id.toString()} with status ${existingOriginal.duplicationStatus}`
                        )
                        for (const event of group) {
                            logger.info(
                                `Processing event in group: ${event._id.toString()} with status ${event.duplicationStatus}`
                            )
                            if (
                                event.duplicationStatus ===
                                EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
                            ) {
                                logger.info(`Marking ${event._id.toString()} as CS_DUPLICATION`)
                                updates.push({
                                    eventId: event._id.toString(),
                                    duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
                                })
                            }
                        }
                        logger.info(
                            `Updates array after processing group: ${JSON.stringify(updates)}`
                        )
                    } else {
                        group.sort((a, b) => {
                            const indexA = WEBSITES_ORIGINALITY_ORDER.indexOf(
                                a.event.websiteBaseUrl
                            )
                            const indexB = WEBSITES_ORIGINALITY_ORDER.indexOf(
                                b.event.websiteBaseUrl
                            )

                            if (indexA === -1 && indexB === -1) return 0
                            if (indexA === -1) return 1
                            if (indexB === -1) return -1

                            return indexA - indexB
                        })

                        const originalEvent = group[0]
                        const duplicateEvents = group.slice(1)

                        if (
                            originalEvent.duplicationStatus ===
                            EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
                        ) {
                            updates.push({
                                eventId: originalEvent._id.toString(),
                                duplicationStatus: EVENT_DUPLICATION_STATUS.READY
                            })
                            newlyReadyEvents.push(originalEvent)
                            if (originalEvent.status === EVENT_STATUS.PROCESSING) {
                                eventsForAIQueue.push(originalEvent)
                            }
                        }

                        for (const event of duplicateEvents) {
                            if (
                                event.duplicationStatus ===
                                EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
                            ) {
                                updates.push({
                                    eventId: event._id.toString(),
                                    duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
                                })
                            }
                        }
                    }
                }

                if (updates.length > 0) {
                    await eventsService.bulkUpdateDuplicationStatus(updates)
                }

                if (!options?.skipQueuing) {
                    if (eventsForAIQueue.length > 0) {
                        logger.info(
                            `Adding ${eventsForAIQueue.length} events to AI queue for chunk ${chunkIndex}.`
                        )
                        aiService.addEventsToGenerateTagsQueue(eventsForAIQueue)
                    }
                    if (newlyReadyEvents.length > 0) {
                        logger.info(
                            `Queuing ${newlyReadyEvents.length} events for Telegram for chunk ${chunkIndex}.`
                        )
                        const messageQueueRecords = newlyReadyEvents.map((eventRecord) => ({
                            message: Utils.convertMappedEventToTelegramMessage(eventRecord),
                            mappedEvent: eventRecord.event,
                            status: eventRecord.status,
                            duplicationStatus: eventRecord.duplicationStatus
                        }))
                        telegramService.addMessagesToQueue(messageQueueRecords)
                    }
                }

                if (options?.onChunkComplete) {
                    await options.onChunkComplete(chunkIndex)
                }

                if (chunkIndex < chunks.length) {
                    await Utils.sleep(5000)
                }
            }
        }

        if (!shouldCancelTask) {
            logger.debug(`Processed IDs count: ${processedIds.size}`)
            const nonDuplicateIds = idsToProcess
                .map((id) => id.toString())
                .filter((id) => !processedIds.has(id))
            logger.debug(`Non-duplicate IDs count: ${nonDuplicateIds.length}`)
            if (nonDuplicateIds.length > 0) {
                logger.info(`Marking ${nonDuplicateIds.length} non-duplicate events as READY.`)
                const nonDuplicateUpdates = nonDuplicateIds.map((id) => ({
                    eventId: id,
                    duplicationStatus: EVENT_DUPLICATION_STATUS.READY
                }))
                await eventsService.bulkUpdateDuplicationStatus(nonDuplicateUpdates)

                if (!options?.skipQueuing) {
                    const newOriginals = await eventsService.getEventsByIds(nonDuplicateIds)

                    const eventsForAi = newOriginals.filter(
                        (event) => event.status === EVENT_STATUS.PROCESSING
                    )
                    if (eventsForAi.length > 0) {
                        logger.info(
                            `Adding ${eventsForAi.length} non-duplicate events to AI queue.`
                        )
                        aiService.addEventsToGenerateTagsQueue(eventsForAi)
                    }

                    logger.info(`Queuing ${newOriginals.length} non-duplicate events for Telegram.`)
                    const messageQueueRecords = newOriginals.map((eventRecord) => ({
                        message: Utils.convertMappedEventToTelegramMessage(eventRecord),
                        mappedEvent: eventRecord.event,
                        status: eventRecord.status,
                        duplicationStatus: eventRecord.duplicationStatus
                    }))
                    telegramService.addMessagesToQueue(messageQueueRecords)
                }
            }
        }

        logger.info('Cross-site duplication check finished.')
    } finally {
        isChecking = false
    }
}

function isActive() {
    return isSchedulerEnabled
}

export const csDuplicationCheckService = {
    init,
    isActive,
    stop,
    runManualCheck,
    runTestModeCheck,
    checkCrossSiteDuplications
}
