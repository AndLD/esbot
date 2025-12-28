import axios, { AxiosError } from 'axios'
import { WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { Utils } from '../../utils/utils'
import { websiteServiceUtils } from './utils'
import { IApiResponse, IEvent } from '../../utils/interfaces/websites/seatgeek'
import { IMappedEvent } from '../../utils/interfaces/events'
import { proxyService } from '../proxy'

function getEventStartDate(event: IEvent) {
    return event.datetime_utc
}

function getEventImageUrl(event: IEvent): string | null {
    return event.performers[0]?.image || null
}

function mapEvent(event: IEvent): IMappedEvent {
    const currency = 'USD'

    const tags = event.taxonomies.map((taxonomy) => taxonomy.name)

    const { city, country } = Utils.getNormalizedAddressComponents(
        event.venue.city,
        event.venue.country
    )

    const minAge = Utils.parseMinAge(event.title)

    return {
        websiteBaseUrl: WEBSITES.SEATGEEK,
        sourceEventId: event.id.toString(),
        datePosted: event.visible_at || null,
        title: event.title,
        startDate: Utils.normalizeDate(event.datetime_utc),
        endDate: event.enddatetime_utc || null,
        category: tags,
        ...Utils.getAllTagFields(tags, { eventTextToParseTags: event.title, minAge }),
        venue: event.venue
            ? {
                  title: event.venue.name,
                  venueUrl: event.venue.url,
                  city,
                  country,
                  address: `${event.venue.address}, ${event.venue.extended_address}, ${event.venue.country}`,
                  id: event.venue.id.toString()
              }
            : null,
        minAge,
        lineup: event.performers.map((performer) => ({
            name: performer.name,
            url: performer.url
        })),
        artists: event.performers.map((performer) => ({
            id: performer.id.toString(),
            name: performer.name,
            artistUrl: performer.url,
            urlSafeName: performer.slug
        })),
        summary: event.description || null,
        eventUrl: event.url || null,
        cost:
            event.stats && (event.stats.lowest_price || event.stats.highest_price)
                ? {
                      currency,
                      min: event.stats.lowest_price || null,
                      max: event.stats.highest_price || null
                  }
                : null,
        onsale: event.is_open,
        ticketsUrl: event.url || null,
        imageUrl: getEventImageUrl(event),
        isPromoted: event.event_promotion !== null
    }
}

export async function parseSEATGEEK(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'SEATGEEK'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl
    const context = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL, {
        FIRST_PAGE_NUMBER: 1,
        defaultCurrency: 'USD',
        delayRange: [30 * 60_000, 90 * 60_000],
        error403DelayRange: [5 * 60 * 60 * 1000, 8 * 60 * 60 * 1000] // 5-8h
    })

    if (
        !websiteServiceUtils.validateCookies(
            ['datadome', '_ga_MYEXKXLE1H', '_ga_44M3TK17XS'],
            context
        )
    ) {
        return
    }

    // Define params
    const { from, to } = Utils.getDateRange()
    const dateParams = {
        'datetime_local.gte': from,
        'datetime_local.lte': to
    }

    // Los Angeles
    const areaParams = {
        lat: 34.0145150129,
        lon: -117.838122675,
        range: '38mi'
    }

    const otherParams = {
        'listing_count.gte': 1,
        sort: 'datetime_local.asc',
        client_id: 'MTY2MnwxMzgzMzIwMTU4'
    }

    const getParams = () => ({
        ...dateParams,
        ...areaParams,
        ...otherParams,
        page: context.page,
        per_page: context.pageSize
    })

    // Define headers
    const headers = {
        accept: 'application/json, text/plain, */*',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        priority: 'u=1, i',
        // referer: `${WEBSITES.SEATGEEK}/cities/la`,
        'sec-ch-device-memory': '8',
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-arch': '"arm"',
        'sec-ch-ua-full-version-list':
            '"Chromium";v="134.0.6998.118", "Not:A-Brand";v="24.0.0.0", "Google Chrome";v="134.0.6998.118"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-model': '""',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        'x-sg-currency-code': context.defaultCurrency,
        'x-sg-locale': 'en-US',
        // Cookie must include "datadome", "_ga_MYEXKXLE1H", "_ga_44M3TK17XS" keys
        // Cookie: 'datadome=uzDMDSk2mol8j~dkE1Q3ubLpQTPeRNH1LylOHfeUQ~G7vjXniYgHmFOcy5gd3JztNoRGh0VHMT2O5DETVuLixE54SWSPqNge4n03ho7SeHzKdw6M~4hz9EIpne9ML45Z; _ga_MYEXKXLE1H=GS1.1.1744020811.3.0.1744020852.19.0.1351725643; _ga_44M3TK17XS=GS1.1.1744020811.3.0.1744020852.0.0.1300258814;'
        Cookie: context.websiteDetails.cookies
    }

    const client = context.proxyUrl
        ? axios.create({
              baseURL: apiBaseUrl,
              responseType: 'json'
          })
        : null
    const proxyClient = context.proxyUrl
        ? proxyService.getProxyClient(context.proxyUrl, {
              'x-http-request-url': `${apiBaseUrl}/api/events`
          })
        : null

    try {
        await websiteServiceUtils.parseWebsite<IApiResponse, IEvent>({
            query: async () => {
                if (proxyClient) {
                    try {
                        return await proxyClient({
                            url: '/api',
                            method: 'GET',
                            params: getParams(),
                            headers: { ...headers }
                        })
                    } catch (error) {
                        const axiosError = error as AxiosError
                        if (axiosError.isAxiosError && !axiosError.response) {
                            // This is a network error, likely due to the proxy being down.
                            // Throw a specific error to be caught by the outer handler.
                            throw new Error('PROXY_SHUTDOWN')
                        }
                        // Re-throw other axios or unknown errors
                        throw error
                    }
                } else {
                    return await client!.get('/api/events', { params: getParams(), headers })
                }
            },
            mappings: {
                getRawEvents: (apiResponse) => apiResponse?.events,
                getEventId: (event) => event.id.toString(),
                getEventTitle: (event) => event.title,
                getEventUrl: (event) => event.url,
                getEventStartDate,
                getEventImageUrl,
                mapEvent,
                getParamsStartDate: () => dateParams['datetime_local.gte'],
                setParamsStartDate: (date: string) => {
                    dateParams['datetime_local.gte'] = date
                }
                // TODO: Check if getVenueCityName required here
            },
            additionalProcessors: [],
            context,
            callback,
            processOptions: {
                chunkSize: 20
            }
        })
    } catch (error) {
        if ((error as Error)?.message === 'PROXY_SHUTDOWN') {
            context.logger.warn(
                `Parsing ${context.websiteLabel}: Proxy server appears to be down. Gracefully stopping session.`
            )
            // By catching the specific error and returning, we handle it internally.
            return
        }
        // For any other error, re-throw it, which will leave the parser locked.
        throw error
    }
}
