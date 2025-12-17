import fs from 'fs'
import dotenv from 'dotenv'
dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })
import { getLogger } from './utils/logger'
import { environment, STATIC_DIR } from './utils/constants'
import { telegramService } from './services/telegram'
import { jsonService } from './services/json'
import { dbService } from './services/db'
import { puppeteerService } from './services/puppeteer'
import { statService } from './services/stat'
import { eventsService } from './services/events'
import packageJson from './package.json'
import { imageService } from './services/image'
import { aiService } from './services/ai'
import { aiBatchesService } from './services/ai/aiBatches'
import { aiQueueService } from './services/ai/aiQueue'

const logger = getLogger('index')

async function setupApp() {
    logger.info(`${packageJson.name} ${packageJson.version}, env=${environment}. Starting app...`)

    if (!fs.existsSync(STATIC_DIR)) {
        fs.mkdirSync(STATIC_DIR)
    }

    imageService.init()
    const aiClient = await aiService.init()
    aiBatchesService.init(aiClient, aiService)
    aiQueueService.init(aiClient, aiService, aiBatchesService)
    await dbService.init()
    jsonService.init()
    telegramService.init()
    await puppeteerService.init()
    statService.init()
    eventsService.init()
}

setupApp()

process.on('uncaughtException', function (err) {
    logger.error(`UNCAUGHT EXCEPTION: ${err}`)
})
