import fs from 'fs'
import dotenv from 'dotenv'
dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })
import { getLogger } from './utils/logger'
import { environment, OPENAI_BATCH_MODE_ENABLED, STATIC_DIR } from './utils/constants'
import { telegramService } from './services/telegram'
import { jsonService } from './services/json'
import { dbService } from './services/db'
import { puppeteerService } from './services/puppeteer'
import { statService } from './services/stat'
import { eventsService } from './services/events'
import packageJson from './package.json'
import { imageService } from './services/image'
import { aiBatchesService } from './services/ai/aiBatches'
import { aiQueueService } from './services/ai/aiQueue'
import { getSetupTelegramBot } from './services/telegram/getSetupTelegramBot'

import { csDuplicationCheckService } from './services/csDuplicationCheck'
import { cronService } from './services/cron'
import { imageOcrService } from './services/imageOcr'
import { imageValidationService } from './services/imageValidation'
import { websiteServiceUtils } from './services/websites/utils'
import { websitesService } from './services/websites'

const logger = getLogger('index')

async function setupApp() {
    logger.info(`${packageJson.name} ${packageJson.version}, env=${environment}. Starting app...`)

    if (!fs.existsSync(STATIC_DIR)) {
        fs.mkdirSync(STATIC_DIR)
    }

    imageService.init()
    // TODO AL: Resolve the dirty hack on circular deps
    if (OPENAI_BATCH_MODE_ENABLED) {
        await aiBatchesService.init()
    } else {
        await aiQueueService.init()
    }
    await dbService.init()
    jsonService.init()
    telegramService.init(
        getSetupTelegramBot({
            cronService,
            jsonService,
            aiBatchesService,
            aiQueueService,
            csDuplicationCheckService,
            eventsService,
            imageOcrService,
            imageValidationService,
            websiteServiceUtils,
            websitesService
        })
    )
    await puppeteerService.init()
    statService.init()
    eventsService.init()
}

setupApp()

process.on('uncaughtException', function (err) {
    logger.error(`UNCAUGHT EXCEPTION: ${err}`)
})
