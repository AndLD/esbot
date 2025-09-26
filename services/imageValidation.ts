import { getLogger } from '../utils/logger'
import {
    EVENT_IMAGE_VALIDATION,
    IMappedEventRecord,
    VALIDATION_REASON
} from '../utils/interfaces/events'
import { Utils } from '../utils/utils'
import { websiteServiceUtils } from './websites/utils'
import { imageSize } from 'image-size'
import { db } from './db'
import { eventsService } from './events'
import { imageService } from './image'

const logger = getLogger('services/imageValidation')

const IMAGE_MAX_SIZE = 10 * 1024 * 1024 // 10 MB
const IMAGE_MAX_DIMENSION_SUM = 10000
const IMAGE_ASPECT_RATIO_MAX = 20
const IMAGE_MIN_SIZE = 10 * 1024 // 10 KB, assuming a reasonable minimum size
const CONCURRENCY_LIMIT = 10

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

async function processEventValidation(event: IMappedEventRecord): Promise<IMappedEventRecord> {
    const validationReasons: VALIDATION_REASON[] = []

    if (!event.event.imageUrl) {
        validationReasons.push(VALIDATION_REASON.EVENT_WITHOUT_IMAGE_URL)
    } else {
        const imageBuffer = await Utils.downloadAsBuffer(event.event.imageUrl)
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
        validationReasons.length > 0 ? EVENT_IMAGE_VALIDATION.INVALID : EVENT_IMAGE_VALIDATION.READY

    await eventsService.updateEventById(event._id, {
        $set: {
            imageValidationStatus
        },
        $addToSet: { validationReasons: { $each: validationReasons } }
    })
    return event
}

async function validateImages() {
    if (isJobRunning) {
        logger.warn('Image validation job is already running. Skipping this run.')
        return
    }

    isJobRunning = true
    logger.info('Image validation started')

    try {
        const eventsToValidate = await db
            .collection<IMappedEventRecord>('events')
            .find({
                imageValidationStatus: EVENT_IMAGE_VALIDATION.PENDING
            })
            .toArray()

        if (!eventsToValidate.length) {
            logger.info('No events to validate')
            return
        }

        logger.info(`Found ${eventsToValidate.length} events to validate`)

        const validatedEvents: IMappedEventRecord[] = []

        for (let i = 0; i < eventsToValidate.length; i += CONCURRENCY_LIMIT) {
            const chunk = eventsToValidate.slice(i, i + CONCURRENCY_LIMIT)
            const promises = chunk.map(processEventValidation)
            const results = await Promise.all(promises)
            validatedEvents.push(...results)
            await Utils.sleep(5000)
        }

        if (validatedEvents.length) {
            websiteServiceUtils.addEventsToAllQueues(validatedEvents)
        }
    } catch (error) {
        logger.error('An error occurred during image validation:', error)
    } finally {
        isJobRunning = false
        logger.info('Image validation finished')
    }
}

export const imageValidationService = {
    init,
    start,
    stop,
    validateImages
}
