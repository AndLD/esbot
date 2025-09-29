import { imageValidationService } from '../services/imageValidation'
import { db, dbService } from '../services/db'
import { getLogger } from '../utils/logger'
import dotenv from 'dotenv'
import { EVENT_IMAGE_VALIDATION_STATUS, IMappedEventRecord } from '../utils/interfaces/events'

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })

const logger = getLogger('scripts/imageValidationLiveTest')

async function runImageValidationLiveTest() {
    logger.info('Connecting to database...')
    await dbService.init()

    const eventsCollection = db.collection<IMappedEventRecord>('events')

    const analyzeProgress = async (chunkIndex: number, totalChunks: number) => {
        logger.info(`--- Analysis after Chunk #${chunkIndex}/${totalChunks} ---`)

        const pendingCount = await eventsCollection.countDocuments({
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        })
        logger.info(`Events still PENDING: ${pendingCount}`)

        const readyCount = await eventsCollection.countDocuments({
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY
        })
        logger.info(`Events marked READY: ${readyCount}`)

        const invalidCount = await eventsCollection.countDocuments({
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID
        })
        logger.info(`Events marked INVALID: ${invalidCount}`)
    }

    logger.info('Starting image validation live test...')

    let i = 0

    while (true) {
        i++

        logger.info(`Launch ${i}`)
        await imageValidationService.validateImages({ onChunkComplete: analyzeProgress })
        logger.info('Image validation live test complete.')

        // Final verification of results
        logger.info('Final results summary:')
        const finalPendingCount = await eventsCollection.countDocuments({
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        })
        logger.info(`Total events still PENDING: ${finalPendingCount}`)

        const finalReadyCount = await eventsCollection.countDocuments({
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY
        })
        logger.info(`Total events marked READY: ${finalReadyCount}`)

        const finalInvalidCount = await eventsCollection.countDocuments({
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID
        })
        logger.info(`Total events marked INVALID: ${finalInvalidCount}`)

        if (finalPendingCount === 0) {
            break
        }
    }

    await dbService.close()
    logger.info('Database connection closed.')
}

runImageValidationLiveTest().catch((err) => {
    logger.error('An error occurred during image validation live test:', err)
    process.exit(1)
})
