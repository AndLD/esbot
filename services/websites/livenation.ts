import { randomUUID } from 'crypto'
import { ApolloClient, HttpLink, InMemoryCache, gql } from '@apollo/client/core'
import { WEBSITES, WEBSITES_API } from '../../utils/constants'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { Utils } from '../../utils/utils'
import { websiteServiceUtils } from './utils'
import {
    IApiResponse,
    IEvent,
    IFacetsApiResponse
} from '../../utils/interfaces/websites/livenation'
import {
    IMappedArtist,
    IMappedCost,
    IMappedEvent,
    IMappedLineupItem
} from '../../utils/interfaces/events'
import { QueryContext } from '../../utils/interfaces/websites/utils'
import getSymbolFromCurrency from 'currency-symbol-map'
import axios, { AxiosError } from 'axios'
import { puppeteerService } from '../puppeteer'

async function parseCostForEvent(
    event: IMappedEvent,
    context: QueryContext
): Promise<IMappedCost | null> {
    if (event.eventUrl?.includes('ticketmaster') || event.eventUrl?.includes('livenation')) {
        return await parseCostForTicketmasterOrLivenationEvent(event, context)
    } else if (event.eventUrl?.includes('ticketweb')) {
        return await parseCostForTicketwebEvent(event, context)
    }

    context.logger.warn(
        `Parsing ${context.websiteLabel}. No cost parsed. Event URL: ${event.eventUrl}`
    )

    return null
}

async function parseCostForTicketmasterOrLivenationEvent(
    event: IMappedEvent,
    context: QueryContext,
    attempt = 1
): Promise<IMappedCost | null> {
    const client = axios.create({
        baseURL: 'https://services.livenation.com',
        responseType: 'json'
    })

    const params = {
        show: 'totalpricerange',
        by: 'offers',
        q: 'available',
        apikey: 'b462oi7fic6pehcdkzony5bxhe',
        apisecret: 'pquzpfrfz7zd2ylvtz3w5dtyse',
        resaleChannelId: 'internal.ecommerce.consumer.desktop.web.browser.livenation.us'
    }

    function generateTmpsCorrelationId(): string {
        return randomUUID() // Generates a UUID (e.g., '5356f53a-0c8f-4729-addd-c04a20dcac26')
    }

    const headers = {
        accept: '*/*',
        'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'cache-control': 'no-cache',
        origin: 'https://concerts.livenation.com',
        pragma: 'no-cache',
        priority: 'u=1, i',
        referer: 'https://concerts.livenation.com/',
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-site',
        'tmps-correlation-id': generateTmpsCorrelationId(), // '5356f53a-0c8f-4729-addd-c04a20dcac26',
        'user-agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        // Cookie must include "tmpt" key.
        // Cookie: 'tmpt=0:328d8056de000000:1743734507:ef9940f6:4422c8b0800bb922c9307fc89b82535a:414c4b5994f0e99e86e89125397a140f3cf9baa15a62df20ffc8c531a8d80592'
        Cookie: context.websiteDetails.cookies
    }

    let response

    const splittedUrl = event.eventUrl!.split('/')
    const eventId = splittedUrl[splittedUrl.length - 1]?.split('?')[0]

    try {
        response = await client.get<IFacetsApiResponse>(`/api/ismds/event/${eventId}/facets`, {
            params,
            headers
        })
    } catch (error) {
        context.logger.error(
            `Parsing ${context.websiteLabel}. Parsing cost. Request failed with error. Event URL: ${event.eventUrl}. Error: ${error}`
        )
        if ((error as AxiosError).status === 403) {
            if (attempt <= 3) {
                const waitTime = Utils.getRandomIntInRange(300_000, 330_000)

                context.logger.error(
                    `Parsing ${context.websiteLabel}. Parsing cost. Request failed with 403 error. Event URL: ${event.eventUrl}.`
                )
                context.logger.warn(
                    `Parsing ${context.websiteLabel}. Parsing cost. Waiting for ${(
                        waitTime / 1000
                    ).toFixed(2)}s before attempt ${attempt + 1}`
                )

                await Utils.sleep(waitTime)

                context.logger.debug(
                    `Parsing ${context.websiteLabel}. Parsing cost. Retrying attempt ${attempt + 1} now.`
                )

                return await parseCostForTicketmasterOrLivenationEvent(event, context, attempt + 1)
            } else {
                context.logger.error(
                    `Parsing ${context.websiteLabel}. Parsing cost. Request failed with 403 error. Event URL: ${event.eventUrl}. It was last attempt. Stopping parsing session.`
                )
                throw new Error(`Parsing ${context.websiteLabel}. Parsing cost. Session stopped.`)
            }
        } else {
            context.logger.error(
                `Parsing ${context.websiteLabel}. Parsing cost. Request failed with error. Event URL: ${event.eventUrl}. Error: ${error}`
            )
            return null
        }
    }

    const apiResponse = response!.data

    if (!apiResponse?.facets?.length) {
        context.logger.warn(
            `Parsing ${context.websiteLabel}. Parsing cost. No cost information found. Event URL: ${event.eventUrl}.`
        )
        return null
    }

    // Extract min and max cost from facets
    let minCost: number | null = null
    let maxCost: number | null = null

    apiResponse.facets.forEach((facet) => {
        facet.totalPriceRange.forEach((priceRange) => {
            if (minCost === null || priceRange.min < minCost) {
                minCost = priceRange.min
            }
            if (maxCost === null || priceRange.max > maxCost) {
                maxCost = priceRange.max
            }
        })
    })

    const currency = getSymbolFromCurrency(apiResponse.facets[0].totalPriceRange[0].currency)

    if (minCost === null || maxCost === null || !currency) {
        context.logger.warn(
            `Parsing ${context.websiteLabel}. Parsing cost. No valid cost range found for event: ${event.sourceEventId}`
        )
        return null
    }

    const cost: IMappedCost = {
        currency,
        min: minCost,
        max: maxCost
    }

    context.logger.debug(
        `Parsing ${context.websiteLabel}. Parsed cost: ${currency}${minCost}-${currency}${maxCost}. Event URL: ${event.eventUrl}`
    )

    return cost
}

async function parseCostForTicketwebEvent(
    event: IMappedEvent,
    context: QueryContext,
    attempt = 1
): Promise<IMappedCost | null> {
    try {
        const root = await puppeteerService.getPageHtml(event.eventUrl!)

        // Extract the price information from the "info-price" section
        const priceElement = root.querySelector('.info-item.info-price .info-title')
        if (!priceElement) {
            context.logger.warn(
                `Parsing ${context.websiteLabel}. Parsing cost. No price element found. Event URL: ${event.eventUrl}.`
            )
            return null
        }

        const priceText = priceElement.text.trim()

        // Extract currency symbol and price range
        let priceMatch = priceText.match(
            /([^\d\s.,]+)?\s*\$?([\d,.]+)\s*-\s*([^\d\s.,]+)?\s*\$?([\d,.]+)/
        )
        if (priceMatch) {
            const currency = (priceMatch[1] || priceMatch[3] || '$').trim()

            const minCost = parseFloat(priceMatch[2].replace(/,/g, '').trim())
            const maxCost = parseFloat(priceMatch[4].replace(/,/g, '').trim())

            if (isNaN(minCost) || isNaN(maxCost)) {
                context.logger.warn(
                    `Parsing ${context.websiteLabel}. Parsing cost. Invalid cost values extracted. Event URL: ${event.eventUrl}.`
                )
                return null
            }

            const cost: IMappedCost = {
                currency,
                min: minCost,
                max: maxCost
            }

            context.logger.debug(
                `Parsing ${context.websiteLabel}. Parsed cost range: ${currency}${minCost} - ${currency}${maxCost}. Event URL: ${event.eventUrl}`
            )

            return cost
        }

        // Check for a fixed price
        priceMatch = priceText.match(/([^\d\s.,]+)?\s*\$?([\d,.]+)/)
        if (priceMatch) {
            const currency = (priceMatch[1] || '$').trim()

            const fixedCost = parseFloat(priceMatch[2].replace(/,/g, '').trim())

            if (isNaN(fixedCost)) {
                context.logger.warn(
                    `Parsing ${context.websiteLabel}. Parsing cost. Invalid fixed cost value extracted. Event URL: ${event.eventUrl}.`
                )
                return null
            }

            const cost: IMappedCost = {
                currency,
                fixed: fixedCost
            }

            context.logger.debug(
                `Parsing ${context.websiteLabel}. Parsed fixed cost: ${currency}${fixedCost}. Event URL: ${event.eventUrl}`
            )

            return cost
        }

        context.logger.warn(
            `Parsing ${context.websiteLabel}. Parsing cost. No valid cost information found. Event URL: ${event.eventUrl}.`
        )
        return null
    } catch (error) {
        context.logger.error(
            `Parsing ${context.websiteLabel}. Parsing cost. Request failed with error. Event URL: ${event.eventUrl}. Error: ${error}`
        )

        if (attempt <= 3) {
            const waitTime = Utils.getRandomIntInRange(3000, 5000)
            context.logger.warn(
                `Parsing ${context.websiteLabel}. Retrying after ${(waitTime / 1000).toFixed(
                    2
                )}s. Attempt ${attempt + 1}.`
            )
            await Utils.sleep(waitTime)
            return await parseCostForTicketwebEvent(event, context, attempt + 1)
        }

        return null
    }
}

function getEventId(event: IEvent): string {
    return event.discovery_id || event.tm_id
}

function getEventStartDate(event: IEvent) {
    if (event.event_date_timestamp_utc) {
        const normalizedDate = Utils.normalizeDate(event.event_date_timestamp_utc)
        if (normalizedDate) return normalizedDate
    }

    return Utils.formatDateAndTimeToISOString(
        event.event_date,
        event.event_time ? event.event_time.slice(0, 4) : '00:00',
        event.event_timezone
    )
}

function getEventImageUrl(event: IEvent): string | null {
    return event.images?.length ? event.images[0].image_url : null
}

function mapEvent(event: IEvent): IMappedEvent {
    const artists: IMappedArtist[] =
        event.artists?.map((artist) => ({
            id: artist.tm_id || artist.ln_id,
            name: artist.name,
            artistUrl:
                event.url.includes('ticketmaster') || event.source === 'ticketmaster'
                    ? `${WEBSITES.TICKETMASTER}/${artist.slug}-tickets/artist/${artist.tm_id}`
                    : null,
            urlSafeName: artist.slug,
            categories: [artist.genre]
        })) || []
    const lineup: IMappedLineupItem[] = artists.map((artist) => {
        let result: IMappedLineupItem = {
            name: artist.name
        }

        if (artist.artistUrl) {
            result.url = artist.artistUrl
        }
        if (artist.categories?.length) {
            result.categories = artist.categories
        }

        return result
    })

    const { city, country } = Utils.getNormalizedAddressComponents(
        event.venue.location.city,
        event.venue.location.country
    )

    const minAge = Utils.parseMinAge(event.name)

    return {
        websiteBaseUrl: WEBSITES.LIVENATION,
        sourceEventId: getEventId(event),
        datePosted: event.created_on,
        title: event.name,
        startDate: getEventStartDate(event),
        endDate:
            event.event_end_date_timestamp_utc ||
            (event.event_end_date
                ? Utils.formatDateAndTimeToISOString(
                      event.event_end_date,
                      event.event_end_time ? event.event_end_time.slice(0, 4) : '00:00',
                      event.event_timezone
                  )
                : null),
        category: null,
        ...Utils.getAllTagFields(null, { eventTextToParseTags: event.name, minAge }),
        venue: {
            title: event.venue.name,
            venueUrl: event.venue.url || null,
            city,
            country,
            address: event.venue.location
                ? `${event.venue.location.address}, ${event.venue.location.city}, ${event.venue.location.state}, ${event.venue.location.country}`
                : null,
            id: event.venue.tm_id
        },
        minAge,
        lineup,
        artists,
        eventUrl: event.url,
        cost: null,
        onsale: event.event_status_code === 'onsale',
        ticketsUrl: event.url,
        imageUrl: getEventImageUrl(event)
    }
}

export async function parseLIVENATION(callback?: (messages: ITelegramMessage[]) => void) {
    const WEBSITE_LABEL = 'LIVENATION'
    const WEBSITE_URL = WEBSITES[WEBSITE_LABEL]
    const apiBaseUrl = WEBSITES_API[WEBSITE_URL].apiBaseUrl
    const context = websiteServiceUtils.getInitialQueryContext(WEBSITE_LABEL, {
        FIRST_PAGE_NUMBER: 0,
        defaultCurrency: 'USD'
    })

    if (!websiteServiceUtils.validateCookies(['tmpt'], context)) {
        return
    }

    // Define params
    const { from, to } = Utils.getDateRange()
    const dateParams = {
        created_after_utc: context.websiteDetails.lastDatePicked,
        start_date_time: from,
        end_date_time: to
    }

    // Los Angeles
    const areaParams = {
        market_id: 27
    }

    const otherParams = {
        sort_by: 'date_created',
        order: 'ascending'
    }

    const getParams = () => ({
        ...dateParams,
        ...areaParams,
        ...otherParams,
        offset: context.page * context.pageSize,
        limit: context.pageSize
    })

    // Define headers
    const headers = {
        Accept: '*/*',
        'Accept-Language': 'en-GB,en-US;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        Origin: WEBSITE_URL,
        Pragma: 'no-cache',
        Referer: `${WEBSITE_URL}/`,
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-site',
        'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
        'content-type': 'application/json; charset=UTF-8',
        'sec-ch-ua': '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        'x-amz-user-agent': 'aws-amplify/6.13.1 api/1 framework/2',
        'x-api-key': 'da2-jmvb5y2gjfcrrep3wzeumqwgaq'
    }

    const client = new ApolloClient({
        link: new HttpLink({
            uri: `${apiBaseUrl}/graphql`,
            fetch,
            headers
        }),
        cache: new InMemoryCache()
    })

    const query = gql`
        query ECP(
            $created_after_utc: String
            $end_date_time: String
            $foryou: Boolean
            $hmac_id: String
            $include_genres: String
            $market_id: Int!
            $start_date_time: String
            $top_selling: Boolean
            $limit: Int!
            $offset: Int!
            $order: String!
            $sort_by: String!
        ) {
            getEvents(
                filter: {
                    created_after_utc: $created_after_utc
                    dedup: true
                    end_date_time: $end_date_time
                    event_types: [FESTIVAL, REGULAR]
                    exclude_status_codes: ["cancelled", "postponed"]
                    foryou: $foryou
                    hmac_id: $hmac_id
                    include_genres: $include_genres
                    market_id: $market_id
                    start_date_time: $start_date_time
                    top_selling: $top_selling
                }
                limit: $limit
                offset: $offset
                order: $order
                sort_by: $sort_by
            ) {
                created_on
                discovery_id
                event_date
                event_date_timestamp_utc
                event_end_date
                event_end_date_timestamp_utc
                event_end_time
                event_status_code
                event_time
                event_timezone
                images {
                    fallback
                    image_url
                }
                links {
                    link
                    platform
                }
                artists {
                    name
                    images {
                        fallback
                        image_url
                    }
                    tm_id
                    slug
                    ln_id
                    genre
                }
                name
                presales {
                    end_date_time
                    is_ln_promoted
                    name
                    start_date_time
                }
                sales_start_date_time
                similar_event_count
                slug
                source
                tm_id
                type
                upsell {
                    classification_id
                    name
                    type
                    url
                }
                url
                venue {
                    is_livenation_owned
                    location {
                        country
                        city
                        state
                        address
                    }
                    name
                    url
                    tm_id
                }
            }
        }
    `

    await websiteServiceUtils.parseWebsite<IApiResponse, IEvent>({
        query: async () => ({ data: await client.query({ query, variables: getParams() }) }),
        mappings: {
            getRawEvents: (apiResponse) => apiResponse?.data?.getEvents,
            getEventId,
            getEventTitle: (event) => event.name,
            getEventUrl: (event) => event.url,
            getEventAnnouncedDate: (event) => event.created_on,
            getEventStartDate,
            getEventImageUrl,
            getVenueCityName: (event) => event.venue.location.city,
            mapEvent,
            getParamsStartDate: () => dateParams.start_date_time,
            setParamsStartDate: (date: string) => {
                dateParams.start_date_time = date
            }
        },
        additionalProcessors: [
            (mappedEvents) =>
                websiteServiceUtils.parseCost(mappedEvents, null, parseCostForEvent, context, {
                    delayRange: [150_000, 180_000]
                })
        ],
        context,
        callback,
        processOptions: {
            chunkSize: 4
        }
    })
}
