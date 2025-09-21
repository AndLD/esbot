import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import { EVENT_DUPLICATION_STATUS, EVENT_STATUS, IMappedEventRecord } from '../utils/interfaces/events'
import { WEBSITES_ORIGINALITY_ORDER } from '../utils/constants'
import { Utils } from '../utils/utils'
import { aiService } from './ai'

const logger = getLogger('services/deduplication')

let duplicationCheckInterval: NodeJS.Timeout | null = null

function init() {
    _startCrossSiteDuplicationProcessing()
}

function _startCrossSiteDuplicationProcessing() {
    logger.info('Starting cross-site duplication check interval.')
    duplicationCheckInterval = setInterval(_checkCrossSiteDuplications, 5 * 60 * 1000) // 5 minutes
}

function _stopCrossSiteDuplicationProcessing() {
    if (duplicationCheckInterval) {
        logger.info('Stopping cross-site duplication check interval.')
        clearInterval(duplicationCheckInterval)
        duplicationCheckInterval = null
    }
}

function stop() {
    _stopCrossSiteDuplicationProcessing()
}

async function _checkCrossSiteDuplications() {
    logger.info('Starting cross-site duplication check...')

    const eventsToCheck = await eventsService.getEventsByDuplicationStatus(
        EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
    )

    if (!eventsToCheck.length) {
        logger.info('No events to check for cross-site duplication.')
        return
    }

    logger.info(`Found ${eventsToCheck.length} events to check.`)

    const eventsByTitleAndDate = Utils.groupBy(
        eventsToCheck,
        (event) => `${event.event.title}|${event.event.startDate}`
    )

    const updates: { eventId: string; duplicationStatus: EVENT_DUPLICATION_STATUS }[] = []
    const eventsForAIQueue: IMappedEventRecord[] = []

    for (const group of Object.values(eventsByTitleAndDate)) {
        if (!group || group.length === 0) continue

        const { title, startDate } = group[0].event

        const duplicateCandidates = await eventsService.getDuplicateCandidates(title, startDate)

        if (duplicateCandidates.length <= 1) {
            // Not a duplicate, mark as ready
            for (const event of duplicateCandidates) {
                if (event.duplicationStatus === EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING) {
                    updates.push({
                        eventId: event._id.toString(),
                        duplicationStatus: EVENT_DUPLICATION_STATUS.READY
                    })
                    if (event.status === EVENT_STATUS.PROCESSING) {
                        eventsForAIQueue.push(event)
                    }
                }
            }
            continue
        }

        duplicateCandidates.sort((a, b) => {
            const indexA = WEBSITES_ORIGINALITY_ORDER.indexOf(a.event.websiteBaseUrl)
            const indexB = WEBSITES_ORIGINALITY_ORDER.indexOf(b.event.websiteBaseUrl)
            return indexA - indexB
        })

        const originalEvent = duplicateCandidates[0]
        const duplicateEvents = duplicateCandidates.slice(1)

        if (originalEvent.duplicationStatus === EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING) {
            updates.push({
                eventId: originalEvent._id.toString(),
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY
            })
            if (originalEvent.status === EVENT_STATUS.PROCESSING) {
                eventsForAIQueue.push(originalEvent)
            }
        }

        for (const event of duplicateEvents) {
            updates.push({
                eventId: event._id.toString(),
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
            })
        }
    }

    if (eventsForAIQueue.length > 0) {
        logger.info(`Adding ${eventsForAIQueue.length} events to the AI generate tags queue.`)
        aiService.addEventsToGenerateTagsQueue(eventsForAIQueue)
    }

    if (updates.length > 0) {
        logger.info(`Found ${updates.length} status updates for cross-site duplication.`)
        await eventsService.bulkUpdateDuplicationStatus(updates)
    } else {
        logger.info('No cross-site duplications found.')
    }

    logger.info('Cross-site duplication check finished.')
}

function isActive() {
    return duplicationCheckInterval !== null
}

export const deduplicationService = {
    init,
    isActive,
    stop
}
