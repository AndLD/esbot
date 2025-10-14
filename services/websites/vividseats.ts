import axios from 'axios'
import { WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import {
    IApiResponse,
    IEvent,
    IPerformerResourcesApiResponse
} from '../../utils/interfaces/websites/vividseats'
import { websiteServiceUtils } from './utils'
import { Utils } from '../../utils/utils'
import { IMappedEvent } from '../../utils/interfaces/events'
import { QueryContext } from '../../utils/interfaces/websites/utils'

function getEventStartDate(event: IEvent) {
    return event.utcDate
}
function getEventUrl(event: IEvent) {
    return `${WEBSITES.VIVIDSEATS}${event.webPath}`
}

async function parseImageUrl(event: IMappedEvent, context: QueryContext): Promise<string | null> {
    const client = axios.create({
        baseURL: WEBSITES_API[WEBSITES[context.websiteLabel]].apiBaseUrl,
        responseType: 'json'
    })

    const performerId = event.artists[0].id!
    const type = 'PERFORMER'

    const params = {
        'resourceId[]': performerId,
        resource: type
    }

    const headers = {
        accept: 'application/json',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'brand-name': 'vs',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        priority: 'u=1, i',
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
    }

    try {
        const response = await client.get<IPerformerResourcesApiResponse>('/hermes/api/v1/assets', {
            params,
            headers
        })

        const apiResponse = response.data
        const performer = apiResponse.items?.find(
            (item) => item.id.toString() === performerId && item.type === type
        )
        const performerImages = performer?.images?.length
            ? performer?.images
            : performer?.relatedResources?.find((item) => item.type === 'SUBCATEGORY')?.images ||
              performer?.relatedResources?.find((item) => item.type === 'CATEGORY')?.images
        const imageUrlPath =
            performerImages?.find((image) => image.dataModelName === 'EXTERNAL')?.path || null
        const imageUrl = imageUrlPath
            ? imageUrlPath.startsWith('http')
                ? imageUrlPath
                : `https://media.vsstatic.com/image/upload/if_fc_gte_1/g_auto,q_auto,c_fill,w_1680,h_720/if_else/g_center,q_auto,c_fill,w_1680,h_720/if_end/dpr_auto,f_auto${imageUrlPath}`
            : null

        if (imageUrl) {
            context.logger.debug(
                `Parsing ${context.websiteLabel}. Parsed imageUrl: ${imageUrl}. Performer ID: ${performerId}. Event URL: ${event.eventUrl}`
            )
        } else {
            context.logger.warn(
                `Parsing ${context.websiteLabel}. No imageUrl parsed. Performer ID: ${performerId}. Event URL: ${event.eventUrl}`
            )
        }

        return imageUrl
    } catch (error) {
        context.logger.error(
            `Parsing ${context.websiteLabel}. Failed to parse imageUrl. Event URL: ${event.eventUrl}. Error: ${error}`
        )

        return null
    }
}

function getMapEventFn(context: QueryContext): (event: IEvent) => IMappedEvent {
    return (event: IEvent): IMappedEvent => {
        const categories = event.performers?.length
            ? [
                  event.performers[0].category.name,
                  ...event.performers[0].category.subCategories.map((category) => category.name)
              ]
            : null

        const tags = event.performers?.length
            ? event.performers
                  .map((performer) => [
                      performer.category.name,
                      ...performer.category.subCategories.map((category) => category.name)
                  ])
                  .flat()
            : null

        const { city, country } = Utils.getNormalizedAddressComponents(
            event.venue.city,
            event.venue.countryCode
        )

        const minAge = Utils.parseMinAge(event.name)

        return {
            websiteBaseUrl: WEBSITES.VIVIDSEATS,
            sourceEventId: event.id.toString(),
            datePosted: null,
            title: event.name,
            startDate: Utils.normalizeDate(event.utcDate),
            endDate: null,
            category: categories,
            ...Utils.getAllTagFields(tags, { eventTextToParseTags: event.name, minAge }),
            venue: {
                title: event.venue.name,
                venueUrl: `${WEBSITES.VIVIDSEATS}${event.venue.webPath}`,
                city,
                country,
                address: `${event.venue.address1}, ${event.venue.city}, ${event.venue.state} ${event.venue.postalCode}, ${event.venue.countryCode}`,
                id: event.venue.id.toString()
            },
            minAge,
            lineup: event.performers.map((performer) => ({
                name: performer.name,
                url: `${WEBSITES.VIVIDSEATS}${performer.webPath}`
            })),
            artists: event.performers.map((performer) => ({
                id: performer.id.toString(),
                name: performer.name,
                artistUrl: `${WEBSITES.VIVIDSEATS}${performer.webPath}`,
                urlSafeName: performer.urlName
            })),
            eventUrl: getEventUrl(event),
            cost: {
                currency: context.defaultCurrency,
                min: event.localPrices ? event.localPrices.minPrice : event.minPrice,
                max: event.localPrices ? event.localPrices.maxPrice : event.maxPrice
            },
            ticketsUrl: getEventUrl(event),
            imageUrl: null
        }
    }
}

export async function parseVIVIDSEATS(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'VIVIDSEATS'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl
    const context = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL, {
        FIRST_PAGE_NUMBER: 1,
        MAX_PAGING_DEPTH: 1000,
        defaultCurrency: 'USD',
        delayRange: [2_000, 4_000]
    })

    // Define params
    const { from, to } = Utils.getDateRange()
    const dateParams = {
        startDate: Utils.formatDateShort(from),
        endDate: Utils.formatDateShort(to)
    }

    // Los Angeles
    const areaParams = {
        latLong: '34.05;-118.24',
        radius: 80450
    }

    const otherParams = {
        includeIpAddress: 'true',
        currency: context.defaultCurrency
    }

    const getParams = () => ({
        ...dateParams,
        ...areaParams,
        ...otherParams,
        page: context.page,
        pageSize: context.pageSize
    })

    // Define headers
    const headers = {
        accept: 'application/json',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'brand-name': 'vs',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
        priority: 'u=1, i',
        referer: `${WEBSITE_URL}/search`,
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

    await websiteServiceUtils.parseWebsite<IApiResponse, IEvent>({
        query: () => client.get('/hermes/api/v1/productions', { params: getParams(), headers }),
        mappings: {
            getCurrentPage: (apiResponse) => apiResponse?.page,
            getRawEvents: (apiResponse) => apiResponse?.items,
            getEventId: (event) => event.id.toString(),
            getEventTitle: (event) => event.name,
            getEventUrl,
            getEventUrlRegex: (event) => `${event.webPath.split('/production')[0]}`,
            getEventStartDate,
            getVenueCityName: (event) => event.venue?.city,
            mapEvent: getMapEventFn(context),
            getParamsStartDate: () => dateParams.startDate,
            setParamsStartDate: (date: string) => {
                dateParams.startDate = Utils.formatDateShort(date)
            }
        },
        additionalFilters: [
            (event) => !(event.dateTbd || event.timeTbd || event.name?.includes('Date TBD'))
        ],
        additionalProcessors: [
            (mappedEvents) =>
                websiteServiceUtils.parseAdditionalInfo(
                    mappedEvents,
                    (event) => !!(event.artists.length && event.artists[0].id),
                    parseImageUrl,
                    (event, imageUrl) => {
                        event.imageUrl = imageUrl
                    },
                    context,
                    { delayRange: [2_000, 4_000] }
                )
        ],
        context,
        callback,
        processOptions: {
            chunkSize: 20
        }
    })
}
