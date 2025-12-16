import { ObjectId, UpdateFilter, AnyBulkWriteOperation, Condition } from 'mongodb'
import { COLLECTION, DEFAULT_RATING, MESSAGE_FORMAT, WEBSITES } from '../utils/constants'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedEvent,
    IMappedEventRecord,
    IMappedEventRecordBody,
    IMappedShortEventRecord,
    ICSDuplicateGroup,
    VALIDATION_REASON
} from '../utils/interfaces/events'
import { getLogger } from '../utils/logger'
import { db, dbService } from './db'
import { Utils } from '../utils/utils'

const logger = getLogger('service/events')

let queueTimeout: NodeJS.Timeout | null = null

function init() {
    _startBuildStatusEventsProcessing()
}

function _startBuildStatusEventsProcessing() {
    queueTimeout = setInterval(processBuildStatusEvents, 3 * 60_000)
}

function _stopBuildStatusEventsProcessing() {
    if (queueTimeout) {
        clearInterval(queueTimeout)
        queueTimeout = null
    }
}

async function processBuildStatusEvents(
    eventRecords?: IMappedEventRecord[],
    resultStatus: EVENT_STATUS | EVENT_STATUS[] = EVENT_STATUS.READY,
    validationReason?: VALIDATION_REASON | VALIDATION_REASON[],
    ratings?: number[]
) {
    if (!eventRecords) {
        eventRecords = await eventsService.getEventsByStatus(EVENT_STATUS.BUILD)
    }

    logger.info(`Processing BUILD status events. ${eventRecords.length} items on queue`)

    if (!eventRecords.length) {
        return
    }

    const messageByEventIds = eventRecords.reduce<Record<string, Record<MESSAGE_FORMAT, string>>>(
        (acc, eventRecord) => {
            const eventId = eventRecord._id.toString()
            if (eventRecord.event.tags) {
                eventRecord.event.tags = Utils.escapeTags(eventRecord.event.tags)
            }

            acc[eventId] = Utils.buildMessage(eventRecord.event)
            return acc
        },
        {}
    )

    try {
        const bulkOps = eventRecords.map((eventRecord, i) => {
            const eventId = eventRecord._id.toString()
            const messageBuild = messageByEventIds[eventId]
            let status = Array.isArray(resultStatus) ? resultStatus[i] : resultStatus
            const reason = Array.isArray(validationReason) ? validationReason[i] : validationReason
            const rating = ratings ? (ratings[i] > 1 ? ratings[i] : 1) : null

            if (
                status === EVENT_STATUS.READY &&
                (reason || eventRecord.validationReasons?.length)
            ) {
                status = EVENT_STATUS.VALIDATION
            }

            return {
                updateOne: {
                    filter: { _id: new ObjectId(eventId) },
                    update: {
                        $set: {
                            'event.messageBuild': messageBuild,
                            status,
                            'event.tags': eventRecord.event.tags || [],
                            ...(rating
                                ? {
                                      rating
                                  }
                                : {})
                        },
                        ...(reason
                            ? {
                                  $push: {
                                      validationReasons: reason
                                  }
                              }
                            : {})
                    }
                }
            }
        })

        const result = await dbService.bulkWrite<IMappedEventRecord>(COLLECTION.EVENTS, bulkOps)

        logger.debug(`Updated messageBuild for ${result.modifiedCount} events in bulk.`)
    } catch (error: any) {
        logger.error(`Failed to process build message queue: ${error.message}`)
    }
}

async function getEventsByWebsiteAndId(
    websiteUrl: WEBSITES,
    sourceEventIds: string[]
): Promise<IMappedEventRecord[]> {
    try {
        return await dbService.getDocsByFilter<IMappedEventRecord>(COLLECTION.EVENTS, {
            'event.websiteBaseUrl': websiteUrl,
            'event.sourceEventId': { $in: sourceEventIds }
        })
    } catch (error: any) {
        throw new Error(`Failed to get events by website and ID: ${error.message}`)
    }
}

async function addEventsBatch(eventRecordBodies: IMappedEventRecordBody[]) {
    try {
        return await dbService.addDocsBatch<IMappedEventRecord>(
            COLLECTION.EVENTS,
            eventRecordBodies.map((eventRecordBody) => ({
                ...eventRecordBody,
                createdAt: Date.now(),
                rating: _getInitialEventRating(eventRecordBody)
            }))
        )
    } catch (error: any) {
        throw new Error(`Failed to add events batch: ${error.message}`)
    }
}

function _getInitialEventRating(eventRecordBody: IMappedEventRecordBody) {
    let rating = DEFAULT_RATING

    // Put here the conditions that impacts the rating...

    return rating > 1 ? rating : 1
}

async function setEventFieldValue(
    websiteUrl: WEBSITES,
    sourceEventId: string,
    fieldName: string,
    fieldValue: any
) {
    try {
        const result = await dbService.updateDocByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                'event.websiteBaseUrl': websiteUrl,
                'event.sourceEventId': sourceEventId
            },
            { $set: { [fieldName]: fieldValue } }
        )
        if (result.modifiedCount === 0) {
            throw new Error('No documents were updated')
        }
        return result
    } catch (error: any) {
        throw new Error(`Failed to set event ${fieldName} value: ${error.message}`)
    }
}

async function _setEventFieldValues(
    websiteUrl: WEBSITES,
    sourceEventId: string,
    fieldValues: Record<string, any>
) {
    try {
        const result = await dbService.updateDocByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                'event.websiteBaseUrl': websiteUrl,
                'event.sourceEventId': sourceEventId
            },
            { $set: fieldValues }
        )
        if (result.modifiedCount === 0) {
            throw new Error('No documents were updated')
        }
        return result
    } catch (error: any) {
        throw new Error(
            `Failed to set event fields (${Object.keys(fieldValues)}) values: ${error.message}`
        )
    }
}

async function _updateEvent(
    websiteUrl: WEBSITES,
    sourceEventId: string,
    updates: UpdateFilter<IMappedEventRecord>
) {
    try {
        const result = await dbService.updateDocByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                'event.websiteBaseUrl': websiteUrl,
                'event.sourceEventId': sourceEventId
            },
            updates
        )
        if (result.modifiedCount === 0) {
            throw new Error('No documents were updated')
        }
        return result
    } catch (error: any) {
        throw new Error(`Failed to update event: ${error.message}`)
    }
}

async function updateEventById(_id: ObjectId, updates: UpdateFilter<IMappedEventRecord>) {
    try {
        const result = await dbService.updateDocByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                _id
            },
            updates
        )
        if (result.modifiedCount === 0) {
            throw new Error('No documents were updated')
        }
        return result
    } catch (error: any) {
        throw new Error(`Failed to update event: ${error.message}`)
    }
}

async function setEventPostedAt(websiteUrl: WEBSITES, sourceEventId: string, postedAt: number) {
    return setEventFieldValue(websiteUrl, sourceEventId, 'postedAt', postedAt)
}

async function setEventError(
    websiteUrl: WEBSITES,
    sourceEventId: string,
    error: string,
    status: EVENT_STATUS.VALIDATION | EVENT_STATUS.ERROR,
    validationReason?: VALIDATION_REASON
) {
    const updates: Record<string, any> = {
        $set: {
            error,
            status
        },
        $unset: {
            postedAt: 1
        },
        ...(validationReason
            ? {
                  $push: {
                      validationReasons: validationReason
                  }
              }
            : {})
    }

    return _updateEvent(websiteUrl, sourceEventId, updates)
}

async function addEventValidationReason(_id: ObjectId, validationReason: VALIDATION_REASON) {
    const updates: Record<string, any> = {
        $push: {
            validationReasons: validationReason
        }
    }

    return eventsService.updateEventById(_id, updates)
}

async function getTotalCountOfEvents(websiteUrl?: WEBSITES) {
    try {
        const count = await dbService.getDocsCountByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            websiteUrl ? { 'event.websiteBaseUrl': websiteUrl } : {}
        )
        return count
    } catch (error: any) {
        logger.error(`Failed to get count of events: ${error.message}`)
        return 0
    }
}

async function getCountOfEventsByPostedAtExist(posted: boolean) {
    try {
        const count = await dbService.getDocsCountByFilter<IMappedEventRecord>(COLLECTION.EVENTS, {
            postedAt: { $exists: posted },
            error: { $exists: false },
            status: { $in: [EVENT_STATUS.READY, EVENT_STATUS.VALIDATION] }
        })
        return count
    } catch (error: any) {
        logger.error(`Failed to get count of not posted events: ${error.message}`)
        return 0
    }
}

async function getCountOfErroredEvents() {
    try {
        const count = await dbService.getDocsCountByFilter<IMappedEventRecord>(COLLECTION.EVENTS, {
            postedAt: { $exists: false },
            error: { $exists: true }
        })
        return count
    } catch (error: any) {
        logger.error(`Failed to get count of errored events: ${error.message}`)
        return 0
    }
}

async function getNotPostedEvents() {
    try {
        const events = await dbService.getDocsByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                postedAt: { $exists: false },
                error: { $exists: false },
                status: { $in: [EVENT_STATUS.READY, EVENT_STATUS.VALIDATION] },
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY,
                imageOcrStatus: { $ne: EVENT_IMAGE_OCR_STATUS.PENDING }
            },
            {
                sort: { createdAt: 1 }
            }
        )
        return events
    } catch (error: any) {
        logger.error(`Failed to get not posted events: ${error.message}`)
        return []
    }
}

async function getEventsByStatus(
    status: Condition<EVENT_STATUS>,
    duplicationStatus?: Condition<EVENT_DUPLICATION_STATUS>,
    imageValidationStatus?: Condition<EVENT_IMAGE_VALIDATION_STATUS>,
    imageOcrStatus?: Condition<EVENT_IMAGE_OCR_STATUS>,
    aiTagsBatchId?: Condition<ObjectId | null>
) {
    try {
        const filter = { status } as {
            status: Condition<EVENT_STATUS>
            duplicationStatus?: Condition<EVENT_DUPLICATION_STATUS>
            imageValidationStatus?: Condition<EVENT_IMAGE_VALIDATION_STATUS>
            imageOcrStatus?: Condition<EVENT_IMAGE_OCR_STATUS>
            aiTagsBatchId?: Condition<ObjectId | null>
        }
        if (duplicationStatus) {
            filter.duplicationStatus = duplicationStatus
        }
        if (imageValidationStatus) {
            filter.imageValidationStatus = imageValidationStatus
        }
        if (imageOcrStatus) {
            filter.imageOcrStatus = imageOcrStatus
        }
        if (aiTagsBatchId) {
            filter.aiTagsBatchId = aiTagsBatchId
        }

        const events = await dbService.getDocsByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            filter,
            { sort: { createdAt: 1 } }
        )
        return events
    } catch (error: any) {
        logger.error(`Failed to get events by status: ${error.message}`)
        return []
    }
}

// Date is "YYYY-MM-DD"
async function getCountEventsByFilters(
    websiteUrl: WEBSITES,
    filters: {
        eventUrlRegex?: string
        eventUrl?: string
        startDate?: string
        localStartDate?: string
    }
) {
    try {
        const _filters: any = {
            'event.websiteBaseUrl': websiteUrl
        }

        if (filters.eventUrl) {
            _filters['event.eventUrl'] = filters.eventUrl
        }
        if (filters.eventUrlRegex) {
            _filters['event.eventUrl'] = filters.eventUrlRegex
        }
        if (filters.localStartDate) {
            _filters['event.localStartDate'] = { $regex: `^${filters.localStartDate}` }
        } else if (filters.startDate) {
            _filters['event.startDate'] = { $regex: `^${filters.startDate}` }
        }

        return await dbService.getDocsCountByFilter<IMappedEventRecord>(COLLECTION.EVENTS, _filters)
    } catch (error: any) {
        logger.error(`Failed to get count of events by URL and date: ${error.message}`)
        return 0
    }
}

async function _getSpamEventIds(
    websiteUrl: WEBSITES,
    getEventUrlRegex?: (event: IMappedEvent) => string
): Promise<ObjectId[]> {
    const eventRecords = await dbService.getDocsByFilter<IMappedEventRecord>(COLLECTION.EVENTS, {
        'event.websiteBaseUrl': websiteUrl
    })

    const spamEventIds = []
    const spamEventIdsObj: Record<string, string[]> = {}

    for (const eventI of eventRecords) {
        const eventUrlKey = getEventUrlRegex
            ? getEventUrlRegex(eventI.event)
            : eventI.event.eventUrl

        if (!eventUrlKey) {
            continue
        }

        const matchedEventRecords = []

        for (const eventJ of eventRecords) {
            if (
                eventJ.event.sourceEventId !== eventI.event.sourceEventId &&
                (getEventUrlRegex
                    ? eventJ.event.eventUrl && new RegExp(eventUrlKey).test(eventJ.event.eventUrl)
                    : eventUrlKey === eventJ.event.eventUrl)
            ) {
                matchedEventRecords.push(eventJ)
            }
        }

        const _spamEventIds = await _getSpamEventIdsByUrl({ events: matchedEventRecords })

        if (_spamEventIds.length) {
            spamEventIds.push(..._spamEventIds)
            spamEventIdsObj[eventUrlKey] = _spamEventIds.map((objectId) => objectId.toString())
        }
    }

    logger.info('Spam event IDs per event URL:', spamEventIdsObj)

    return spamEventIds
}

async function _getSpamEventIdsByUrl({
    websiteUrl,
    filters,
    events
}: {
    websiteUrl?: WEBSITES
    filters?: { eventUrl?: string; eventUrlRegex?: string }
    events?: IMappedEventRecord[]
}): Promise<ObjectId[]> {
    try {
        let _events: IMappedEventRecord[] = events || []

        if (!events && filters) {
            const _filters: any = {
                'event.websiteBaseUrl': websiteUrl
            }

            if (filters.eventUrlRegex) {
                _filters['event.eventUrl'] = { $regex: filters.eventUrlRegex }
            }
            if (filters.eventUrl) {
                _filters['event.eventUrl'] = filters.eventUrl
            }

            // Step 1: Find all events that match the given websiteUrl and eventUrl
            events = await dbService.getDocsByFilter<IMappedEventRecord>(
                COLLECTION.EVENTS,
                _filters
            )
        }

        if (_events.length <= 1) {
            // If there are 0 or 1 events, nothing to delete
            return []
        }

        // Step 2: Group events by their date (ignoring the time)
        const eventsByDate: { [date: string]: IMappedEventRecord[] } = {}
        _events.forEach((event) => {
            const date = (event.event.localStartDate || event.event.startDate).split('T')[0] // Extract the date part (YYYY-MM-DD)
            if (!eventsByDate[date]) {
                eventsByDate[date] = []
            }
            eventsByDate[date].push(event)
        })

        // Step 3: For each group, keep the first event and delete the rest
        const spamEventIds = []
        for (const date in eventsByDate) {
            const eventsOnDate = eventsByDate[date]
            if (eventsOnDate.length > 1) {
                // Sort the events by their startDate
                eventsOnDate.sort(
                    (a, b) =>
                        new Date(a.event.localStartDate || a.event.startDate).getTime() -
                        new Date(b.event.localStartDate || b.event.startDate).getTime()
                )
                // Keep the first event and delete the rest
                spamEventIds.push(...eventsOnDate.slice(1).map((event) => event._id))
            }
        }

        return spamEventIds
    } catch (error: any) {
        throw new Error(`Failed to get spam event IDs with error: ${error.message}`)
    }
}

async function getCountOfSpamEvents(websiteUrl: WEBSITES) {
    const getEventUrlRegexFns: Partial<Record<WEBSITES, (event: IMappedEvent) => string>> = {
        [WEBSITES.VIVIDSEATS]: (event: IMappedEvent) =>
            `^${event
                .eventUrl!.split('/production')[0]
                .split(websiteUrl)
                .find((item) => item)}`
    }

    const spamEventIds = await _getSpamEventIds(websiteUrl, getEventUrlRegexFns[websiteUrl])
    return spamEventIds.length
}

async function getCountOfSpamEventsByUrl(websiteUrl: WEBSITES, eventUrl: string): Promise<number> {
    const spamEventIds = await _getSpamEventIdsByUrl({ websiteUrl, filters: { eventUrl } })
    return spamEventIds.length
}

async function deleteSpamEventsByUrl(websiteUrl: WEBSITES, eventUrl: string): Promise<number> {
    try {
        const spamEventIds = await _getSpamEventIdsByUrl({ websiteUrl, filters: { eventUrl } })

        const deleteResult = await dbService.deleteDocsByIds(COLLECTION.EVENTS, spamEventIds)
        const totalDeletedCount = deleteResult.deletedCount

        logger.info(`Deleted ${totalDeletedCount} spam events.`)

        return totalDeletedCount
    } catch (error: any) {
        logger.error(`Failed to delete spam events with error: ${error.message}`)
        return 0
    }
}

async function getEventsByIds(eventIds: string[]) {
    try {
        return await dbService.getDocsByFilter<IMappedEventRecord>(COLLECTION.EVENTS, {
            _id: { $in: eventIds.map((id) => new ObjectId(id)) }
        })
    } catch (error: any) {
        throw new Error(`Failed to get events by IDs: ${error.message}`)
    }
}

async function setEventsTagsBulk(
    eventTagsByIds: Record<string, string[]>,
    aiTagsByIds?: Record<string, string[]>,
    aiTagsSourceUrlsByIds?: Record<string, string[]>
) {
    try {
        const bulkOps = Object.entries(eventTagsByIds).map(([eventId, tags]) => {
            const updates: Record<string, any> = {
                'event.tags': Utils.refineTags(tags)
            }
            if (aiTagsByIds) {
                updates['event.aiTags'] = aiTagsByIds[eventId] ? aiTagsByIds[eventId] : []
                updates['event.isTagsFromAi'] = true
            }

            if (aiTagsSourceUrlsByIds) {
                updates['event.aiTagsSourceUrls'] = aiTagsSourceUrlsByIds[eventId]
                    ? aiTagsSourceUrlsByIds[eventId]
                    : []
            }

            return {
                updateOne: {
                    filter: { _id: new ObjectId(eventId) },
                    update: {
                        $set: updates
                    }
                }
            }
        })

        const result = await dbService.bulkWrite<IMappedEventRecord>(COLLECTION.EVENTS, bulkOps)

        logger.info(`Updated tags for ${result.modifiedCount} events in bulk.`)
        return result.modifiedCount
    } catch (error: any) {
        throw new Error(`Failed to set tags for events in bulk: ${error.message}`)
    }
}

async function setEventsStatusBulk(eventIds: string[], status: EVENT_STATUS) {
    try {
        const bulkOps = eventIds.map((eventId) => ({
            updateOne: {
                filter: { _id: new ObjectId(eventId) },
                update: { $set: { status } }
            }
        }))

        const result = await dbService.bulkWrite<IMappedEventRecord>(COLLECTION.EVENTS, bulkOps)

        logger.info(`Updated statuses for ${result.modifiedCount} events to ${status} in bulk.`)
        return result.modifiedCount
    } catch (error: any) {
        throw new Error(`Failed to set statuses for events in bulk: ${error.message}`)
    }
}

async function getCountEventsByStatus(status: EVENT_STATUS) {
    try {
        return await dbService.getDocsCountByFilter<IMappedEventRecord>(COLLECTION.EVENTS, {
            status
        })
    } catch (error: any) {
        logger.error(`Failed to get count of events by status: ${error.message}`)
        return 0
    }
}

async function getIdsForCSCheck(): Promise<
    { _id: ObjectId; duplicationStatus: EVENT_DUPLICATION_STATUS }[]
> {
    try {
        const events = await db
            .collection<IMappedEventRecord>(COLLECTION.EVENTS)
            .find(
                {
                    duplicationStatus: {
                        $in: [
                            EVENT_DUPLICATION_STATUS.READY,
                            EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
                        ]
                    },
                    'event.title': { $nin: [null, ''] },
                    'event.startDate': { $nin: [null, ''] }
                },
                {
                    projection: { _id: 1, duplicationStatus: 1 }
                }
            )
            .toArray()
        return events.map((event) => ({
            _id: event._id,
            duplicationStatus: event.duplicationStatus
        }))
    } catch (error: any) {
        logger.error(`Failed to get IDs for CS check: ${error.message}`)
        return []
    }
}

async function getCSDuplicateGroups(idsToProcess: ObjectId[]): Promise<ICSDuplicateGroup[]> {
    try {
        return await db
            .collection<IMappedEventRecord>(COLLECTION.EVENTS)
            .aggregate<ICSDuplicateGroup>([
                {
                    $match: {
                        _id: { $in: idsToProcess }
                    }
                },
                {
                    $group: {
                        _id: {
                            title: { $toLower: { $trim: { input: '$event.title' } } },
                            startDate: { $substrCP: ['$event.startDate', 0, 19] }
                        },
                        events: {
                            $push: {
                                _id: '$_id',
                                websiteBaseUrl: '$event.websiteBaseUrl'
                            }
                        },
                        count: { $sum: 1 }
                    }
                },
                {
                    $match: {
                        count: { $gt: 1 }
                    }
                }
            ])
            .toArray()
    } catch (error: any) {
        logger.error(`Failed to get CS duplicate groups: ${error.message}`)
        return []
    }
}

async function getDuplicateCandidatesForGroups(
    groups: { _id: { title: string; startDate: string } }[]
) {
    try {
        const orQuery = groups.map((group) => ({
            'event.title': {
                $regex: `^\\s*${group._id.title.trim().split(/\s+/).map(Utils.escapeRegex).join('\\s*')}\\s*$`,
                $options: 'i'
            },
            'event.startDate': { $regex: `^${group._id.startDate}` }
        }))

        const filter = {
            $or: orQuery,
            duplicationStatus: { $ne: EVENT_DUPLICATION_STATUS.CS_DUPLICATION }
        }

        return await dbService.getDocsByFilter<IMappedEventRecord>(COLLECTION.EVENTS, filter)
    } catch (error: any) {
        logger.error(`Failed to get duplicate candidates for groups: ${error.message}`)
        return []
    }
}

async function bulkUpdateDuplicationStatus(
    updates: { eventId: string; duplicationStatus: EVENT_DUPLICATION_STATUS }[]
) {
    try {
        const bulkOps = updates.map(({ eventId, duplicationStatus }) => ({
            updateOne: {
                filter: { _id: new ObjectId(eventId) },
                update: { $set: { duplicationStatus } }
            }
        }))

        if (!bulkOps.length) {
            return 0
        }

        const result = await dbService.bulkWrite<IMappedEventRecord>(COLLECTION.EVENTS, bulkOps)

        logger.info(`Updated duplicationStatus for ${result.modifiedCount} events.`)
        return result.modifiedCount
    } catch (error: any) {
        throw new Error(`Failed to bulk update duplication status: ${error.message}`)
    }
}

async function countAllEventsByStatuses(
    statuses?: EVENT_STATUS[]
): Promise<Record<EVENT_STATUS, number>> {
    try {
        const allEvents = await dbService.getDocsByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            statuses ? { status: { $in: statuses } } : {}
        )
        const statusCounts: Record<EVENT_STATUS, number> = {} as Record<EVENT_STATUS, number>

        for (const event of allEvents) {
            if (statusCounts[event.status]) {
                statusCounts[event.status]++
            } else {
                statusCounts[event.status] = 1
            }
        }
        return statusCounts
    } catch (error: any) {
        logger.error(`Failed to count all events by statuses: ${error.message}`)
        return {} as Record<EVENT_STATUS, number>
    }
}

async function getCountOfEventsWithEmptyTags() {
    try {
        return await dbService.getDocsCountByFilter<IMappedEventRecord>(COLLECTION.EVENTS, {
            status: EVENT_STATUS.VALIDATION,
            $or: [{ 'event.tags': { $exists: true, $eq: [] } }, { 'event.tags': null }]
        })
    } catch (error: any) {
        logger.error(`Failed to get count of events with empty tags: ${error.message}`)
        return 0
    }
}

async function getAllShortEvents() {
    try {
        return await db
            .collection<IMappedShortEventRecord>(COLLECTION.EVENTS)
            .find(
                {},
                {
                    projection: {
                        status: 1,
                        duplicationStatus: 1,
                        imageValidationStatus: 1,
                        imageOcrStatus: 1,
                        postedAt: 1,
                        error: 1,
                        'event.sourceEventId': 1,
                        'event.tags': 1,
                        'event.websiteBaseUrl': 1
                    }
                }
            )
            .toArray()
    } catch (error: any) {
        logger.error(`Failed to get all short events: ${error.message}`)
        return []
    }
}

async function getEventsForOcr(limit: number): Promise<IMappedEventRecord[]> {
    try {
        return await dbService.getDocsByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                status: EVENT_STATUS.AI_TAGS_GENERATION,
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.PENDING
            },
            {
                sort: { createdAt: 1 },
                limit
            }
        )
    } catch (error: any) {
        logger.error(`Failed to get events for OCR: ${error.message}`)
        return []
    }
}

async function bulkUpdateEvents(
    updates: AnyBulkWriteOperation<IMappedEventRecord>[],
    entityLogName?: string
) {
    try {
        if (!updates.length) {
            return 0
        }

        const result = await dbService.bulkWrite<IMappedEventRecord>(COLLECTION.EVENTS, updates)

        logger.info(
            `Updated${entityLogName ? ` ${entityLogName} for` : ''} ${result.modifiedCount} events.`
        )
        return result.modifiedCount
    } catch (error: any) {
        throw new Error(`Failed to bulk update ${entityLogName || 'events'}: ${error.message}`)
    }
}

export const eventsService = {
    init,
    getEventsByWebsiteAndId,
    addEventsBatch,
    setEventPostedAt,
    getTotalCountOfEvents,
    getCountOfEventsByPostedAtExist,
    getCountOfErroredEvents,
    getNotPostedEvents,
    getEventsByStatus,
    setEventError,
    addEventValidationReason,
    getCountEventsByFilters,
    deleteSpamEventsByUrl,
    getCountOfSpamEventsByUrl,
    getCountOfSpamEvents,
    getEventsByIds,
    setEventsTagsBulk,
    setEventsStatusBulk,
    getCountEventsByStatus,
    getDuplicateCandidatesForGroups,
    bulkUpdateDuplicationStatus,
    getIdsForCSCheck,
    getCSDuplicateGroups,
    countAllEventsByStatuses,
    getCountOfEventsWithEmptyTags,
    processBuildStatusEvents,
    getAllShortEvents,
    updateEventById,
    getEventsForOcr,
    bulkUpdateEvents,
    unsetAiTagsBatchId
}

async function unsetAiTagsBatchId(eventIds: string[]) {
    try {
        const result = await dbService.updateDocsByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                _id: { $in: eventIds.map((id) => new ObjectId(id)) }
            },
            {
                $unset: {
                    aiTagsBatchId: 1
                }
            }
        )
        logger.info(`Unset aiTagsBatchId for ${result.modifiedCount} events.`)
        return result.modifiedCount
    } catch (error: any) {
        throw new Error(`Failed to unset aiTagsBatchId for events in bulk: ${error.message}`)
    }
}
