import axios from 'axios'
import { WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { IApiResponse, IEvent } from '../../utils/interfaces/websites/stubhub'
import { Utils } from '../../utils/utils'
import { websiteServiceUtils } from './utils'
import { IMappedCost, IMappedEvent } from '../../utils/interfaces/events'
import { QueryContext } from '../../utils/interfaces/websites/utils'
import moment from 'moment'
import { puppeteerService } from '../puppeteer'
import getSymbolFromCurrency from 'currency-symbol-map'
import { Page } from 'puppeteer'

function parseYearFromUrl(url: string): number | null {
    const match = url.match(/-(\d{4})\/event\//)
    return match ? parseInt(match[1], 10) : null
}
function formatDate(dateStr: string): string {
    const date = moment.tz(`${dateStr}`, 'MMM DD YYYY', 'America/Los_Angeles')
    return date.toISOString()
}
function getEventStartDate(event: IEvent) {
    return formatDate(`${event.formattedDateWithoutYear} ${parseYearFromUrl(event.url)}`)
}

async function parseCostFromPage(
    page: Page,
    context: QueryContext
): Promise<IMappedCost | string | null> {
    const currencySymbol = getSymbolFromCurrency(context.defaultCurrency)!

    // Locate the container by ID
    const priceFilterContainer = await page.$(
        '#event-detail-filter-container-mobile > div:nth-child(3) .sc-fBWQRz.exBHFR'
    )
    if (!priceFilterContainer) {
        context.logger.debug(
            `Parsing ${
                context.websiteLabel
            }. Price filter container not found. Event URL: ${page.url()}`
        )
        return null
    }

    await priceFilterContainer.click()

    const modalPrices = await page.$$('#modal-root [role="slider"]')
    const minPrice = (await modalPrices[0].evaluate((el) =>
        el.getAttribute('aria-valuenow')
    )) as string
    const maxPrice = (await modalPrices[1].evaluate((el) =>
        el.getAttribute('aria-valuenow')
    )) as string

    if (typeof minPrice !== 'string' && typeof maxPrice !== 'string') {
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
            }. cost.min or cost.max is NaN. Trying to get price in another way... Event URL: ${page.url()}`
        )

        const firstTicketPriceElement = await page.$(
            '#listings-container > div.sc-jsJBEP:nth-child(1) .sc-jsJBEP > div:nth-child(2) .sc-3866f929-0'
        )

        if (!firstTicketPriceElement) {
            context.logger.debug(
                `Parsing ${
                    context.websiteLabel
                }. Price container not found. Event URL: ${page.url()}`
            )
            return null
        }

        const priceValue = await firstTicketPriceElement.evaluate((el) => el.textContent)
        if (!priceValue) {
            context.logger.debug(
                `Parsing ${context.websiteLabel}. Price value not found. Event URL: ${page.url()}`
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
                `Parsing ${
                    context.websiteLabel
                }. Parsed cost: ${currencySymbol}${price}. Event URL: ${page.url()}`
            )
        } else {
            context.logger.debug(
                `Parsing ${context.websiteLabel}. No cost parsed. Event URL: ${page.url()}`
            )
            return null
        }
    } else {
        context.logger.debug(
            `Parsing ${
                context.websiteLabel
            }. Parsed cost: ${currencySymbol}${minPrice}-${currencySymbol}${maxPrice}. Event URL: ${page.url()}`
        )
    }

    return cost
}
async function parseAddressFromPage(page: Page, context: QueryContext): Promise<string | null> {
    const element = await page.$('#event-detail-header button')
    if (!element) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Venue link not found. Event URL: ${page.url()}`
        )
        return null
    }

    await element.click()
    await page.waitForNetworkIdle({ timeout: 2000 }).catch(() => {})

    const addressElement = await page.$('#event-detail-header p')
    if (!addressElement) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Address not found. Event URL: ${page.url()}`
        )
        return null
    }

    let address = await addressElement.evaluate((el) => el.textContent)

    if (!address) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Address text not found. Event URL: ${page.url()}`
        )
        return null
    }

    address = Utils.normalizeAddress(address)

    context.logger.debug(
        `Parsing ${context.websiteLabel}. Parsed address: "${address}". Event URL: ${page.url()}`
    )

    return address
}
async function parseAdditionalInfoFromPage(
    event: IMappedEvent,
    context: QueryContext
): Promise<{ cost: IMappedCost | string | null; address: string | null }> {
    return await Utils.retry(
        async () => {
            let page: Page | null = null

            try {
                page = await puppeteerService.getPage(event.eventUrl! + '?quantity=2', {
                    waitingUntil: 'domcontentloaded',
                    delay: 15_000
                })
            } catch (error) {
                context.logger.error(
                    `Parsing ${context.websiteLabel}. Parsing additional info failed with error. Skipping parsing additional info for the event. Event URL: ${event.eventUrl}. Error: ${error}`
                )
                return { cost: null, address: null }
            }

            const cost = await parseCostFromPage(page, context)
            await page.keyboard.press('Escape')
            const address = await parseAddressFromPage(page, context)

            await page.close()

            return { cost, address }
        },
        {
            attempts: 3,
            logger: context.logger,
            logPrefix: `Parsing ${context.websiteLabel}. Parsing additional info for event. Event URL: ${event.eventUrl}`,
            waitTime: [1000, 3000],
            errorMatches: ['ProtocolError'],
            lastAttemptCb: () => ({ cost: null, address: null })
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
            event.venue = {
                id: null,
                title: null,
                venueUrl: null,
                address: result.address
            }
        }
    }
}

function mapEvent(event: IEvent): IMappedEvent {
    return {
        websiteBaseUrl: WEBSITES.STUBHUB,
        sourceEventId: event.eventId.toString(),
        datePosted: null, // StubHub API does not provide this information
        title: event.name,
        startDate: getEventStartDate(event),
        endDate: null, // StubHub API does not provide end date
        category: null, // StubHub API does not provide category
        tags: null, // StubHub API does not provide tags
        venue: {
            title: event.venueName || null,
            venueUrl: null, // StubHub API does not provide venue URL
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
                        itemsToParse: ['cost', 'address']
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
