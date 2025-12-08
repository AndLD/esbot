import axios from 'axios'
import { CITIES, COUNTRIES, WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { Utils } from '../../utils/utils'
import { websiteServiceUtils } from './utils'
import { IApiResponse, IEvent } from '../../utils/interfaces/websites/todaytix'
import { IMappedEvent } from '../../utils/interfaces/events'
import { QueryContext } from '../../utils/interfaces/websites/utils'
import { PUPPETEER_ERROR_MATCHES, puppeteerService } from '../puppeteer'
import { HTMLElement } from 'node-html-parser'

const citySlug = 'los-angeles'

function getEventUrl(event: IEvent) {
    return event.slug ? `${WEBSITES.TODAYTIX}/${citySlug}/shows/${event.id}-${event.slug}` : null
}

function getEventImageUrl(event: IEvent): string | null {
    return event.posterImageUrl || event.heroImageUrl || null
}

function parseAddressFromPage(
    root: HTMLElement,
    eventUrl: string,
    context: QueryContext
): string | null {
    const selector = '[data-test-id="venue-address"]'
    const element = root.querySelector(selector)
    const address = element?.textContent?.trim() || null

    if (address) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Parsed address: "${address}". Event URL: ${eventUrl}`
        )
    } else {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. No address parsed. Event URL: ${eventUrl}`
        )
    }

    return address
}
function parseMinAgeFromPage(
    root: HTMLElement,
    eventUrl: string,
    context: QueryContext
): number | null {
    const selector = '[data-test-id="section-Age"]'
    const element = root.querySelector(selector)
    const text = element?.textContent.trim()

    let minAge: number | null = null

    if (text) {
        minAge = Utils.parseMinAge(text)
    }

    if (minAge !== null) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Parsed min age: ${minAge}. Event URL: ${eventUrl}`
        )
    } else {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. No min age parsed. Event URL: ${eventUrl}`
        )
    }

    return minAge
}
async function parseAdditionalInfoForEvent(
    event: IMappedEvent,
    context: QueryContext
): Promise<{
    address: string | null
    minAge: number | null
}> {
    return await Utils.retry(
        async () => {
            const root = await puppeteerService.getPageHtml(event.eventUrl!)

            const address =
                event.venue && !event.venue.address
                    ? parseAddressFromPage(root, event.eventUrl!, context)
                    : null
            const minAge =
                event.minAge === undefined || event.minAge === null
                    ? parseMinAgeFromPage(root, event.eventUrl!, context)
                    : null

            return { address, minAge }
        },
        {
            attempts: 3,
            logger: context.logger,
            logPrefix: `Parsing ${context.websiteLabel}. Parsing additional info for event. Event URL: ${event.eventUrl}`,
            waitTime: [1000, 3000],
            errorMatches: PUPPETEER_ERROR_MATCHES,
            lastAttemptCb: () => ({ address: null, minAge: null })
        }
    )
}

function mapEvent(event: IEvent): IMappedEvent {
    const cost = event.lowPriceFaceValue
        ? {
              currency: event.lowPriceFaceValue.currency,
              fixed: event.lowPriceFaceValue.value,
              min: event.lowPriceFaceValue.value,
              max: event.lowPriceFaceValue.value
          }
        : null

    const tags: string[] = []

    if (event.category?.name) {
        tags.push(event.category.name)
    }
    if (event.subcategories) {
        tags.push(...event.subcategories.map((subcategory) => subcategory.name))
    }

    // Los Angeles
    const { city, country } = Utils.getNormalizedAddressComponents(
        CITIES.LOS_ANGELES,
        COUNTRIES.USA
    )

    const minAge = Utils.parseMinAge(event.description)

    return {
        websiteBaseUrl: WEBSITES.TODAYTIX,
        sourceEventId: event.id.toString(),
        datePosted: null, // TODAYTIX API does not provide a posted date
        title: event.name,
        startDate: Utils.formatDateShortToISOString(event.startDate),
        endDate: Utils.formatDateShortToISOString(event.endDate) || null,
        category: event.category?.name || null,
        ...Utils.getAllTagFields(tags, {
            eventTextToParseTags: event.name,
            minAge,
            additionalTagRules: [
                {
                    ifPresent: ['#dance'],
                    thenRemove: ['#party'],
                    thenAdd: ['#theater', '#more']
                }
            ]
        }),
        venue: {
            title: event.venue || null,
            venueUrl: event.venueUrl || null,
            city,
            country,
            address: null,
            id: event.venueId ? event.venueId.toString() : null
        },
        minAge,
        lineup: null, // TODAYTIX API does not provide lineup details
        artists: [], // TODAYTIX API does not provide artist details
        summary: null,
        eventUrl: getEventUrl(event),
        cost,
        ticketsUrl: event.seatingChartUrl || getEventUrl(event) || null,
        imageUrl: getEventImageUrl(event),
        isPromoted: event.hasPromotion
    }
}

export async function parseTODAYTIX(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'TODAYTIX'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl
    const context = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL, {
        FIRST_PAGE_NUMBER: 0
    })

    // Define params
    const { from, to } = Utils.getDateRange()
    const dateParams = {
        dateFrom: Utils.formatDateShort(from),
        dateTo: Utils.formatDateShort(to),
        timezone: 'America/Los_Angeles'
    }

    // Los Angeles
    const areaParams = {}
    const entryId = '180a2KTRg4bwRPoD9xgTm3'

    const otherParams = {}

    const getParams = () => ({
        ...dateParams,
        ...areaParams,
        ...otherParams,
        offset: context.page * context.pageSize,
        limit: context.pageSize
    })

    // Define headers
    const headers = {
        accept: '*/*',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        origin: WEBSITE_URL,
        priority: 'u=1, i',
        referer: `${WEBSITE_URL}/`,
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-site',
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        'x-tt-retailer': 'TodayTix'
    }

    const client = axios.create({
        baseURL: apiBaseUrl,
        responseType: 'json'
    })

    await websiteServiceUtils.parseWebsite<IApiResponse, IEvent>({
        query: () => client.get(`/api/v3/productList/${entryId}`, { params: getParams(), headers }),
        mappings: {
            getTotalPages: (apiResponse) =>
                Math.ceil(
                    apiResponse.data.results.pagination.total /
                        apiResponse.data.results.pagination.limit
                ),
            getRawEvents: (apiResponse) => apiResponse?.data?.results?.shows,
            getEventId: (event) => event.id.toString(),
            getEventTitle: (event) => event.name,
            getEventUrl,
            getEventStartDate: (event) => Utils.formatDateShortToISOString(event.startDate),
            getEventImageUrl,
            mapEvent,
            getParamsStartDate: () => dateParams.dateFrom,
            setParamsStartDate: (date: string) => {
                dateParams.dateFrom = Utils.formatDateShort(date)
            }
            // TODO: Check if getVenueCityName required here
        },
        additionalProcessors: [
            (mappedEvents) =>
                websiteServiceUtils.parseAdditionalInfo<{
                    address: string | null
                    minAge: number | null
                }>(
                    mappedEvents,
                    (event) => (event.venue && !event.venue.address) || event.minAge === null,
                    parseAdditionalInfoForEvent,
                    (event, result) => {
                        const { address, minAge } = result

                        if (address && event.venue && !event.venue.address) {
                            event.venue.address = address
                        }
                        if (minAge !== null && event.minAge === null) {
                            event.minAge = minAge
                        }
                    },
                    context,
                    {
                        delayRange: [1000, 7000],
                        itemsToParse: ['address', 'minAge']
                    }
                )
        ],
        context,
        callback,
        processOptions: {
            chunkSize: 10
        }
    })
}
