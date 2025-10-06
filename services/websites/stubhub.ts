import axios from 'axios'
import { CITIES, COUNTRIES, WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { IApiResponse, IEvent } from '../../utils/interfaces/websites/stubhub'
import { Utils } from '../../utils/utils'
import { websiteServiceUtils } from './utils'
import { IMappedCost, IMappedEvent, IMappedLineupItem } from '../../utils/interfaces/events'
import { QueryContext } from '../../utils/interfaces/websites/utils'
import moment from 'moment'
import { PUPPETEER_ERROR_MATCHES, puppeteerService } from '../puppeteer'
import getSymbolFromCurrency from 'currency-symbol-map'
import { Page } from 'puppeteer'

interface IStubhubCategory {
    title: string
    nested: Record<string, IStubhubCategory | string>
}

function parseYearFromUrl(url: string): number | null {
    const match = url.match(/-(\d{4})\/event\//)
    return match ? parseInt(match[1], 10) : null
}
function formatDate(dateStr: string): string {
    const date = moment.tz(`${dateStr}`, 'MMM DD YYYY', 'America/Los_Angeles')
    return Utils.normalizeDate(date.toISOString())
}
function getEventStartDate(event: IEvent) {
    return formatDate(`${event.formattedDateWithoutYear} ${parseYearFromUrl(event.url)}`)
}

async function parseCostFromPage(
    page: Page,
    context: QueryContext
): Promise<IMappedCost | string | null> {
    const currencySymbol = getSymbolFromCurrency(context.defaultCurrency)!

    const pageUrl = puppeteerService.getPageUrl(page, 'STUBHUB: parseCostFromPage')
    context.logger.debug(
        `Parsing ${context.websiteLabel}. Starting to parse cost from page. Event URL: ${pageUrl}`
    )

    // Locate the container by ID
    context.logger.debug(`Parsing ${context.websiteLabel}. Finding price filter container.`)
    const priceFilterContainer = await page.$(
        '#event-detail-filter-container-mobile > div:nth-child(3) > div > div > div'
    )
    if (!priceFilterContainer) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Price filter container not found. Event URL: ${pageUrl}`
        )
        return null
    }
    context.logger.debug(`Parsing ${context.websiteLabel}. Price filter container found.`)

    context.logger.debug(`Parsing ${context.websiteLabel}. Clicking price filter container.`)
    await priceFilterContainer.click()
    context.logger.debug(`Parsing ${context.websiteLabel}. Price filter container clicked.`)

    context.logger.debug(`Parsing ${context.websiteLabel}. Finding modal prices.`)
    const modalPrices = await page.$$('#modal-root [role="slider"]')
    context.logger.debug(
        `Parsing ${context.websiteLabel}. Found ${modalPrices.length} modal prices.`
    )
    let minPrice: string | null = null
    let maxPrice: string | null = null

    if (modalPrices[0]) {
        context.logger.debug(`Parsing ${context.websiteLabel}. Evaluating min price.`)
        minPrice = (await modalPrices[0].evaluate((el) =>
            el.getAttribute('aria-valuenow')
        )) as string
        context.logger.debug(`Parsing ${context.websiteLabel}. Min price evaluated: ${minPrice}`)
    }
    if (modalPrices[1]) {
        context.logger.debug(`Parsing ${context.websiteLabel}. Evaluating max price.`)
        maxPrice = (await modalPrices[1].evaluate((el) =>
            el.getAttribute('aria-valuenow')
        )) as string
        context.logger.debug(`Parsing ${context.websiteLabel}. Max price evaluated: ${maxPrice}`)
    }

    if (typeof minPrice !== 'string' && typeof maxPrice !== 'string') {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. minPrice and maxPrice are not strings. Returning null.`
        )
        return null
    }

    const cost: IMappedCost = {
        currency: context.defaultCurrency
    }

    if (minPrice) {
        cost.min = parseFloat(minPrice.replace(',', ''))
    }
    if (maxPrice) {
        cost.max = parseFloat(maxPrice.replace(',', ''))
    }

    if (
        (cost.min !== undefined && isNaN(cost.min as number)) ||
        (cost.max !== undefined && isNaN(cost.max as number))
    ) {
        context.logger.warn(
            `Parsing ${
                context.websiteLabel
            }. cost.min or cost.max is NaN. Trying to get price in another way... Event URL: ${pageUrl}`
        )

        const firstTicketPriceElement = await page.$(
            '#listings-container > div.sc-jsJBEP:nth-child(1) .sc-jsJBEP > div:nth-child(2) .sc-3866f929-0'
        )

        if (!firstTicketPriceElement) {
            context.logger.debug(
                `Parsing ${context.websiteLabel}. Price container not found. Event URL: ${pageUrl}`
            )
            return null
        }

        const priceValue = await firstTicketPriceElement.evaluate((el) => el.textContent)
        if (!priceValue) {
            context.logger.debug(
                `Parsing ${context.websiteLabel}. Price value not found. Event URL: ${pageUrl}`
            )
            return null
        }
        const price = parseFloat(
            (priceValue?.startsWith(currencySymbol) ? priceValue.slice(1) : priceValue).replace(
                ',',
                ''
            )
        )
        if (price) {
            cost.fixed = price

            context.logger.debug(
                `Parsing ${context.websiteLabel}. Parsed cost: ${currencySymbol}${price}. Event URL: ${pageUrl}`
            )
        } else {
            context.logger.debug(
                `Parsing ${context.websiteLabel}. No cost parsed. Event URL: ${pageUrl}`
            )
            return null
        }
    } else {
        context.logger.debug(
            `Parsing ${
                context.websiteLabel
            }. Parsed cost: ${currencySymbol}${minPrice}-${currencySymbol}${maxPrice}. Event URL: ${pageUrl}`
        )
    }

    return cost
}
async function parseAddressFromPage(page: Page, context: QueryContext): Promise<string | null> {
    const pageUrl = puppeteerService.getPageUrl(page, 'STUBHUB: parseAddressFromPage')
    context.logger.debug(
        `Parsing ${context.websiteLabel}. Starting to parse address from page. Event URL: ${pageUrl}`
    )

    context.logger.debug(`Parsing ${context.websiteLabel}. Finding venue link.`)
    const element = await page.$('#event-detail-header button')

    if (!element) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Venue link not found. Event URL: ${pageUrl}`
        )
        return null
    }
    context.logger.debug(`Parsing ${context.websiteLabel}. Venue link found.`)

    context.logger.debug(`Parsing ${context.websiteLabel}. Clicking venue link.`)
    await element.click()
    context.logger.debug(`Parsing ${context.websiteLabel}. Venue link clicked.`)

    context.logger.debug(`Parsing ${context.websiteLabel}. Waiting for network idle.`)
    await page.waitForNetworkIdle({ timeout: 2000 }).catch(() => {})
    context.logger.debug(`Parsing ${context.websiteLabel}. Network is idle.`)

    context.logger.debug(`Parsing ${context.websiteLabel}. Finding address element.`)
    const addressElement = await page.$('#event-detail-header p')
    if (!addressElement) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Address not found. Event URL: ${pageUrl}`
        )
        return null
    }
    context.logger.debug(`Parsing ${context.websiteLabel}. Address element found.`)

    context.logger.debug(`Parsing ${context.websiteLabel}. Evaluating address.`)
    let address = await addressElement.evaluate((el) => el.textContent)
    context.logger.debug(`Parsing ${context.websiteLabel}. Address evaluated: ${address}`)

    if (!address) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Address text not found. Event URL: ${pageUrl}`
        )
        return null
    }

    address = Utils.normalizeAddress(address)

    context.logger.debug(
        `Parsing ${context.websiteLabel}. Parsed address: "${address}". Event URL: ${pageUrl}`
    )

    return address
}
async function parseLineupItemFromPage(
    page: Page,
    context: QueryContext
): Promise<IMappedLineupItem | null> {
    const pageUrl = puppeteerService.getPageUrl(page, 'STUBHUB: parseLineupItemFromPage')
    context.logger.debug(
        `Parsing ${context.websiteLabel}. Starting to parse lineup item from page. Event URL: ${pageUrl}`
    )

    context.logger.debug(`Parsing ${context.websiteLabel}. Finding performer link.`)
    const performerElement = await page.$('#event-detail-header a')

    if (!performerElement) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Performer link not found. Event URL: ${pageUrl}`
        )
        return null
    }
    context.logger.debug(`Parsing ${context.websiteLabel}. Performer link found.`)

    context.logger.debug(`Parsing ${context.websiteLabel}. Evaluating performer name.`)
    const performerName = await performerElement.evaluate((el) => el.textContent?.trim())
    context.logger.debug(
        `Parsing ${context.websiteLabel}. Performer name evaluated: ${performerName}`
    )

    context.logger.debug(`Parsing ${context.websiteLabel}. Evaluating performer URL.`)
    let performerUrl = await performerElement.evaluate((el) => el.getAttribute('href'))
    context.logger.debug(
        `Parsing ${context.websiteLabel}. Performer URL evaluated: ${performerUrl}`
    )

    if (!performerName || !performerUrl) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Performer name or URL not found. Event URL: ${pageUrl}`
        )
        return null
    }

    performerUrl = performerUrl.startsWith('http')
        ? performerUrl
        : `${WEBSITES.STUBHUB}${performerUrl}`

    context.logger.debug(
        `Parsing ${
            context.websiteLabel
        }. Parsed performer: "${performerName}" with URL: "${performerUrl}". Event URL: ${pageUrl}`
    )

    return {
        name: performerName,
        url: performerUrl
    }
}
async function parsePerformerCategoriesFromPage(
    page: Page,
    context: QueryContext
): Promise<string[]> {
    const categories = await page.evaluate(() => {
        const containers = Array.from(document.querySelectorAll('div[span="4"]'))
        const container = containers.length > 1 ? containers[containers.length - 1] : containers[0]

        if (!container) return []

        return Array.from(container.querySelectorAll('span'))
            .map((span) => span.textContent?.trim())
            .filter((text) => text && text.length > 0 && text !== 'See more') as string[]
    })

    const log = categories.map((category) => `"${category}"`).join(', ')

    context.logger.debug(
        `Parsing ${context.websiteLabel}. ${
            categories.length ? `Parsed categories: ${log}` : 'No categories parsed'
        }. Performer URL: ${puppeteerService.getPageUrl(page, 'STUBHUB: parsePerformerCategoriesFromPage')}`
    )

    return categories
}
async function parseAdditionalInfoFromPage(
    event: IMappedEvent,
    context: QueryContext
): Promise<{
    cost: IMappedCost | string | null
    address: string | null
    lineupItem: IMappedLineupItem | null
}> {
    return await Utils.retry(
        async () => {
            let page: Page | null = null

            try {
                try {
                    const url = new URL(event.eventUrl!)
                    if (!url.searchParams.has('quantity')) {
                        url.searchParams.set('quantity', '2')
                    }

                    context.logger.debug(
                        `Parsing ${context.websiteLabel}. Getting page for URL: ${url.toString()}`
                    )
                    page = await puppeteerService.getPage(url.toString(), {
                        waitUntil: 'domcontentloaded',
                        delay: 20_000
                    })
                    context.logger.debug(
                        `Parsing ${context.websiteLabel}. Page retrieved for URL: ${url.toString()}`
                    )
                } catch (error) {
                    context.logger.error(
                        `Parsing ${context.websiteLabel}. Parsing additional info failed with error. Skipping parsing additional info for the event. Event URL: ${event.eventUrl}. Error: ${error}`
                    )
                    return { cost: null, address: null, lineupItem: null }
                }

                const cost = await parseCostFromPage(page, context)
                context.logger.debug(`Parsing ${context.websiteLabel}. Pressing Escape key.`)
                await puppeteerService.pressKey(page, 'Escape')
                context.logger.debug(`Parsing ${context.websiteLabel}. Escape key pressed.`)

                const address = await parseAddressFromPage(page, context)
                context.logger.debug(`Parsing ${context.websiteLabel}. Pressing Escape key.`)
                await puppeteerService.pressKey(page, 'Escape')
                context.logger.debug(`Parsing ${context.websiteLabel}. Escape key pressed.`)

                const lineupItem = await parseLineupItemFromPage(page, context)

                if (lineupItem?.url && !event.tags?.length) {
                    context.logger.debug(
                        `Parsing ${context.websiteLabel}. Closing page before parsing performer categories. Event URL: ${event.eventUrl}`
                    )
                    try {
                        await puppeteerService.closePage(page)

                        context.logger.debug(
                            `Parsing ${context.websiteLabel}. Page closed before parsing performer categories.`
                        )
                    } catch (error) {
                        context.logger.error(
                            `Parsing ${context.websiteLabel}. parseAdditionalInfoFromPage: Failed to close page during cleanup (1). Event URL: ${event.eventUrl}. Error: ${error}`
                        )
                    }
                    page = null

                    let performerPage: Page | null = null
                    try {
                        context.logger.debug(
                            `Parsing ${context.websiteLabel}. Getting performer page for URL: ${lineupItem.url}`
                        )
                        performerPage = await puppeteerService.getPage(lineupItem.url, {
                            waitUntil: 'domcontentloaded',
                            delay: 15_000
                        })
                        context.logger.debug(
                            `Parsing ${context.websiteLabel}. Performer page retrieved for URL: ${lineupItem.url}`
                        )
                        lineupItem.categories = await parsePerformerCategoriesFromPage(
                            performerPage,
                            context
                        )
                    } finally {
                        if (performerPage) {
                            context.logger.debug(
                                `Parsing ${context.websiteLabel}. Closing performer page. Event URL: ${event.eventUrl}`
                            )
                            try {
                                await puppeteerService.closePage(performerPage)

                                context.logger.debug(
                                    `Parsing ${context.websiteLabel}. Performer page closed.`
                                )
                            } catch (error) {
                                context.logger.error(
                                    `Parsing ${context.websiteLabel}. parseAdditionalInfoFromPage: Failed to close performer page during cleanup. Event URL: ${event.eventUrl}. Error: ${error}`
                                )
                            }
                        }
                    }
                }

                return { cost, address, lineupItem }
            } finally {
                if (page) {
                    context.logger.debug(
                        `Parsing ${context.websiteLabel}. Closing page in finally block. Event URL: ${event.eventUrl}`
                    )
                    try {
                        await puppeteerService.closePage(page)
                    } catch (error) {
                        context.logger.error(
                            `Parsing ${context.websiteLabel}. parseAdditionalInfoFromPage: Failed to close page during cleanup (2). Event URL: ${event.eventUrl}. Error: ${error}`
                        )
                    }
                    context.logger.debug(
                        `Parsing ${context.websiteLabel}. Page closed in finally block.`
                    )
                }
            }
        },
        {
            attempts: 3,
            logger: context.logger,
            logPrefix: `Parsing ${context.websiteLabel}. Parsing additional info for event. Event URL: ${event.eventUrl}`,
            waitTime: [10_000, 30_000],
            errorMatches: PUPPETEER_ERROR_MATCHES,
            lastAttemptCb: () => ({ cost: null, address: null, lineupItem: null })
        }
    )
}
async function applyAdditionalInfoForEvent(
    event: IMappedEvent,
    result: Awaited<ReturnType<typeof parseAdditionalInfoFromPage>>
) {
    if (result.cost) {
        event.cost = result.cost
    }
    if (result.address) {
        if (event.venue) {
            event.venue.address = result.address
        } else {
            // TODO: Test
            // event.venue = {
            //     id: null,
            //     title: null,
            //     venueUrl: null,
            //     address: result.address
            // }
            event.venue!.address = result.address
        }
    }
    if (result.lineupItem) {
        event.lineup = [result.lineupItem]
        if (result.lineupItem.categories) {
            event.category =
                result.lineupItem.categories
                    ?.map((category) =>
                        category
                            .split(' ')
                            .map((word) => word[0].toUpperCase() + word.slice(1))
                            .join(' ')
                    )
                    ?.join(', ') || null

            const { initialTags, processedTags, tags } = Utils.getAllTagFields(
                [...(event.initialTags || []), ...result.lineupItem.categories],
                event.title
            )
            event.initialTags = initialTags
            event.processedTags = processedTags
            event.tags = tags
        }
    }
}

function mapEvent(event: IEvent): IMappedEvent {
    const category = findCategoryName(event.categoryId.toString())
    const tags = category ? [category] : null

    // Los Angeles
    const { city, country } = Utils.getNormalizedAddressComponents(
        CITIES.LOS_ANGELES,
        COUNTRIES.USA
    )

    return {
        websiteBaseUrl: WEBSITES.STUBHUB,
        sourceEventId: event.eventId.toString(),
        datePosted: null, // StubHub API does not provide this information
        title: event.name,
        startDate: getEventStartDate(event),
        endDate: null, // StubHub API does not provide end date
        category,
        ...Utils.getAllTagFields(tags, event.name),
        venue: {
            title: event.venueName || null,
            venueUrl: null, // StubHub API does not provide venue URL
            city,
            country,
            address: event.formattedVenueLocation || null,
            id: event.venueId ? event.venueId.toString() : null
        },
        minAge: Utils.parseMinAge(event.name), // StubHub API does not provide minimum age
        lineup: null, // StubHub API does not provide lineup
        artists: [], // StubHub API does not provide artist information
        eventUrl: event.url || null,
        cost: null,
        ticketsUrl: event.url || null,
        imageUrl: event.imageUrl || null
    }
}

export async function parseSTUBHUB(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'STUBHUB'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl
    const context = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL, {
        FIRST_PAGE_NUMBER: 0,
        defaultCurrency: 'USD'
    })

    // Define params
    const { from, to } = Utils.getDateRange()
    const dateParams = {
        fromDate: new Date(from).getTime(),
        toDate: new Date(to).getTime()
    }

    // Los Angeles
    const areaParams = {
        lat: 'MzQuMDU0ODk2NQ==',
        lon: 'LTExOC4yNDI2NDg2'
    }

    const otherParams = {
        method: 'getExploreEvents'
    }

    const getParams = () => ({
        ...dateParams,
        ...areaParams,
        ...otherParams,
        page: context.page,
        size: context.pageSize
    })

    // Define headers
    const headers = {
        accept: '*/*',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'content-type': 'application/json',
        priority: 'u=1, i',
        referer: `${apiBaseUrl}/explore?lat=${areaParams.lat}&lon=${areaParams.lon}&to=${new Date(
            to
        ).getTime()}&from=${new Date(from).getTime()}`,
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
    }

    const client = axios.create({
        baseURL: apiBaseUrl,
        responseType: 'json'
    })

    // TODO: Pay attention if app receives parse command from telegram, the command will fail as browser is not defined yet (setCookie of undefined error)
    await puppeteerService.getBrowser().setCookie({
        domain: '.stubhub.com',
        path: '/',
        name: 'wsp',
        value: btoa(`{"l":1033,"c":"${context.defaultCurrency}"}5`),
        priority: 'Medium'
    })

    await websiteServiceUtils.parseWebsite<IApiResponse, IEvent>({
        query: () => client.get('/explore', { params: getParams(), headers }),
        mappings: {
            getRawEvents: (apiResponse) => apiResponse?.events,
            getEventId: (event) => event.eventId.toString(),
            getEventTitle: (event) => event.name,
            getEventUrl: (event) => event.url,
            getEventStartDate,
            mapEvent,
            getParamsStartDate: () => new Date(dateParams.fromDate).toISOString(),
            setParamsStartDate: (date: string) => {
                dateParams.fromDate = new Date(date).getTime()
            }
            // TODO: Check if getVenueCityName required here
        },
        additionalProcessors: [
            (mappedEvents) =>
                websiteServiceUtils.parseAdditionalInfo(
                    mappedEvents,
                    (event) => true,
                    parseAdditionalInfoFromPage,
                    applyAdditionalInfoForEvent,
                    context,
                    {
                        delayRange: [1000, 7000],
                        itemsToParse: ['cost', 'address', 'lineup+categories/tags']
                    }
                )
        ],
        context,
        callback,
        processOptions: {
            chunkSize: 4
        }
    })
}

function getCategoryName(
    categoryId: string,
    categories: Record<string, IStubhubCategory | string>
): string | null {
    const category = categories[categoryId]

    if (!category) {
        return null
    }

    if (typeof category === 'string') {
        return category // Return the category name if it's a string
    }

    return category.title || null // Return the title if it's an object
}
function findCategoryName(
    categoryId: string,
    categories: Record<string, IStubhubCategory | string> = STUBHUB_CATEGORIES
): string | null {
    for (const key in categories) {
        const category = categories[key]

        if (key === categoryId) {
            return getCategoryName(key, categories)
        }

        if (typeof category === 'object' && 'nested' in category) {
            const nestedResult = findCategoryName(categoryId, category.nested)
            if (nestedResult) {
                return nestedResult
            }
        }
    }

    return null
}

const STUBHUB_CATEGORIES: Record<string, IStubhubCategory | string> = {
    // Sports
    '28': {
        title: 'Sports',
        nested: {
            '81': {
                title: 'MLB', // Grouping
                nested: {
                    '138313864': 'Arizona Diamondbacks',
                    '198': 'Athletics', // Performer
                    '138303219': 'Atlanta Braves',
                    '150102919': 'Baltimore Orioles', // Performer
                    '4322': 'Boston Red Sox', // Performer
                    '138308726': 'Chicago Cubs',
                    '5645': 'Chicago White Sox', // Performer
                    '50024045': 'Cincinnati Reds', // Grouping
                    '138309038': 'Cleveland Guardians',
                    '138338654': 'Colorado Rockies',
                    '138300332': 'Detroit Tigers',
                    '138369445': 'Houston Astros',
                    '138304239': 'Kansas City Royals',
                    '138300600': 'Los Angeles Angels',
                    '138300832': 'Los Angeles Dodgers',
                    '4342': 'Miami Marlins', // Performer
                    '50022120': 'Milwaukee Brewers', // Grouping
                    '138300828': 'Minnesota Twins',
                    '138308300': 'New York Mets',
                    '5650': 'New York Yankees', // Performer
                    '4344': 'Philadelphia Phillies', // Performer
                    '138303222': 'Pittsburgh Pirates',
                    '138310237': 'San Diego Padres',
                    '150218934': 'San Francisco Giants', // Performer
                    '50022118': 'Seattle Mariners', // Grouping
                    '138300331': 'St. Louis Cardinals',
                    '5652': 'Tampa Bay Rays', // Performer
                    '4343': 'Texas Rangers', // Performer
                    '138308519': 'Toronto Blue Jays',
                    '138308544': 'Washington Nationals'
                }
            },
            '115': {
                title: 'NBA', // Grouping
                nested: {
                    '138276090': 'Atlanta Hawks',
                    '50024056': 'Boston Celtics', // Grouping
                    '50022122': 'Brooklyn Nets', // Grouping
                    '50024057': 'Charlotte Hornets', // Grouping
                    '50024058': 'Chicago Bulls', // Grouping
                    '138275836': 'Cleveland Cavaliers',
                    '2747': 'Dallas Mavericks', // Performer
                    '2864': 'Denver Nuggets', // Performer
                    '2862': 'Detroit Pistons', // Performer
                    '136': 'Golden State Warriors', // Performer
                    '3026': 'Houston Rockets', // Performer
                    '50024063': 'Indiana Pacers', // Grouping
                    '138276089': 'LA Clippers',
                    '964': 'Los Angeles Lakers', // Performer
                    '6772': 'Memphis Grizzlies', // Performer
                    '50024065': 'Miami Heat', // Grouping
                    '6767': 'Milwaukee Bucks', // Performer
                    '2986': 'Minnesota Timberwolves', // Performer
                    '50024067': 'New Orleans Pelicans', // Grouping
                    '2742': 'New York Knicks', // Performer
                    '50024069': 'Oklahoma City Thunder', // Grouping
                    '6771': 'Orlando Magic', // Performer
                    '50005277': 'Philadelphia 76ers', // Grouping
                    '541': 'Phoenix Suns', // Performer
                    '50024071': 'Portland Trail Blazers', // Grouping
                    '137': 'Sacramento Kings', // Performer
                    '3042': 'San Antonio Spurs', // Performer
                    '7549': 'Toronto Raptors', // Performer
                    '3082': 'Utah Jazz', // Performer
                    '50024075': 'Washington Wizards' // Grouping
                }
            },
            '121': {
                title: 'NFL', // Grouping
                nested: {
                    '329': 'Arizona Cardinals', // Performer
                    '6044': 'Atlanta Falcons', // Performer
                    '5962': 'Baltimore Ravens', // Performer
                    '6043': 'Buffalo Bills', // Performer
                    '6046': 'Carolina Panthers', // Performer
                    '6051': 'Chicago Bears', // Performer
                    '6045': 'Cincinnati Bengals', // Performer
                    '6052': 'Cleveland Browns', // Performer
                    '6047': 'Dallas Cowboys', // Performer
                    '6050': 'Denver Broncos', // Performer
                    '6048': 'Detroit Lions', // Performer
                    '6186': 'Green Bay Packers', // Performer
                    '6049': 'Houston Texans', // Performer
                    '6142': 'Indianapolis Colts', // Performer
                    '6144': 'Jacksonville Jaguars', // Performer
                    '6063': 'Kansas City Chiefs', // Performer
                    '139': 'Las Vegas Raiders', // Performer
                    '282490': 'Los Angeles Chargers', // Grouping
                    '6183': 'Los Angeles Rams', // Performer
                    '3583': 'Miami Dolphins', // Performer
                    '6064': 'Minnesota Vikings', // Performer
                    '3582': 'New England Patriots', // Performer
                    '6065': 'New Orleans Saints', // Performer
                    '6184': 'New York Giants', // Performer
                    '6143': 'New York Jets', // Performer
                    '761': 'Philadelphia Eagles', // Performer
                    '5742': 'Pittsburgh Steelers', // Performer
                    '199': 'San Francisco 49ers', // Performer
                    '1945': 'Seattle Seahawks', // Performer
                    '6182': 'Tampa Bay Buccaneers', // Performer
                    '6062': 'Tennessee Titans', // Performer
                    '50025047': 'Washington Commanders' // Grouping
                }
            },
            '144': {
                title: 'NHL', // Grouping
                nested: {
                    '138300716': 'Anaheim Ducks', // Grouping
                    '50025009': 'Boston Bruins', // Grouping
                    '3003': 'Buffalo Sabres', // Performer
                    '7553': 'Calgary Flames', // Performer
                    '3085': 'Carolina Hurricanes', // Performer
                    '50025015': 'Chicago Blackhawks', // Grouping
                    '50025016': 'Colorado Avalanche', // Grouping
                    '50025004': 'Columbus Blue Jackets', // Grouping
                    '2766': 'Dallas Stars', // Performer
                    '2767': 'Detroit Red Wings', // Performer
                    '138296688': 'Edmonton Oilers',
                    '150352299': 'Florida Panthers', // Performer
                    '50025024': 'Los Angeles Kings', // Grouping
                    '2985': 'Minnesota Wild', // Performer
                    '50022135': 'Montreal Canadiens', // Grouping
                    '50022137': 'Nashville Predators', // Grouping
                    '3023': 'New Jersey Devils', // Performer
                    '138300417': 'New York Islanders',
                    '50025006': 'New York Rangers', // Grouping
                    '50025012': 'Ottawa Senators', // Grouping
                    '50025007': 'Philadelphia Flyers', // Grouping
                    '50025008': 'Pittsburgh Penguins', // Grouping
                    '150405699': 'San Jose Sharks', // Performer
                    '50668503': 'Seattle Kraken', // Performer
                    '50025018': 'St. Louis Blues', // Grouping
                    '50025013': 'Tampa Bay Lightning', // Grouping
                    '50025014': 'Toronto Maple Leafs', // Grouping
                    '50025026': 'Vancouver Canucks', // Grouping
                    '100270936': 'Vegas Golden Knights', // Performer
                    '50022133': 'Washington Capitals', // Grouping
                    '508938': 'Winnipeg Jets' // Performer
                }
            },
            '142': {
                title: 'MLS', // Grouping
                nested: {
                    '1515465': 'Atlanta United FC', // Performer
                    '50699502': 'Austin FC', // Grouping
                    '302489': 'CF Montréal', // Performer
                    '1510135': 'Charlotte FC', // Grouping
                    '52204': 'Chicago Fire', // Performer
                    '52104': 'Chivas USA', // Performer
                    '19789': 'Colorado Rapids', // Performer
                    '17888': 'Columbus Crew', // Performer
                    '517599': 'D.C. United',
                    '52005': 'FC Dallas', // Performer
                    '100417': 'Houston Dynamo', // Performer
                    '101004449': 'Inter Miami CF', // Performer
                    '12587': 'LA Galaxy', // Performer
                    '100275569': 'LAFC', // Performer
                    '437944': 'Minnesota United FC', // Performer
                    '1515303': 'Nashville SC', // Performer
                    '19689': 'New England Revolution', // Performer
                    '1495038': 'New York City FC', // Performer
                    '105417': 'New York Red Bulls', // Performer
                    '723465': 'Orlando City SC', // Performer
                    '425898': 'Philadelphia Union', // Performer
                    '415899': 'Portland Timbers', // Performer
                    '52006': 'Real Salt Lake', // Performer
                    '143': 'San Jose Earthquakes', // Performer
                    '388488': 'Seattle Sounders FC', // Performer
                    '52304': 'Sporting Kansas City', // Performer
                    '132873439': 'St. Louis City SC', // Performer
                    '137567': 'Toronto FC', // Performer
                    '415898': 'Vancouver Whitecaps' // Performer
                }
            },
            '7667': {
                title: 'Tennis',
                nested: {
                    '60510': 'DC Open', // Grouping
                    '10729': 'Indian Wells Open', // Grouping
                    '133328': 'Miami Open Tennis', // Grouping
                    '50005423': 'NCAA Mens Tennis', // Grouping
                    '50005422': 'NCAA Womens Tennis', // Grouping
                    '50003931': 'New York Open', // Grouping
                    '8307': 'US Open Tennis', // Grouping
                    '1496825': 'Winston Salem Open', // Performer
                    '165486': 'World TeamTennis' // Grouping
                }
            },
            '111': {
                title: 'Golf',
                nested: {
                    '133526': 'Arnold Palmer Invitational', // Grouping
                    '723': 'AT&T Pebble Beach Pro-Am', // Grouping
                    '150048384': 'FedEx St. Jude Championship', // Grouping
                    '13867': 'Memorial Golf Tournament', // Grouping
                    '8407': 'PGA Championship', // Grouping
                    '11127': 'THE PLAYERS Championship', // Grouping
                    '21788': 'The TOUR Championship', // Grouping
                    '7869': 'U.S. Open Golf', // Grouping
                    '10334': 'Waste Management Phoenix Open' // Performer
                }
            },
            '6979': {
                title: 'Rodeo',
                nested: {
                    '8327': 'Professional Bull Riders (PBR)', // Grouping
                    '50005229': 'WRCA Rodeo' // Grouping
                }
            },
            '50904': 'United States F1 GP', // Grouping
            '7368': {
                title: 'Fight',
                nested: {
                    '404813': 'Amateur Cage Fighting', // Grouping
                    '10949': 'Boxing',
                    '722843': 'Fight Matchups', // Grouping
                    '137582': 'Mixed Martial Arts (MMA)', // Grouping
                    '1522335': 'Premier Boxing Champions' // Grouping
                }
            },
            '135925': {
                title: 'Rugby',
                nested: {
                    '50004811': 'Major League Rugby', // Grouping
                    '700165': 'Rugby League', // Grouping
                    '1520721': 'Rugby Sevens', // Grouping
                    '711254': 'Rugby Union' // Grouping
                }
            },
            '7851': {
                title: 'Horse Racing',
                nested: {
                    '718774': 'Ascot', // Grouping
                    '55104': 'Keeneland Race Meet', // Grouping
                    '12228': 'Preakness Stakes' // Grouping
                }
            },
            '490473': {
                title: 'Cricket',
                nested: {
                    '1520678': 'Big Bash League', // Grouping
                    '712080': 'Cricket National Teams', // Grouping
                    '707576': 'International Cricket Matches' // Grouping
                }
            },
            '198988': {
                title: 'College Sports', // Grouping
                nested: {
                    '8148': 'NCAA Baseball', // Grouping
                    '333': 'NCAA Basketball', // Grouping
                    '45608': 'NCAA Division 1 Wrestling Championship', // Grouping
                    '122': 'NCAA Football', // Grouping
                    '56906': 'NCAA Lacrosse', // Grouping
                    '385990': 'NCAA Soccer', // Grouping
                    '10307': 'NCAA Womens Basketball', // Grouping
                    '451705': 'NCAA Womens Volleyball' // Grouping
                }
            },
            '154993': 'Volleyball'
        }
    },
    // Concerts
    '1': {
        title: 'Concerts',
        nested: {
            '178737': 'Alternative Music', // Grouping
            '1501250': 'Country', // Grouping
            '195489': 'Dance and Electronic Music', // Grouping
            '1502170': 'Experimental', // Grouping
            '1502307': 'Folk', // Grouping
            '739163': 'Funk', // Grouping
            '1502004': 'Heavy Metal', // Grouping
            '138395267': 'Latin Music', // Performer
            '1502178': 'Pop', // Grouping
            '195739': 'Rap and Hip-Hop Music', // Grouping
            '195742': 'RB and Soul Music', // Grouping
            '1501362': 'Reggae', // Grouping
            '1502398': 'Religious', // Grouping
            '209736': 'Rock Music', // Grouping
            '1501919': 'Vocal' // Grouping
        }
    },
    // Theater
    '174': {
        title: 'Theater',
        nested: {
            '138275421': 'Broadway Shows', // Grouping
            '178': 'Classical Music and Opera', // Grouping
            '209': 'Comedy', // Grouping
            '176': 'Dance / Ballet', // Grouping
            '5242': 'Family', // Grouping
            '23390': 'Festivals and Fairs', // Grouping
            '700188': 'Musicals', // Grouping
            '700189': 'Plays', // Grouping
            '194': 'Speaking Tour / Convention' // Grouping
        }
    },
    // Festivals
    '490277': {
        title: 'Festivals',
        nested: {
            '730404': 'BottleRock Napa Valley', // Grouping
            '127128': 'CMA Fest', // Grouping
            '11247': 'Coachella Music Festival', // Grouping
            '50006213': 'Dreamville Festival', // Grouping
            '150035352': 'Joni Jam', // Grouping
            '50545504': 'Lovers & Friends Festival', // Grouping
            '1500769': 'Rolling Loud', // Grouping
            '136038': 'Stagecoach Country Music Festival', // Grouping
            '1502755': 'Summerfest', // Grouping
            '730400': 'Tortuga Music Festival', // Grouping
            '150036808': 'Two Step Inn Festival', // Grouping
            '50028243': 'Under The Big Sky Festival', // Grouping
            '1521332': 'When We Were Young' // Grouping
        }
    }
}
