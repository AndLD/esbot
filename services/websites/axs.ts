import { AxiosError, AxiosResponse } from 'axios'
import { WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { Utils } from '../../utils/utils'
import { puppeteerService } from '../puppeteer'
import { IEvent, IApiResponse, IPerformer } from '../../utils/interfaces/websites/axs'
import { IMappedEvent } from '../../utils/interfaces/events'
import { websiteServiceUtils } from './utils'
import { QueryContext } from '../../utils/interfaces/websites/utils'
import { proxyService } from '../proxy'

function getEventImageUrl(event: IEvent): string | null {
    const allArtists = [...(event.headliners || []), ...(event.performers || [])]
    let imageUrl =
        (allArtists.length && allArtists[0].media.length && allArtists[0].media[0]?.fileName
            ? allArtists[0].media[0].fileName
            : event.venue?.media?.length
              ? Utils.findRelevantImage(event.venue.media)?.fileName || null
              : event.relatedMedia?.length
                ? Utils.findRelevantImage(event.relatedMedia)?.fileName || null
                : null) || null
    if (imageUrl?.startsWith('https://static.discovery-prod.axs.com')) {
        imageUrl = null
    }
    return imageUrl
}

function mapEvent(event: IEvent): IMappedEvent {
    const categories = [
        ...(event.majorCategory ? [event.majorCategory] : []),
        ...event.eventGenre.split('-').map((item) => item.trim())
    ]

    // Regular expression to match the age pattern at the end of the title
    const agePattern = /\((\d+)\+ Event\)$/
    const ageMatch = event.eventTitle.match(agePattern)
    const minAge = ageMatch ? parseInt(ageMatch[1], 10) : null
    const title = ageMatch ? event.eventTitle.replace(agePattern, '').trim() : event.eventTitle

    const allArtists = [...(event.headliners || []), ...(event.performers || [])]
    const getArtistUrl = (performer: IPerformer) =>
        `${WEBSITES.AXS}/artists/${performer.performerId}/${performer.performerSlug}`

    const { city, country } = Utils.getNormalizedAddressComponents(
        event.venue.address.city,
        event.venue.address.countryCode
    )

    return {
        websiteBaseUrl: WEBSITES.AXS,
        sourceEventId: event.id,
        datePosted: event.announceDatetimeUtc,
        title,
        startDate: Utils.normalizeDate(event.eventStartDatetimeUtc),
        endDate: event.eventEndDatetimeUtc,
        category: categories,
        ...Utils.getAllTagFields(categories, { eventTextToParseTags: title, minAge }),
        venue: event.venue
            ? {
                  title: event.venue.venueTitle,
                  venueUrl: event.venue.venueUrl,
                  city,
                  country,
                  address: event.venue?.address
                      ? `${event.venue.address.street}, ${event.venue.address.city}, ${event.venue.address.stateProvince}, ${event.venue.address.countryCode}, ${event.venue.address.postalCode}`
                      : null,
                  id: event.venue.venueId.toString()
              }
            : null,
        minAge,
        lineup: allArtists.length
            ? allArtists.map((performer) => ({
                  name: performer.performerTitle,
                  url: getArtistUrl(performer)
              }))
            : null,
        artists: allArtists.map((performer) => ({
            id: performer.performerId.toString(),
            name: performer.performerTitle,
            artistUrl: getArtistUrl(performer),
            urlSafeName: performer.performerSlug
        })),
        eventUrl: event.eventURL,
        cost: null, // Assuming no cost information in IEvent
        onsale: event.onsaleDateTimeUtc ? new Date(event.onsaleDateTimeUtc) <= new Date() : null,
        ticketsUrl: event.eventURL,
        imageUrl: getEventImageUrl(event)
    }
}

// Generate string like '00-8093281fc94649e9beb15b9739a70333-8f0070dd73d144af-01'
function generateTraceparent(): string {
    const generateHex = (length: number): string => {
        let result = ''
        for (let i = 0; i < length; i++) {
            result += Math.floor(Math.random() * 16).toString(16)
        }
        return result
    }

    const version = '00'
    const traceId = generateHex(32)
    const spanId = generateHex(16)
    const traceFlags = '01'

    return `${version}-${traceId}-${spanId}-${traceFlags}`
}
// Generate string like 'https://app.logrocket.com/kr4aov/axs/s/6-0195a673-6c2a-7865-96dd-d9aa0c01db03/0/e9ece285-12c4-4010-9b85-80d581aff8b5?t=1742254420385'
function generateLogRocketUrl(): string {
    const generateHex = (length: number): string => {
        let result = ''
        for (let i = 0; i < length; i++) {
            result += Math.floor(Math.random() * 16).toString(16)
        }
        return result
    }

    const sessionId = generateHex(16)
    const timestamp = Date.now()

    return `https://app.logrocket.com/kr4aov/axs/s/6-${sessionId}/0/${generateHex(16)}?t=${timestamp}`
}

export async function parseAXS(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'AXS'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl

    const context: QueryContext = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL, {
        FIRST_PAGE_NUMBER: 1,
        delayRange: [2000, 10_000],
        defaultCurrency: 'USD',
        MAX_PAGING_DEPTH: 3000,
        MAX_ITERATION: 2000
    })

    const { from, to } = Utils.getDateRange()

    const dateParams = {
        DateStart: Utils.removeMillisFromISOStr(from),
        DateEnd: Utils.removeMillisFromISOStr(to),
        timeZoneId: 'America/Los_Angeles',
        IncludeAdditionalDateFilter: 'true'
    }

    const areaParams = {
        // Los Angeles
        Geo: {
            CountryCode: 'US',
            Lat: 34.052,
            Lng: -118.244
        }
    }
    const otherParams = {
        Types: [
            {
                Type: 'events',
                FilterCriteria: 'DateRange',
                SortDirection: 'Asc',
                SortOrder: ['Date', 'Distance']
            }
        ]
    }
    const headers: Record<string, string> = {
        accept: 'application/json',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'cache-control': 'no-cache',
        origin: WEBSITE_URL,
        pragma: 'no-cache',
        priority: 'u=1, i',
        referer: `${WEBSITE_URL}/`,
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-site',
        traceparent: generateTraceparent(),
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        'x-logrocket-url': generateLogRocketUrl()
    }

    const puppeteerPage = context.proxyUrl
        ? null
        : await puppeteerService.getPage(WEBSITE_URL, { userAgent: headers['user-agent'] })
    const proxyClient = context.proxyUrl
        ? proxyService.getProxyClient(context.proxyUrl, {
              'x-http-request-url': `${apiBaseUrl}/v2/Discovery`,
              'x-website-url': WEBSITE_URL
          })
        : null

    const getParams = () => {
        return Utils.flattenParams({
            Page: context.page,
            Results: context.pageSize,
            ...areaParams,
            ...dateParams,
            ...otherParams
        })
    }

    const query = async (): Promise<Partial<AxiosResponse>> => {
        let response: Partial<AxiosResponse>

        if (proxyClient) {
            try {
                response = await proxyClient({
                    url: '/api',
                    method: 'GET',
                    params: getParams(),
                    headers: { ...headers }
                })
                if (response.headers?.['x-puppeteer-page-id']) {
                    headers['x-puppeteer-page-id'] = response.headers['x-puppeteer-page-id']
                }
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
            response = await puppeteerService.sendRequestFromPage(
                puppeteerPage!,
                'GET',
                `${apiBaseUrl}/v2/Discovery`,
                {
                    params: getParams()
                },
                headers
            )
        }

        return response
    }

    try {
        await websiteServiceUtils.parseWebsite<IApiResponse, IEvent>({
            query,
            mappings: {
                // TODO: Remove
                // getTotalPages: (apiResponse) =>
                //     apiResponse?.events?.total
                //         ? Math.ceil(apiResponse?.events?.total / context.pageSize)
                //         : 0,
                getRawEvents: (apiResponse) => apiResponse?.events?.matches,
                getEventId: (event) => event.id,
                getEventTitle: (event) => event.eventTitle,
                getEventUrl: (event: IEvent) => event.eventURL,
                getEventStartDate: (event) => event.eventStartDatetimeUtc,
                getEventImageUrl,
                getVenueCityName: (event) => event.venue.address.city,
                mapEvent,
                getParamsStartDate: () => dateParams.DateStart,
                setParamsStartDate: (date: string) => {
                    dateParams.DateStart = Utils.removeMillisFromISOStr(date)
                }
            },
            additionalProcessors: [],
            context,
            callback,
            processOptions: {
                chunkSize: context.pageSize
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
    } finally {
        if (puppeteerPage) {
            try {
                await puppeteerService.closePage(puppeteerPage)
            } catch (error) {
                context.logger.error(
                    `Parsing ${context.websiteLabel}. parseAXS: Failed to close initial page during cleanup. Error: ${error}`
                )
            }
        } else if (headers['x-puppeteer-page-id'] && proxyClient) {
            try {
                await proxyClient.delete(`/puppeteer-page/${headers['x-puppeteer-page-id']}`)
            } catch (error) {
                if ((error as AxiosError).status === 404) {
                    context.logger.warn(
                        `Parsing ${context.websiteLabel}. Failed to close remote proxy Puppeteer page: page not found.`
                    )
                } else {
                    context.logger.error(
                        `Parsing ${context.websiteLabel}. Failed to close remote proxy Puppeteer page. Error: ${error}`
                    )
                }
            }
        }
    }
}
