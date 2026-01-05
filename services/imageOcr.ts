import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import { EVENT_IMAGE_OCR_STATUS, IMappedEventRecord } from '../utils/interfaces/events'
import { Utils } from '../utils/utils'
import { Worker } from 'worker_threads'
import path from 'path'
import { AnyBulkWriteOperation } from 'mongodb'

import { USE_OCR_WORKER, PROCESS_OCR_BATCH_SYNCHRONOUSLY } from '../utils/constants'
import { googleVisionService } from './ocr/googleVision'
import { eventServiceUtils } from './events/utils'

const logger = getLogger('services/imageOcr')

let ocrInterval: NodeJS.Timeout | null = null
let isRunning = false
let isSchedulerEnabled = false

let queueItemsCount = 0
const MAX_QUEUE_SIZE = 100
const BATCH_SIZE = 10

function init() {
    if (isSchedulerEnabled) {
        logger.warn('Image OCR scheduler is already enabled.')
        return
    }
    logger.info('Enabling Image OCR scheduler.')
    isSchedulerEnabled = true
    start()
}

function getQueueItemsCount() {
    return queueItemsCount
}
function _increaseQueueCount(count: number) {
    if (queueItemsCount + count >= 0) {
        queueItemsCount += count
    }
}
function _setQueueCount(count: number) {
    if (count >= 0) {
        queueItemsCount = count
    }
}

function start() {
    if (ocrInterval) {
        logger.warn('Image OCR interval is already running.')
        return
    }
    logger.info('Starting Image OCR interval.')
    ocrInterval = setInterval(runImageOcr, 2 * 60 * 1000) // 5 minutes
}

function stop() {
    if (ocrInterval) {
        clearInterval(ocrInterval)
        ocrInterval = null
    }
    isSchedulerEnabled = false
    logger.info('Image OCR service stopped.')
}

async function _runOcrWithWorker(imageUrl: string): Promise<{ text?: string; error?: string }> {
    return new Promise((resolve) => {
        const workerPath =
            process.env.NODE_ENV === 'test'
                ? path.resolve(__dirname, '../ts-built/services/imageOcr.worker.js')
                : path.resolve(__dirname, 'imageOcr.worker.js')
        const worker = new Worker(workerPath, {
            workerData: { imageUrl }
        })

        worker.on('message', (result) => resolve(result))
        worker.on('error', (error) => resolve({ error: error.message }))
        worker.on('exit', (code) => {
            if (code !== 0) {
                resolve({ error: `Worker stopped with exit code ${code}` })
            }
        })
    })
}

async function _runOcrDirectly(
    imageUrl: string
): Promise<{ text?: string | null; error?: string }> {
    try {
        const text = await googleVisionService.recognize(imageUrl)
        return { text }
    } catch (error: any) {
        return { error: error.message }
    }
}

async function _processSingleEvent(
    eventRecord: IMappedEventRecord,
    updates: AnyBulkWriteOperation<IMappedEventRecord>[]
) {
    if (!eventRecord.event.imageUrl) {
        const update = {
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.ERROR,
            imageOcrError: 'Image URL is missing'
        }
        Object.assign(eventRecord, update)
        updates.push({
            updateOne: {
                filter: { _id: eventRecord._id },
                update: { $set: update }
            }
        })
        return
    }

    const result = USE_OCR_WORKER
        ? await _runOcrWithWorker(eventRecord.event.imageUrl)
        : await _runOcrDirectly(eventRecord.event.imageUrl)

    let update: Partial<IMappedEventRecord> & {
        'event.imageOcrText'?: string | null
        'event.imageOcrTags'?: string[]
        'event.tags'?: string[]
    }

    if (result.error) {
        update = {
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.ERROR,
            imageOcrError: result.error
        }
        Object.assign(eventRecord, update)
    } else {
        // OCR was successful, regardless of whether text was found.
        const text = result.text // Can be string or null
        const imageOcrTags = text
            ? Utils.filterOutUnrecognizedTags(Utils.escapeTags(text.split(' ')))
            : []
        const refinedTags = Utils.refineTags(eventRecord.event.processedTags || [], {
            eventTextToParseTags: imageOcrTags,
            minAge: eventRecord.event.minAge
        })

        update = {
            'event.imageOcrText': text,
            'event.imageOcrTags': imageOcrTags,
            'event.tags': refinedTags,
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.READY
        }

        eventRecord.event.imageOcrText = text
        eventRecord.event.imageOcrTags = imageOcrTags
        eventRecord.event.tags = refinedTags
        eventRecord.imageOcrStatus = EVENT_IMAGE_OCR_STATUS.READY
    }

    updates.push({
        updateOne: {
            filter: { _id: eventRecord._id },
            update: { $set: update }
        }
    })
}

async function runImageOcr() {
    if (isRunning) {
        logger.warn('Image OCR processing is already in progress. Skipping.')
        return
    }

    // Check before setting isRunning=true. If scheduler is already off, don't even start.
    if (!isActive()) {
        logger.warn('Image OCR scheduler is disabled, skipping run.')
        return
    }

    isRunning = true
    logger.info('Starting Image OCR processing...')

    try {
        const eventsToProcess = await eventsService.getEventsForOcr(MAX_QUEUE_SIZE)

        _setQueueCount(eventsToProcess.length)

        if (!eventsToProcess.length) {
            logger.info('No events to process for Image OCR.')
            return // finally will run
        }

        logger.info(`Found ${eventsToProcess.length} events for Image OCR.`)

        const batches = Utils.chunkArray(eventsToProcess, BATCH_SIZE)
        logger.info(`Splitting ${eventsToProcess.length} events into ${batches.length} batches.`)

        for (const batch of batches) {
            // Check before starting a new batch.
            if (!isActive()) {
                logger.warn(
                    'Image OCR scheduler was stopped. Aborting processing of remaining batches.'
                )
                break
            }

            const batchIndex = batches.indexOf(batch) + 1
            logger.info(`Processing batch ${batchIndex}/${batches.length}...`)

            const updates: AnyBulkWriteOperation<IMappedEventRecord>[] = []
            let batchInterrupted = false

            if (PROCESS_OCR_BATCH_SYNCHRONOUSLY) {
                for (const eventRecord of batch) {
                    // Check before each item.
                    if (!isActive()) {
                        logger.warn(
                            'Image OCR scheduler was stopped mid-batch. Aborting current batch.'
                        )
                        batchInterrupted = true
                        break
                    }
                    const eventIndex = batch.indexOf(eventRecord) + 1
                    logger.info(`Processing event ${eventIndex}/${batch.length}...`)
                    await _processSingleEvent(eventRecord, updates)
                    _increaseQueueCount(-1)
                    if (batch.indexOf(eventRecord) < batch.length - 1) {
                        await Utils.sleep(200)
                    }
                }
            } else {
                // Stagger the start of parallel requests
                const promises: Promise<void>[] = []
                for (const eventRecord of batch) {
                    if (!isActive()) {
                        logger.warn(
                            'Image OCR scheduler was stopped mid-batch. Aborting current batch.'
                        )
                        batchInterrupted = true
                        break
                    }
                    const promise = _processSingleEvent(eventRecord, updates)
                    promises.push(promise)
                    await Utils.sleep(200)
                }
                await Promise.all(promises)
                _increaseQueueCount(-batch.length)
            }

            // If the batch was interrupted, we don't save its (partial) results.
            // This ensures the entire batch is retried next time.
            if (batchInterrupted) {
                logger.info(
                    'Batch was interrupted. Skipping database updates for this batch to allow for requeueing.'
                )
            } else if (updates.length > 0) {
                await eventsService.bulkUpdateEvents(updates, 'OCR results')
                eventServiceUtils.addEventsToAllQueues(batch)
            }

            logger.info(`Batch ${batchIndex}/${batches.length} processed.`)

            // Add a longer delay between batches
            if (batchIndex < batches.length) {
                logger.info('Waiting 2 seconds before processing next batch...')
                await Utils.sleep(2000)
            }
        }

        logger.info('Image OCR processing finished.')
    } catch (error) {
        logger.error('An error occurred during Image OCR processing:', error)
    } finally {
        isRunning = false
    }
}

function isActive() {
    return isSchedulerEnabled
}

export const imageOcrService = {
    init,
    getQueueItemsCount,
    start,
    stop,
    isActive,
    runImageOcr
}
