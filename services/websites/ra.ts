import fetch from 'cross-fetch'
import { ApolloClient, HttpLink, InMemoryCache, gql } from '@apollo/client/core'
import {
    CITIES,
    COUNTRIES,
    IS_MAX_EVENTS_PER_SESSION_STRICT,
    IS_MOCK,
    SEND_ALL_PARSED_EVENTS_FOR_VALIDATION,
    SEND_PARSED_EVENTS_TO_TELEGRAM,
    WEBSITES,
    WEBSITES_API
} from '../../utils/constants'
import { EVENT_DUPLICATION_STATUS, EVENT_STATUS, IMappedEvent } from '../../utils/interfaces/events'
import { IMessageQueueRecord, ITelegramMessage } from '../../utils/interfaces/telegram'
import { IEvent, IEventListing, IArtist, ITicket } from '../../utils/interfaces/websites/ra'
import { Utils } from '../../utils/utils'
import { jsonService } from '../json'
import { telegramService } from '../telegram'
import { eventsService } from '../events'
import { getLogger } from '../../utils/logger'
import { websiteServiceUtils } from './utils'
import { aiService } from '../ai'
import { parsingSessionsService } from '../parsingSessions'

const logger = getLogger('services/websites/ra')

const MAX_ITERATION = 0

const formatLineup = (lineup: string, artists: IArtist[]): string => {
    const artistMap = new Map(artists.map((artist) => [artist.id, artist.urlSafeName]))

    return lineup.replace(
        /<artist id="(\d+)">([^<]+)<\/artist>/g,
        (match, artistId, artistName) => {
            const urlSafeName = artistMap.get(artistId)
            if (urlSafeName) {
                const url = `${WEBSITES.RA}/dj/${urlSafeName}`
                return `[${artistName}](${url})`
            }
            return match
        }
    )
}

const getTicketsConstRange = (tickets: ITicket[]): string | null => {
    if (!tickets.length) {
        return null
    }

    // const currentDate = new Date()
    const availableTickets = tickets
        .filter(
            (ticket) => ticket.visible
            // ticket.validType === 'VALID' &&
            // new Date(ticket.onSaleFrom) >= currentDate &&
            // new Date(ticket.onSaleUntil) < currentDate
        )
        .sort((a, b) => a.priceRetail - b.priceRetail)

    const lastTicket = availableTickets[availableTickets.length - 1]

    if (!availableTickets.length) {
        return null
    }

    const lowestPriceTicket = `${availableTickets[0].currency.symbol}${availableTickets[0].priceRetail}`

    if (availableTickets.length > 1) {
        const highestPriceTicket = `${lastTicket.currency.symbol}${lastTicket.priceRetail}`

        return `${lowestPriceTicket}-${highestPriceTicket}`
    }

    return lowestPriceTicket
}

export async function parseRA(callback?: (messages: ITelegramMessage[]) => void) {
    let eventsTotal = 0
    let duplicationsTotal = 0
    let invalidStatusTotal = 0

    const client = new ApolloClient({
        link: new HttpLink({
            uri: `${WEBSITES.RA}/graphql`,
            fetch,
            headers: {
                accept: '*/*',
                'accept-language': 'en-GB,en-US;q=0.9,en;q=0.8',
                'cache-control': 'no-cache',
                'content-type': 'application/json',
                origin: WEBSITES.RA,
                pragma: 'no-cache',
                priority: 'u=1, i',
                'ra-content-language': 'en',
                referer: 'https://ra.co/events/us/losangeles',
                'user-agent':
                    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
            }
        }),
        cache: new InMemoryCache()
    })

    const queryStr = gql`
        query GET_EVENT_LISTINGS_WITH_BUMPS(
            $filters: FilterInputDtoInput
            $filterOptions: FilterOptionsInputDtoInput
            $page: Int
            $pageSize: Int
            $sort: SortInputDtoInput
            $areaId: ID
        ) {
            eventListingsWithBumps(
                filters: $filters
                filterOptions: $filterOptions
                pageSize: $pageSize
                page: $page
                sort: $sort
                areaId: $areaId
            ) {
                eventListings {
                    data {
                        id
                        listingDate
                        event {
                            ...eventListingsFields
                            __typename
                        }
                        __typename
                    }
                    filterOptions {
                        genre {
                            label
                            value
                            count
                            __typename
                        }
                        eventType {
                            value
                            count
                            __typename
                        }
                        location {
                            value {
                                from
                                to
                                __typename
                            }
                            count
                            __typename
                        }
                        __typename
                    }
                    totalResults
                    __typename
                }
                bumps {
                    bumpDecision {
                        id
                        date
                        eventId
                        clickUrl
                        impressionUrl
                        event {
                            ...eventListingsFields
                            artists {
                                id
                                name
                                __typename
                            }
                            __typename
                        }
                        __typename
                    }
                    __typename
                }
                __typename
            }
        }

        fragment eventListingsFields on Event {
            id
            dateCreated
            datePosted
            dateUpdated
            date
            startTime
            endTime
            title
            genres {
                name
            }
            lineup
            minimumAge
            contentUrl
            flyerFront
            cost
            isTicketed
            interestedCount
            isSaved
            isInterested
            queueItEnabled
            newEventForm
            images {
                id
                filename
                alt
                type
                crop
                __typename
            }
            pick {
                id
                blurb
                __typename
            }
            venue {
                id
                name
                contentUrl
                address
                live
                __typename
            }
            promoters {
                id
                __typename
            }
            artists {
                id
                name
                urlSafeName
                __typename
            }
            tickets(queryType: AVAILABLE) {
                visible
                currency {
                    symbol
                }
                priceRetail
                validType
                onSaleFrom
                onSaleUntil
                __typename
            }
            __typename
        }
    `

    const websiteDetails = jsonService.getWebsiteDetails(WEBSITES.RA)
    const pageSize = WEBSITES_API[WEBSITES.RA].pageSize

    const variables = {
        filters: {
            areas: {
                eq: 23
            },
            eventDatePosted: {
                gt: websiteDetails.lastDatePicked
            },
            listingDate: {
                gt: new Date().toISOString()
            }
        },
        filterOptions: {
            genre: true,
            eventType: true
        },
        pageSize,
        page: 1,
        sort: {
            eventDatePosted: {
                order: 'ASCENDING'
            },
            score: {
                order: 'DESCENDING'
            },
            titleKeyword: {
                order: 'ASCENDING'
            }
        },
        // TODO: Check if getVenueCityName required here
        areaId: 23
    }

    let lastItemsCount = 0

    const parsingSession = await parsingSessionsService.addParsingSession(WEBSITES.RA)

    const query = async (page: number) => {
        let events: IEvent[] = []
        let eventIdsObj: { [id: string]: true } = {}

        let eventListings: IEventListing[] = []
        try {
            const response = IS_MOCK
                ? jsonService.getMockedResponse(WEBSITES.RA)
                : await client.query({ query: queryStr, variables })

            if (!response) {
                logger.error('Parsing RA. No response')
                return
            }

            eventListings = response?.data?.eventListingsWithBumps?.eventListings?.data
        } catch (error) {
            logger.error('Parsing RA. Error fetching data:', error)
            return
        }

        const sourceEventIdsToCheck: string[] = []

        lastItemsCount = eventListings.length
        if (lastItemsCount) {
            for (const eventListing of eventListings) {
                if (!eventIdsObj[eventListing.event.id]) {
                    eventIdsObj[eventListing.event.id] = true
                    events.push(eventListing.event)
                    sourceEventIdsToCheck.push(eventListing.event.id)
                }
            }

            if (!eventListings[eventListings.length - 1]?.event?.datePosted) {
                throw new Error(
                    `Undefined value for path: items[items.length - 1].event.datePosted, event id = ${
                        eventListings[eventListings.length - 1]?.id
                    }`
                )
            }
        } else {
            logger.warn('Parsing RA. 0 events')
            return
        }

        eventIdsObj = {}

        // Skip event duplications
        const storedMappedEvents = await eventsService.getEventsByWebsiteAndId(
            WEBSITES.RA,
            sourceEventIdsToCheck
        )
        storedMappedEvents.forEach(
            (mappedEvent) => (eventIdsObj[mappedEvent.event.sourceEventId] = true)
        )
        logger.info(
            `Parsing RA. Got ${
                sourceEventIdsToCheck.length - storedMappedEvents.length
            } new events, ${storedMappedEvents.length} duplications, page=${page}`
        )
        duplicationsTotal += storedMappedEvents.length

        events = events.filter((event) => {
            const isValidEventStatus = Utils.isValidEventStatus(event)
            if (!isValidEventStatus) {
                invalidStatusTotal++
            }

            return !eventIdsObj[event.id] && isValidEventStatus
        })

        // Skip extra events to fit "maxEventsPerSession" if IS_MAX_EVENTS_PER_SESSION_STRICT is enabled
        if (
            IS_MAX_EVENTS_PER_SESSION_STRICT &&
            websiteDetails.maxEventsPerSession &&
            eventsTotal + events.length > websiteDetails.maxEventsPerSession
        ) {
            const availableEventsToPickCount = websiteDetails.maxEventsPerSession - eventsTotal
            const eventsToSkipCount = events.length - availableEventsToPickCount
            events = events.slice(0, availableEventsToPickCount)

            logger.debug(
                `Parsing RA. Skipped ${eventsToSkipCount} events to fit maxEventsPerSession=${websiteDetails.maxEventsPerSession}.`
            )
        }

        const mappedItems: IMappedEvent[] = events
            .map<IMappedEvent | null>((event) => {
                try {
                    const tags = ['Party’s', ...(event.genres?.map((genre) => genre.name) || [])]

                    const { city, country } = Utils.getNormalizedAddressComponents(
                        CITIES.LOS_ANGELES,
                        COUNTRIES.USA
                    )

                    return {
                        websiteBaseUrl: WEBSITES.RA,
                        sourceEventId: event.id,
                        datePosted: event.datePosted,
                        title: event.title,
                        startDate: Utils.normalizeDate(event.startTime),
                        endDate: event.endTime,
                        category: tags.join(' - '),
                        ...Utils.getAllTagFields(tags, event.title),
                        venue: {
                            title: event.venue.name,
                            venueUrl: event.venue.contentUrl
                                ? WEBSITES.RA + event.venue.contentUrl
                                : null,
                            city,
                            country,
                            address: event.venue.address,
                            id: event.venue.id
                        },
                        minAge: event.minimumAge,
                        lineup: formatLineup(event.lineup, event.artists),
                        artists: event.artists.map((artist) => ({
                            id: artist.id,
                            name: artist.name,
                            artistUrl: null,
                            urlSafeName: artist.urlSafeName
                        })),
                        eventUrl: WEBSITES.RA + event.contentUrl,
                        cost:
                            (Array.isArray(event.tickets)
                                ? getTicketsConstRange(event.tickets)
                                : null) || (event.cost === undefined ? null : event.cost),
                        ticketsUrl: event.isTicketed
                            ? WEBSITES.RA + event.contentUrl + '#tickets'
                            : null,
                        imageUrl:
                            event.flyerFront || event.images.length
                                ? event.images[0].filename
                                : null
                    }
                } catch (error) {
                    logger.error(
                        `Parsing RA. Failed to map event with id=${event.id} with error: ${error}`
                    )
                    return null
                }
            })
            .filter<IMappedEvent>((event): event is IMappedEvent => !!event)

        if (mappedItems.length) {
            // Additional processors
            websiteServiceUtils.unifyCostAdditionalProcessor(mappedItems)
            // TODO: Pay attention websiteServiceUtils.addMissingTagsAdditionalProcessor should not be called for RA
            // websiteServiceUtils.addMissingTagsAdditionalProcessor(mappedItems)

            const eventRecordBodies = websiteServiceUtils.getEventRecordBodies(mappedItems)

            // It is required to call Utils.convertMappedEventToTelegramMessage over events before saving events to DB, because it attaches messageBuild for every item
            const messageQueueRecords: IMessageQueueRecord[] = []
            for (const eventRecordBody of eventRecordBodies) {
                if (
                    (SEND_ALL_PARSED_EVENTS_FOR_VALIDATION &&
                        eventRecordBody.status === EVENT_STATUS.READY) ||
                    (SEND_PARSED_EVENTS_TO_TELEGRAM &&
                        eventRecordBody.status === EVENT_STATUS.VALIDATION)
                ) {
                    messageQueueRecords.push({
                        message: Utils.convertMappedEventToTelegramMessage(eventRecordBody),
                        mappedEvent: eventRecordBody.event,
                        status: eventRecordBody.status,
                        duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
                    })
                }
            }

            // Save mapped events to DB
            const mappedEventRecords = await eventsService.addEventsBatch(eventRecordBodies)
            eventsTotal += mappedItems.length

            if (callback) {
                callback(
                    messageQueueRecords.map((messageQueueRecord) => messageQueueRecord.message)
                )
            }

            aiService.addEventsToGenerateTagsQueue(
                mappedEventRecords.filter(
                    (record) =>
                        record.status === EVENT_STATUS.PROCESSING &&
                        record.duplicationStatus === EVENT_DUPLICATION_STATUS.READY
                )
            )

            telegramService.addMessagesToQueue(messageQueueRecords)
            jsonService.setLastDatePickedForWebsite(
                WEBSITES.RA,
                eventListings[eventListings.length - 1].event.datePosted
            )
        }

        return true
    }

    let i = 0
    do {
        logger.info(`Parsing page ${i} for RA, from=${websiteDetails.lastDatePicked}`)
        const startTime = Date.now()
        const canContinue = await query(i + 1)
        const elapsedTime = Date.now() - startTime
        if (!canContinue) {
            logger.warn('Parsing RA: Unexpected loop break')
            break
        }
        if (websiteServiceUtils.getStopParsingRequests().includes(WEBSITES.RA)) {
            logger.info(`Parsing RA. Got stop parsing session request. Exiting loop...`)
            break
        }
        const waitTime = Math.max(1000 - elapsedTime, 0)
        if (lastItemsCount === pageSize && !IS_MOCK && waitTime) {
            logger.info(`Parsing RA. Waiting 1 s before next request...`)
            await Utils.sleep(1000)
        }
        variables.page++
        i++
    } while (
        !IS_MOCK &&
        // @ts-ignore
        (MAX_ITERATION === 0 ? true : i < MAX_ITERATION) &&
        lastItemsCount === pageSize &&
        (websiteDetails.maxEventsPerSession === 0 ||
            eventsTotal < websiteDetails.maxEventsPerSession)
    )

    const parsingSessionReport = `Parsing RA. Session ended. Parsed ${
        eventsTotal + duplicationsTotal + invalidStatusTotal
    } events: ${eventsTotal} new events, ${duplicationsTotal} duplications, ${invalidStatusTotal} invalid status.`

    logger.info(parsingSessionReport)

    if (parsingSession) {
        await parsingSessionsService.updateParsingSessionById(
            parsingSession._id.toHexString(),
            new Date().toISOString(),
            'COMPLETED',
            {
                report: parsingSessionReport,
                eventsParsedCount: eventsTotal
            }
        )
    }
}
