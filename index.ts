import fs from 'fs'
import dotenv from 'dotenv'
dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })
import { getLogger } from './utils/logger'
import { staticDir } from './utils/constants'
import { telegramService } from './services/telegram'
import { jsonService } from './services/json'
import { dbService } from './services/db'
import { puppeteerService } from './services/puppeteer'
import { statService } from './services/stat'
import { aiService } from './services/ai'
import { eventsService } from './services/events'

const logger = getLogger('index')

async function setupApp() {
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
}

setupApp()

process.on('uncaughtException', function (err) {
    logger.error(`UNCAUGHT EXCEPTION: ${err}`)
})
