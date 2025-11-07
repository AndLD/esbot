import crypto from 'crypto'
import { COUNTRIES_BY_CODES, WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { IApiResponse, IEvent } from '../../utils/interfaces/websites/allevents'
import { Utils } from '../../utils/utils'
import { websiteServiceUtils } from './utils'
import { IMappedCost, IMappedEvent, IMappedLineupItem } from '../../utils/interfaces/events'
import { PUPPETEER_ERROR_MATCHES, puppeteerService } from '../puppeteer'
import { QueryContext } from '../../utils/interfaces/websites/utils'
import { HTMLElement } from 'node-html-parser'
import getSymbolFromCurrency from 'currency-symbol-map'

function parseCostFromPage(
    root: HTMLElement,
    eventUrl: string,
    context: QueryContext
): IMappedCost | string | null {
    const selector = '.event-detail-right-content'
    const element = root.querySelector(selector)?.children[0]?.children[0]
    const subtitle = element?.children[1]?.textContent
    const price = element?.children[2]?.textContent.trim().split(' ')

    if (price?.length !== 2) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. No cost parsed. Event URL: ${eventUrl}`
        )

        return null
    }

    const currency = getSymbolFromCurrency(price[0])
    const cost = price[1]

    let result = `${currency}${cost}`

    if (subtitle?.includes('Tickets from')) {
        result += '+'
    }

    if (!currency || !cost) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. No cost parsed. Event URL: ${eventUrl}`
        )

        return null
    }

    context.logger.debug(
        `Parsing ${context.websiteLabel}. Parsed cost: ${result}. Event URL: ${eventUrl}`
    )

    return result
}
function parseTagsFromPage(
    root: HTMLElement,
    eventUrl: string,
    context: QueryContext
): string[] | null {
    const selector = '.eps-event-tags-container'
    const element = root.querySelector(selector)
    const tags = element?.children?.map((child) =>
        child.textContent
            .trim()
            .split(' ')
            .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join(' ')
    )

    if (tags) {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. Parsed tags: ${tags
                .map((tag) => `"${tag}"`)
                .join(', ')}. Event URL: ${eventUrl}`
        )
    } else {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. No tags parsed. Event URL: ${eventUrl}`
        )
    }

    return tags || null
}
function parseLineupFromPage(
    html: HTMLElement,
    eventUrl: string,
    context: QueryContext
): IMappedLineupItem[] | null {
    const lineupContainer = html.querySelector('.artist-lineup-container')
    const lineupItems: IMappedLineupItem[] = []

    if (lineupContainer) {
        const performers = lineupContainer.querySelectorAll('.performer-lineup')
        performers.forEach((performer) => {
            const link = performer.querySelector('a')
            const name = link?.getAttribute('title')?.trim() || null
            const url = link?.getAttribute('href')?.trim() || null
            const category =
                link?.querySelector('div:nth-child(2) > p:nth-child(2)')?.textContent?.trim() ||
                null

            if (name) {
                let lineupItem: IMappedLineupItem = { name }
                if (url) {
                    lineupItem.url = url
                }
                if (category) {
                    lineupItem.categories = [category]
                }

                lineupItems.push(lineupItem)
            }
        })

        context.logger.debug(
            `Parsing ${context.websiteLabel}. Parsed ${performers.length} lineup items. Event URL: ${eventUrl}`
        )
    } else {
        context.logger.debug(
            `Parsing ${context.websiteLabel}. No lineup parsed. Event URL: ${eventUrl}`
        )
    }

    return lineupItems.length ? lineupItems : null
}
async function parseAdditionalInfoForEvent(
    event: IMappedEvent,
    context: QueryContext
): Promise<{
    cost: IMappedCost | string | null
    tags: string[] | null
    lineup: IMappedLineupItem[] | null
}> {
    return await Utils.retry(
        async () => {
            const root = await puppeteerService.getPageHtml(event.eventUrl!)

            const cost = !event.cost ? parseCostFromPage(root, event.eventUrl!, context) : null
            const tags = !event.tags?.length
                ? parseTagsFromPage(root, event.eventUrl!, context)
                : null
            const lineup = !event.lineup
                ? parseLineupFromPage(root, event.eventUrl!, context)
                : null

            return { cost, tags, lineup }
        },
        {
            attempts: 3,
            logger: context.logger,
            logPrefix: `Parsing ${context.websiteLabel}. Parsing additional info for event. Event URL: ${event.eventUrl}`,
            waitTime: [120_000, 180_000],
            errorMatches: PUPPETEER_ERROR_MATCHES,
            lastAttemptCb: () => ({ cost: null, tags: null, lineup: null })
        }
    )
}

function formatDate(secondsSince1970: string) {
    return Utils.normalizeDate(new Date(parseInt(secondsSince1970) * 1000).toISOString())
}

function getEventImageUrl(event: IEvent): string | null {
    return event.banner_url || event.thumb_url_large || event.thumb_url || null
}

function mapEvent(event: IEvent): IMappedEvent {
    const cost: IMappedCost | null = event.ticket?.has_tickets
        ? event.ticket.min_ticket_price && event.ticket.max_ticket_price
            ? {
                  currency: event.ticket.ticket_currency || '$',
                  fixed:
                      parseFloat(event.ticket.min_ticket_price) ===
                      parseFloat(event.ticket.max_ticket_price)
                          ? parseFloat(event.ticket.min_ticket_price)
                          : null,
                  min: parseFloat(event.ticket.min_ticket_price) || null,
                  max: parseFloat(event.ticket.max_ticket_price) || null
              }
            : null
        : null

    let venueTitle = event.venue?.full_address
        ? event.venue?.full_address.split(',')[0].split('-')[0]
        : null
    if (
        venueTitle &&
        (venueTitle.startsWith(event.venue.city) ||
            venueTitle
                .toLowerCase()
                .includes('Please see our website for exact starting location') ||
            Utils.isDigit(venueTitle[0]))
    ) {
        venueTitle = null
    }

    let address = event.venue?.street
        ? `${event.venue.street}, ${event.venue.city}, ${event.venue.state}, ${event.venue.country}`
        : event.venue?.full_address || null
    if (address) {
        address = Utils.normalizeAddress(address)
    }

    const minAge = Utils.parseMinAge(event.label)

    return {
        websiteBaseUrl: WEBSITES.ALLEVENTS,
        sourceEventId: event.event_id,
        datePosted: null, // ALLEVENTS API does not provide a posted date
        title: event.eventname,
        startDate: formatDate(event.start_time),
        endDate: event.end_time ? formatDate(event.end_time) : null,
        category: event.categories || null,
        ...Utils.getAllTagFields(event.tags, { eventTextToParseTags: event.eventname, minAge }),
        venue: event.venue
            ? {
                  title: event.venue.full_address ? venueTitle : null,
                  venueUrl: null, // ALLEVENTS API does not provide venue URLs
                  city: event.venue.city,
                  country:
                      event.venue.country.length === 2
                          ? COUNTRIES_BY_CODES[event.venue.country] || event.venue.country
                          : event.venue.country,
                  address,
                  id: null // ALLEVENTS API does not provide venue IDs
              }
            : null,
        minAge,
        lineup: null, // ALLEVENTS API does not provide lineup details
        artists: [], // ALLEVENTS API does not provide artist details
        summary: null, // ALLEVENTS API does not provide a summary
        eventUrl: event.event_url || null,
        cost,
        ticketsUrl:
            event.ticket?.has_tickets && event.ticket.ticket_url
                ? event.ticket.ticket_url
                : event.event_url,
        imageUrl: getEventImageUrl(event),
        isPromoted: event.featured === '1'
    }
}

export async function parseALLEVENTS(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'ALLEVENTS'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl
    const context = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL, {
        delayRange: [2000, 5000],
        FIRST_PAGE_NUMBER: 0
    })

    // Define params
    const { from, to } = Utils.getDateRange()
    const dateParams = {
        start_date: Utils.formatDateSplitted(from),
        end_date: Utils.formatDateSplitted(to)
    }

    // Los Angeles
    const areaParams = {
        latitude: '48.0663',
        longitude: '33.4955',
        city: 'Los Angeles',
        country: 'United States',
        region_code: 'CA',
        search_scope: 'city'
    }
    const otherParams = {
        query: null,
        multi_category: null,
        formats: null,
        price: null
    }

    const getParams = () => ({
        ...dateParams,
        ...areaParams,
        ...otherParams,
        page: context.page,
        rows: context.pageSize
    })

    // Define headers
    function generateRandomString(length: number) {
        return crypto
            .randomBytes(length)
            .toString('base64') // Convert the bytes to a base64 string
            .slice(0, length) // Slice to the desired length
            .replace(/\+/g, '0') // Replace '+' with '0' to avoid special characters
            .replace(/\//g, 'r') // Replace '/' with 'r' to avoid special characters
    }
    function generatePhpSessId() {
        return generateRandomString(26)
    }
    const referer = `${WEBSITE_URL}/los%20angeles/all`
    const headers = {
        accept: 'application/json, text/plain, */*',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'content-type': 'application/json;charset=UTF-8',
        origin: WEBSITE_URL,
        priority: 'u=1, i',
        referer,
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        cookies: `PHPSESSID=${generatePhpSessId()}`
    }

    const puppeteerPage = await puppeteerService.getPage(referer)

    try {
        await websiteServiceUtils.parseWebsite<IApiResponse, IEvent>({
            query: () =>
                puppeteerService.sendRequestFromPage<IApiResponse>(
                    puppeteerPage,
                    'POST',
                    `${apiBaseUrl}/api/index.php/events/web/qs/search_with_filters`,
                    {
                        body: JSON.stringify(getParams())
                    },
                    headers
                ),
            mappings: {
                getRawEvents: (apiResponse) => apiResponse?.search_result,
                getEventId: (event) => event.event_id,
                getEventTitle: (event) => event.eventname,
                getEventUrl: (event) => event.event_url,
                getEventStartDate: (event) => formatDate(event.start_time),
                getEventImageUrl,
                getVenueCityName: (event) => event.venue.city,
                mapEvent,
                getParamsStartDate: () => dateParams.start_date,
                setParamsStartDate: (date: string) => {
                    // TODO: Replace UTC with Locale?
                    dateParams.start_date = Utils.formatDateShortUTC(date)
                }
            },
            additionalProcessors: [
                (mappedEvents) =>
                    websiteServiceUtils.parseAdditionalInfo<{
                        cost: IMappedCost | string | null
                        tags: string[] | null
                        lineup: IMappedLineupItem[] | null
                    }>(
                        mappedEvents,
                        (event) => !event.cost || !event.tags?.length,
                        parseAdditionalInfoForEvent,
                        (event, result) => {
                            const { cost, tags, lineup } = result

                            if (cost && !event.cost) {
                                event.cost = cost
                            }
                            if (tags) {
                                const {
                                    initialTags,
                                    processedTags,
                                    tags: finalTags
                                } = Utils.getAllTagFields([...(event.initialTags || []), ...tags], {
                                    eventTextToParseTags: event.title,
                                    minAge: event.minAge
                                })

                                event.initialTags = initialTags
                                event.processedTags = processedTags
                                event.tags = finalTags
                            }
                            if (lineup && !event.lineup) {
                                event.lineup = lineup
                            }
                        },
                        context,
                        {
                            delayRange: [10_000, 20_000],
                            itemsToParse: ['cost', 'tags', 'lineup']
                        }
                    )
            ],
            context,
            callback,
            processOptions: {
                chunkSize: 10
            }
        })
    } finally {
        try {
            await puppeteerService.closePage(puppeteerPage)
        } catch (error) {
            context.logger.error(
                `Parsing ${context.websiteLabel}. parseALLEVENTS: Failed to close initial page during cleanup. Error: ${error}`
            )
        }
    }
}
