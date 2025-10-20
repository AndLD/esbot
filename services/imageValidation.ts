import { getLogger } from '../utils/logger'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedEventRecord,
    VALIDATION_REASON
} from '../utils/interfaces/events'
import { Utils } from '../utils/utils'
import { websiteServiceUtils } from './websites/utils'
import { imageSize } from 'image-size'
import { dbService } from './db'
import { imageService } from './image'
import { COLLECTION } from '../utils/constants'
import { AnyBulkWriteOperation } from 'mongodb'

const logger = getLogger('services/imageValidation')

const IMAGE_MAX_SIZE = 10 * 1024 * 1024 // 10 MB
const IMAGE_MAX_DIMENSION_SUM = 10000
const IMAGE_ASPECT_RATIO_MAX = 20
const IMAGE_MIN_SIZE = 100 // 10 * 1024 // 10 KB, assuming a reasonable minimum size
const CONCURRENCY_LIMIT = 50
const LIMIT_PER_RUN = 1000
const DELAY_BETWEEN_CHUNKS = 5000 // 5 seconds

let job: NodeJS.Timeout | null
let isJobRunning = false

function init() {
    start()
    logger.info('Initialized')
}

function start() {
    if (job) {
        logger.warn('Image validation job already running')
        return
    }
    job = setInterval(validateImages, 5 * 60 * 1000)
    logger.info('Started')
}

function stop() {
    if (!job) {
        logger.warn('Image validation job not running')
        return
    }
    clearInterval(job)
    job = null
    logger.info('Stopped')
}

async function processEventValidation(event: IMappedEventRecord): Promise<{
    event: IMappedEventRecord
    dbOp: AnyBulkWriteOperation<IMappedEventRecord>
}> {
    const validationReasons: VALIDATION_REASON[] = []

    if (!event.event.imageUrl) {
        validationReasons.push(VALIDATION_REASON.EVENT_WITHOUT_IMAGE_URL)
    } else {
        let imageBuffer: Buffer | null = null
        try {
            imageBuffer = await Utils.downloadAsBuffer(event.event.imageUrl, 3, 3000)
        } catch (error) {
            logger.warn(`Failed to download image for event ${event._id}: ${error}`)
        }
        if (!imageBuffer) {
            validationReasons.push(VALIDATION_REASON.IMAGE_FAILED_TO_DOWNLOAD)
        } else {
            if (imageBuffer.length > IMAGE_MAX_SIZE) {
                validationReasons.push(VALIDATION_REASON.IMAGE_SIZE_TOO_BIG)
            }
            if (imageBuffer.length < IMAGE_MIN_SIZE) {
                validationReasons.push(VALIDATION_REASON.IMAGE_SIZE_TOO_SMALL)
            }

            const extension = await imageService.getExtensionFromBuffer(imageBuffer)
            if (!extension || !['jpg', 'jpeg', 'png'].includes(extension)) {
                validationReasons.push(VALIDATION_REASON.IMAGE_EXT_INVALID)
            }

            try {
                const dimensions = imageSize(imageBuffer)
                if (dimensions.width && dimensions.height) {
                    if (dimensions.width + dimensions.height > IMAGE_MAX_DIMENSION_SUM) {
                        validationReasons.push(VALIDATION_REASON.IMAGE_ASPECT_RATIO_INVALID)
                    }
                    if (
                        dimensions.width / dimensions.height > IMAGE_ASPECT_RATIO_MAX ||
                        dimensions.height / dimensions.width > IMAGE_ASPECT_RATIO_MAX
                    ) {
                        validationReasons.push(VALIDATION_REASON.IMAGE_ASPECT_RATIO_INVALID)
                    }
                }
            } catch (error) {
                logger.warn(`Failed to get image dimensions for event ${event._id}: ${error}`)
            }
        }
    }

    const imageValidationStatus =
        validationReasons.length > 0
            ? EVENT_IMAGE_VALIDATION_STATUS.INVALID
            : EVENT_IMAGE_VALIDATION_STATUS.READY

    const set: {
        imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS
        imageOcrStatus?: EVENT_IMAGE_OCR_STATUS
        status?: EVENT_STATUS
    } = {
        imageValidationStatus
    }

    if (imageValidationStatus === EVENT_IMAGE_VALIDATION_STATUS.INVALID) {
        set.imageOcrStatus = EVENT_IMAGE_OCR_STATUS.SKIPPED
        if (event.status === EVENT_STATUS.READY) {
            set.status = EVENT_STATUS.VALIDATION
        }
    } else if (
        event.status === EVENT_STATUS.AI_TAGS_GENERATION &&
        imageValidationStatus === EVENT_IMAGE_VALIDATION_STATUS.READY
    ) {
        set.imageOcrStatus = EVENT_IMAGE_OCR_STATUS.PENDING
    }

    const dbOp: AnyBulkWriteOperation<IMappedEventRecord> = {
        updateOne: {
            filter: { _id: event._id },
            update: {
                $set: set,
                $addToSet: { validationReasons: { $each: validationReasons } }
            }
        }
    }

    return {
        event: {
            ...event,
            ...set,
            validationReasons: Array.from(
                new Set([...(event.validationReasons || []), ...validationReasons])
            )
        },
        dbOp
    }
}

async function validateImages(options?: {
    onChunkComplete?: (chunkIndex: number, totalChunks: number) => Promise<void>
}) {
    if (isJobRunning) {
        logger.warn('Image validation job is already running. Skipping this run.')
        return
    }

    isJobRunning = true
    logger.info('Image validation started')

    try {
        const eventsToValidate = await dbService.getDocsByFilter<IMappedEventRecord>(
            COLLECTION.EVENTS,
            {
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
            },
            { limit: LIMIT_PER_RUN, sort: { createdAt: 1 } }
        )

        if (!eventsToValidate.length) {
            logger.info('No events to validate')
            return
        }

        logger.info(`Found ${eventsToValidate.length} events to validate`)

        for (let i = 0; i < eventsToValidate.length; i += CONCURRENCY_LIMIT) {
            const chunk = eventsToValidate.slice(i, i + CONCURRENCY_LIMIT)
            const promises = chunk.map(processEventValidation)
            const results = await Promise.all(promises)

            const { dbOps, updatedEvents } = results.reduce<{
                dbOps: AnyBulkWriteOperation<IMappedEventRecord>[]
                updatedEvents: IMappedEventRecord[]
            }>(
                (acc, result) => {
                    acc.dbOps.push(result.dbOp)
                    acc.updatedEvents.push(result.event)
                    return acc
                },
                { dbOps: [], updatedEvents: [] }
            )

            await dbService.bulkWrite(COLLECTION.EVENTS, dbOps)

            websiteServiceUtils.addEventsToAllQueues(updatedEvents)

            if (options?.onChunkComplete) {
                await options.onChunkComplete(
                    Math.floor(i / CONCURRENCY_LIMIT) + 1,
                    Math.ceil(eventsToValidate.length / CONCURRENCY_LIMIT)
                )
            }
            await Utils.sleep(DELAY_BETWEEN_CHUNKS)
        }
    } catch (error) {
        logger.error('An error occurred during image validation:', error)
    } finally {
        isJobRunning = false
        logger.info('Image validation finished')
    }
}

function isActive() {
    return !!job
}

export const imageValidationService = {
    init,
    start,
    stop,
    validateImages,
    isActive
}
