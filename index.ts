import fs from 'fs'
import dotenv from 'dotenv'
dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })
import { getLogger } from './utils/logger'
import { environment, staticDir } from './utils/constants'
import { telegramService } from './services/telegram'
import { jsonService } from './services/json'
import { dbService } from './services/db'
import { puppeteerService } from './services/puppeteer'
import { statService } from './services/stat'
import { aiService } from './services/ai'
import { eventsService } from './services/events'
import { deduplicationService } from './services/deduplication'
import packageJson from './package.json'

const logger = getLogger('index')

async function setupApp() {
    logger.info(`${packageJson.name} ${packageJson.version}, env=${environment}. Starting app...`)

    if (!fs.existsSync(staticDir)) {
        fs.mkdirSync(staticDir)
    }

    await aiService.init()
    await dbService.init()
    jsonService.init()
    telegramService.init()
    await puppeteerService.init()
    statService.init()
    eventsService.init()
    deduplicationService.init()
}

setupApp()

process.on('uncaughtException', function (err) {
    logger.error(`UNCAUGHT EXCEPTION: ${err}`)
})
