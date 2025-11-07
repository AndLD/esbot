import crypto from 'crypto'
import { WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { Utils } from '../../utils/utils'
import { websiteServiceUtils } from './utils'
import axios from 'axios'
import { IApiResponse, IEvent } from '../../utils/interfaces/websites/eventbrite'
import { IMappedEvent } from '../../utils/interfaces/events'

function getEventImageUrl(event: IEvent): string | null {
    return event.image_large?.url || event.image?.url || null
}


function mapEvent(event: IEvent): IMappedEvent {
    const parseMinAge = (title: string): number | null => {
        const match = title.match(/\b(\d+)\s?\+\b/) // Matches patterns like "NN+" or "NN +"
        return match ? parseInt(match[1], 10) : null
    }

    const cost = event.ticket_availability
        ? event.ticket_availability.minimum_ticket_price?.value &&
          event.ticket_availability.minimum_ticket_price?.value ===
              event.ticket_availability.maximum_ticket_price?.value
            ? {
                  currency: event.ticket_availability.minimum_ticket_price.currency,
                  fixed: event.ticket_availability.minimum_ticket_price.value / 100
              }
            : event.ticket_availability.minimum_ticket_price ||
                event.ticket_availability.maximum_ticket_price
              ? {
                    currency: (
                        event.ticket_availability.minimum_ticket_price ||
                        event.ticket_availability.maximum_ticket_price
                    )?.currency,
                    min: event.ticket_availability.minimum_ticket_price?.value
                        ? event.ticket_availability.minimum_ticket_price.value / 100
                        : null,
                    max: event.ticket_availability.maximum_ticket_price?.value
                        ? event.ticket_availability.maximum_ticket_price.value / 100
                        : null
                }
              : null
        : null

    const { city, country } = Utils.getNormalizedAddressComponents(
        event.primary_venue.address.city,
        event.primary_venue.address.country
    )

    const minAge = parseMinAge(event.name)

    return {
        websiteBaseUrl: WEBSITES.EVENTBRITE,
        sourceEventId: event.id,
        datePosted: event.published || null,
        title: event.name,
        startDate: Utils.formatDateAndTimeToISOString(
            event.start_date,
            event.start_time,
            event.timezone
        ),
        endDate: event.end_date
            ? Utils.formatDateAndTimeToISOString(event.end_date, event.end_time, event.timezone)
            : null,
        category:
            event.tags
                ?.filter((tag) => tag.prefix === 'EventbriteCategory')
                .map((tag) => tag.display_name) || null,
        ...Utils.getAllTagFields(
            event.tags?.map((tag) => tag.display_name),
            { eventTextToParseTags: `${event.name} ${event.summary || ''}`, minAge }
        ),
        venue: event.primary_venue
            ? {
                  title: event.primary_venue.name,
                  venueUrl: event.primary_venue.venue_profile_url || null,
                  city,
                  country,
                  address: event.primary_venue.address.localized_address_display || null,
                  id: event.primary_venue.id || null
              }
            : null,
        minAge,
        lineup: null, // Eventbrite API does not provide lineup details
        artists: [], // Eventbrite API does not provide artist details
        summary: event.summary,
        eventUrl: event.url || null,
        cost,
        onsale: event.event_sales_status?.sales_status === 'on_sale',
        ticketsUrl: event.tickets_url || null,
        imageUrl: getEventImageUrl(event),
        language: event.language,
        isPromoted: event.promoted_listing_metadata?.is_promoted_event
    }
}

export async function parseEVENTBRITE(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'EVENTBRITE'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl
    const context = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL)

    // Define params
    const { from, to } = Utils.getDateRange()
    const dateParams = {
        dates: 'current_future',
        date_range: {
            from: Utils.formatDateShort(from),
            to: Utils.formatDateShort(to)
        },
        client_timezone: 'America/Los_Angeles'
    }
    const getParamsStartDate = () => dateParams.date_range.from
    const setParamsStartDate = (date: string) => {
        dateParams.date_range.to = Utils.formatDateShortUTC(date)
    }

    // Los Angeles
    const areaParams = {
        places: ['85923517']
    }
    const otherParams = {
        'expand.destination_event': [
            'primary_venue',
            'image',
            'ticket_availability',
            'saves',
            'event_sales_status',
            'primary_organizer',
            'public_collections'
        ],
        debug_experiment_overrides: {
            search_exp_2: 'D'
        },
        browse_surface: 'search'
    }

    const getParams = () => ({
        event_search: {
            ...dateParams,
            dedup: true,
            ...areaParams,
            page: context.page,
            page_size: context.pageSize,
            online_events_only: false
        },
        ...otherParams
    })

    // Define headers

    // Generate csrf token like 'fdcb89efc6174f60946f3fb469dc2e1c'
    function generateCsrfToken() {
        return crypto.randomBytes(16).toString('hex')
    }
    const csrfToken = generateCsrfToken()
    const headers = {
        accept: '*/*',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'content-type': 'application/json',
        origin: WEBSITE_URL,
        priority: 'u=1, i',
        referer: `${WEBSITE_URL}/d/ca--los-angeles/all-events/`,
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        'x-csrftoken': csrfToken,
        'x-requested-with': 'XMLHttpRequest',
        cookie: `csrftoken=${csrfToken}`
    }

    const client = axios.create({
        baseURL: apiBaseUrl,
        responseType: 'json'
    })

    const query = async (): Promise<boolean> => {
        const apiResponse = await websiteServiceUtils.sendQuery<IApiResponse>(
            () => client.post('/api/v3/destination/search/', getParams(), { headers }),
            context
        )

        if (apiResponse === false) {
            return false
        }

        return await websiteServiceUtils.processQuery<IApiResponse, IEvent>(
            apiResponse,
            {
                getTotalPages: (apiResponse) => apiResponse?.events?.pagination?.page_count,
                getRawEvents: (apiResponse) => apiResponse?.events?.results,
                getEventTitle: (event) => event.name,
                getEventUrl: (event) => event.url,
                getEventStartDate: (event) =>
                    Utils.formatDateAndTimeToISOString(
                        event.start_date,
                        event.start_time,
                        event.timezone
                    ),
                getEventImageUrl,
                getVenueCityName: (event) => event.primary_venue.address.city,
                mapEvent
            },
            [],
            context,
            callback
        )
    }

    await websiteServiceUtils.runParsingSession(
        query,
        { getParamsStartDate, setParamsStartDate },
        context
    )
}
