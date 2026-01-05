import { WEBSITES } from '../../utils/constants'
import { getLogger } from '../../utils/logger'
import { parseRA } from './ra'
import { parseDICE } from './dice'
import { jsonService } from '../json'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { parseTICKETMASTER } from './ticketmaster'
import { Utils } from '../../utils/utils'
import { parseAXS } from './axs'
import { parseEVENTBRITE } from './eventbrite'
import { parseALLEVENTS } from './allevents'
import { parseTODAYTIX } from './todaytix'
import { parseSTUBHUB } from './stubhub'
import { parseLIVENATION } from './livenation'
import { parseSEATGEEK } from './seatgeek'
import { parseVIVIDSEATS } from './vividseats'
import { parsingSessionsService } from '../parsingSessions'

const logger = getLogger('services/websites/index')

function init() {}

async function parseWebsites(callback?: (messages: ITelegramMessage[]) => void) {
    const websites = jsonService.getData().websites
    const websitesToParse = Object.entries(websites)
        .filter((websiteEntry) => websiteEntry[1].enabled)
        .map((websiteEntry) => websiteEntry[0]) as WEBSITES[]

    await Promise.all(
        websitesToParse.map((baseUrl) => websitesService.parseWebsite(baseUrl, callback))
    )
}

async function parseWebsite(baseUrl: WEBSITES, callback?: (messages: ITelegramMessage[]) => void) {
    try {
        jsonService.setWebsiteEnabled(baseUrl, false)

        logger.info(`Parsing ${Utils.getEnumKeyByValue(WEBSITES, baseUrl)}. Session started.`)

        switch (baseUrl) {
            case WEBSITES.RA:
                await parseRA(callback)
                break
            case WEBSITES.DICE:
                await parseDICE(callback)
                break
            case WEBSITES.TICKETMASTER:
                await parseTICKETMASTER(callback)
                break
            case WEBSITES.AXS:
                await parseAXS(callback)
                break
            case WEBSITES.EVENTBRITE:
                await parseEVENTBRITE(callback)
                break
            case WEBSITES.ALLEVENTS:
                await parseALLEVENTS(callback)
                break
            case WEBSITES.TODAYTIX:
                await parseTODAYTIX(callback)
                break
            case WEBSITES.STUBHUB:
                await parseSTUBHUB(callback)
                break
            case WEBSITES.LIVENATION:
                await parseLIVENATION(callback)
                break
            case WEBSITES.SEATGEEK:
                await parseSEATGEEK(callback)
                break
            case WEBSITES.VIVIDSEATS:
                await parseVIVIDSEATS(callback)
                break
            default:
                throw new Error('Unknown website URL')
        }

        jsonService.setWebsiteEnabled(baseUrl, true)
    } catch (error) {
        const errorMessage = `Parsing ${Utils.getEnumKeyByValue(WEBSITES, baseUrl)}. Parsing session failed unexpectedly. ${
            !(error as any).toString().startsWith('Error: ') ? 'Error: ' : ''
        }${error}`

        logger.error(errorMessage)

        await parsingSessionsService.updateLatestParsingSessionByWebsite(
            baseUrl,
            new Date().toISOString(),
            'ERROR',
            { errorMessage }
        )

        // Re-enable STUBHUB for future parsing attempts
        if (Utils.getEnumKeyByValue(WEBSITES, baseUrl) && [WEBSITES.STUBHUB].includes(baseUrl)) {
            jsonService.setWebsiteEnabled(baseUrl, true)
        }
    }
}

export const websitesService = {
    init,
    parseWebsites,
    parseWebsite
}
