import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import {
    EVENT_DUPLICATION_STATUS,
    ICSDuplicateGroup,
    IMappedEventRecord
} from '../utils/interfaces/events'
import { ALLOW_ORIGINAL_EVENT_REDEFINITION, WEBSITES_ORIGINALITY_ORDER } from '../utils/constants'
import { Utils } from '../utils/utils'
import { websiteServiceUtils } from './websites/utils'

const logger = getLogger('services/deduplication')

let duplicationCheckInterval: NodeJS.Timeout | null = null
let isChecking = false
let isSchedulerEnabled = false
let shouldCancelTask = false

const GROUPS_CHUNK_SIZE = 100
const DELAY_BETWEEN_CHUNKS = 5000 // 5 seconds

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

function _handleDuplicateGroup(
    group: IMappedEventRecord[],
    updates: { eventId: string; duplicationStatus: EVENT_DUPLICATION_STATUS }[],
    newOriginals: IMappedEventRecord[]
) {
    group.sort((a, b) => {
        const indexA = WEBSITES_ORIGINALITY_ORDER.indexOf(a.event.websiteBaseUrl)
        const indexB = WEBSITES_ORIGINALITY_ORDER.indexOf(b.event.websiteBaseUrl)

        if (indexA === -1 && indexB === -1) return 0
        if (indexA === -1) return 1
        if (indexB === -1) return -1

        return indexA - indexB
    })

    const originalEvent = group[0]
    const duplicateEvents = group.slice(1)

    if (originalEvent.duplicationStatus !== EVENT_DUPLICATION_STATUS.READY) {
        updates.push({
            eventId: originalEvent._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })
        newOriginals.push(originalEvent)
    }

    for (const event of duplicateEvents) {
        if (event.duplicationStatus !== EVENT_DUPLICATION_STATUS.CS_DUPLICATION) {
            updates.push({
                eventId: event._id.toString(),
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
            })
        }
    }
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
        const eventsToProcess = await eventsService.getIdsForCSCheck()

        if (!eventsToProcess.length) {
            logger.info('No events to check for cross-site duplication.')
            return
        }

        const idsToProcess = eventsToProcess.map((e) => e._id)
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
                const newOriginals: IMappedEventRecord[] = []

                for (const group of Object.values(candidatesByGroup)) {
                    if (group.length <= 1) continue

                    group.forEach((event) => processedIds.add(event._id.toString()))

                    const existingOriginal = group.find(
                        (c) => c.duplicationStatus === EVENT_DUPLICATION_STATUS.READY
                    )

                    if (existingOriginal) {
                        if (ALLOW_ORIGINAL_EVENT_REDEFINITION) {
                            _handleDuplicateGroup(group, updates, newOriginals)
                        } else {
                            for (const event of group) {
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
                    } else {
                        _handleDuplicateGroup(group, updates, newOriginals)
                    }
                }

                if (updates.length > 0) {
                    await eventsService.bulkUpdateDuplicationStatus(updates)
                }

                if (!options?.skipQueuing) {
                    websiteServiceUtils.addEventsToAllQueues(newOriginals)
                }

                if (options?.onChunkComplete) {
                    await options.onChunkComplete(chunkIndex)
                }

                if (chunkIndex < chunks.length) {
                    await Utils.sleep(DELAY_BETWEEN_CHUNKS)
                }
            }
        }

        if (!shouldCancelTask) {
            logger.debug(`Processed IDs count: ${processedIds.size}`)
            const nonDuplicateEvents = eventsToProcess.filter(
                (event) => !processedIds.has(event._id.toString())
            )
            logger.debug(`Non-duplicate events count: ${nonDuplicateEvents.length}`)
            if (nonDuplicateEvents.length > 0) {
                const eventsToUpdate = nonDuplicateEvents.filter(
                    (event) => event.duplicationStatus !== EVENT_DUPLICATION_STATUS.READY
                )
                logger.info(`Marking ${eventsToUpdate.length} non-duplicate events as READY.`)
                if (eventsToUpdate.length > 0) {
                    const nonDuplicateUpdates = eventsToUpdate.map((event) => ({
                        eventId: event._id.toString(),
                        duplicationStatus: EVENT_DUPLICATION_STATUS.READY
                    }))
                    await eventsService.bulkUpdateDuplicationStatus(nonDuplicateUpdates)
                }

                if (!options?.skipQueuing && eventsToUpdate.length > 0) {
                    const newOriginals = await eventsService.getEventsByIds(
                        eventsToUpdate.map((e) => e._id.toString())
                    )
                    websiteServiceUtils.addEventsToAllQueues(newOriginals)
                }
            }
        }

        logger.info('Cross-site duplication check finished.')
    } catch (error) {
        logger.error('An error occurred during cross-site duplication check:', error)
        throw error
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
