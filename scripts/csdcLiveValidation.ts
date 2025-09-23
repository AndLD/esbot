import { csDuplicationCheckService } from '../services/csDuplicationCheck'
import { db, dbService } from '../services/db'
import { EVENT_DUPLICATION_STATUS } from '../utils/interfaces/events'
import { getLogger } from '../utils/logger'
import dotenv from 'dotenv'

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })

const logger = getLogger('scripts/csdcLiveValidation')

async function runCSDCLiveAnalysis() {
    logger.info('Connecting to database...')
    await dbService.init()

    // This is your custom analysis function
    const analyzeProgress = async (chunkIndex: number) => {
        logger.info(`--- Analysis after Chunk #${chunkIndex} ---`)

        const readyCount = await db
            .collection('events')
            .countDocuments({ duplicationStatus: EVENT_DUPLICATION_STATUS.READY })
        logger.info(`Total events marked READY so far: ${readyCount}`)

        const duplicateCount = await db
            .collection('events')
            .countDocuments({ duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION })
        logger.info(`Total events marked DUPLICATE so far: ${duplicateCount}`)

        const checkingCount = await db
            .collection('events')
            .countDocuments({ duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING })
        logger.info(`Events still in CHECKING state: ${checkingCount}`)
    }

    logger.info('Starting live analysis run... (This may take a while)')
    await csDuplicationCheckService.checkCrossSiteDuplications({
        skipQueuing: true,
        onChunkComplete: analyzeProgress
    })
    logger.info('Live analysis run complete.')

    await dbService.close()
}

runCSDCLiveAnalysis().catch((err) => {
    logger.error('An error occurred during the live analysis:', err)
    process.exit(1)
})
