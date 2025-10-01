import { getLogger } from '../utils/logger'
import { eventsService } from './events'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedEventRecord
} from '../utils/interfaces/events'
import { Utils } from '../utils/utils'
import { websiteServiceUtils } from './websites/utils'
import { Worker } from 'worker_threads'
import path from 'path'
import { AnyBulkWriteOperation } from 'mongodb'

const logger = getLogger('services/imageOcr')

let ocrInterval: NodeJS.Timeout | null = null
let isRunning = false
let isSchedulerEnabled = false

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

function start() {
    if (ocrInterval) {
        logger.warn('Image OCR interval is already running.')
        return
    }
    logger.info('Starting Image OCR interval.')
    ocrInterval = setInterval(runImageOcr, 5 * 60 * 1000) // 5 minutes
}

function stop() {
    if (ocrInterval) {
        clearInterval(ocrInterval)
        ocrInterval = null
    }
    isSchedulerEnabled = false
    logger.info('Image OCR service stopped.')
}

async function runImageOcr() {
    if (isRunning) {
        logger.warn('Image OCR processing is already in progress. Skipping.')
        return
    }

    isRunning = true
    logger.info('Starting Image OCR processing...')

    try {
        const eventsToProcess = await eventsService.getEventsForOcr(MAX_QUEUE_SIZE)

        if (!eventsToProcess.length) {
            logger.info('No events to process for Image OCR.')
            return
        }

        logger.info(`Found ${eventsToProcess.length} events for Image OCR.`)

        const batches = Utils.chunkArray(eventsToProcess, BATCH_SIZE)
        logger.info(`Splitting ${eventsToProcess.length} events into ${batches.length} batches.`)

        for (const batch of batches) {
            const batchIndex = batches.indexOf(batch) + 1
            logger.info(`Processing batch ${batchIndex}/${batches.length}...`)

            const updates: AnyBulkWriteOperation<IMappedEventRecord>[] = []

            const promises = batch.map((eventRecord) => {
                return new Promise<void>((resolve) => {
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
                        resolve()
                        return
                    }

                    const workerPath =
                        process.env.NODE_ENV === 'test'
                            ? path.resolve(__dirname, '../ts-built/services/imageOcr.worker.js')
                            : path.resolve(__dirname, 'imageOcr.worker.js')
                    const worker = new Worker(workerPath, {
                        workerData: { imageUrl: eventRecord.event.imageUrl }
                    })

                    const handleResult = (result: { text?: string; error?: string }) => {
                        let update: Partial<IMappedEventRecord> & {
                            'event.imageOcrText'?: string
                            'event.imageOcrTags'?: string[]
                            'event.tags'?: string[]
                        }
                        if (result.error) {
                            update = {
                                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.ERROR,
                                imageOcrError: result.error
                            }
                            Object.assign(eventRecord, update)
                        } else if (result.text) {
                            const imageOcrTags = Utils.filterOutUnrecognizedTags(
                                Utils.escapeTags(result.text.split(' '))
                            )
                            const refinedTags = Utils.refineTags(
                                eventRecord.event.processedTags || [],
                                imageOcrTags
                            )
                            update = {
                                'event.imageOcrText': result.text,
                                'event.imageOcrTags': imageOcrTags,
                                'event.tags': refinedTags,
                                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.READY
                            }
                            eventRecord.event.imageOcrText = result.text
                            eventRecord.event.imageOcrTags = imageOcrTags
                            eventRecord.event.tags = refinedTags
                            eventRecord.imageOcrStatus = EVENT_IMAGE_OCR_STATUS.READY
                        } else {
                            // Should not happen, but handle it just in case
                            resolve()
                            return
                        }
                        updates.push({
                            updateOne: {
                                filter: { _id: eventRecord._id },
                                update: { $set: update }
                            }
                        })
                        resolve()
                    }

                    worker.on('message', handleResult)
                    worker.on('error', (error) => handleResult({ error: error.message }))
                    worker.on('exit', (code) => {
                        if (code !== 0) {
                            handleResult({ error: `Worker stopped with exit code ${code}` })
                        }
                        resolve()
                    })
                })
            })

            await Promise.all(promises)

            if (updates.length) {
                await eventsService.bulkUpdateOcrResults(updates)
            }

            websiteServiceUtils.addEventsToAllQueues(batch)

            logger.info(`Batch ${batchIndex}/${batches.length} processed.`)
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
    start,
    stop,
    isActive,
    runImageOcr
}
