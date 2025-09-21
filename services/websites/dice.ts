import axios, { Axios } from 'axios'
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
import { Utils } from '../../utils/utils'
import {
    IEventsResponse,
    ILineupResponse,
    IRequestParams as IRequestBody,
    IEvent
} from '../../utils/interfaces/websites/dice'
import { jsonService } from '../json'
import getSymbolFromCurrency from 'currency-symbol-map'
import { getLogger } from '../../utils/logger'
import { eventsService } from '../events'
import { telegramService } from '../telegram'
import { websiteServiceUtils } from './utils'
import { aiService } from '../ai'
import { parsingSessionsService } from '../parsingSessions'

const logger = getLogger('services/websites/dice')

const MAX_ITERATION = 0

async function parseLineupForEvent(client: Axios, sourceEventId: string): Promise<string | null> {
    const apiResponse: ILineupResponse = (await client.get(`/events/${sourceEventId}/lineup`)).data

    const lineup = apiResponse.lineup
        .map((item) => {
            if (item.type === 'artist') {
                const artistUrl = `${WEBSITES.DICE}/artist/${item.perm_name}`
                const artist = `[${item.name}](${artistUrl})`

                if (item.performing_time) {
                    return `${artist} - ${Utils.formatTime(item.performing_time) || ''}`
                }

                return artist
            } else if (item.type === 'section_header') {
                return item.title
            }
            return null
        })
        .filter((item) => item)
        .join('\n')

    return lineup.length ? lineup : null
}
async function parseLineup(client: Axios, mappedEvents: IMappedEvent[]) {
    logger.info(`Parsing lineup for ${mappedEvents.length} events...`)

    let i = 0
    for (const event of mappedEvents) {
        if ((i + 1) % 10 === 0) {
            logger.info(`Parsed lineup for ${i + 1}/${mappedEvents.length} events`)
        }
        const lineup = await parseLineupForEvent(client, event.sourceEventId)
        if (lineup) {
            event.lineup = lineup
        }
        if (i !== mappedEvents.length - 1) {
            await Utils.sleep(200)
        }
        i++
    }

    logger.info(`Parsed lineup for ${mappedEvents.length} events`)
}

export async function parseDICE(callback?: (messages: ITelegramMessage[]) => void) {
    let eventsTotal = 0
    let duplicationsTotal = 0
    let invalidStatusTotal = 0

    const apiBaseUrl = WEBSITES_API[WEBSITES.DICE].apiBaseUrl

    const client = axios.create({
        baseURL: apiBaseUrl,
        headers: {
            Accept: 'application/json',
            'Accept-Language': 'en',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'Content-Type': 'application/json',
            Origin: apiBaseUrl,
            Pragma: 'no-cache',
            Referer: `${apiBaseUrl}/`,
            'User-Agent':
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            'X-Api-Timestamp': '2024-03-25',
            'X-Client-Timezone': 'America/Los_Angeles'
        },
        responseType: 'json'
    })

    const websiteDetails = jsonService.getWebsiteDetails(WEBSITES.DICE)

    const from = Utils.formatDateShort(new Date().toISOString())
    const toDate = new Date(from)
    toDate.setFullYear(toDate.getFullYear() + 3)
    const to = Utils.formatDateShort(toDate.toISOString())

    const dateParams = {
        from,
        to,
        tz: 'America/Los_Angeles'
    }
    const pageSize = WEBSITES_API[WEBSITES.DICE].pageSize
    // Los Angeles
    const areaParams = {
        lat: 34.055439,
        lng: -118.345849
    }

    let nextPageCursor: string | null = null

    const parsingSession = await parsingSessionsService.addParsingSession(WEBSITES.DICE)

    const query = async (cursor?: string | null) => {
        const eventIdsObj: { [id: string]: true } = {}

        const body: IRequestBody = {
            count: pageSize,
            dates: dateParams,
            ...areaParams
        }

        if (cursor) {
            body.cursor = cursor
        }

        const apiResponse: IEventsResponse = IS_MOCK
            ? jsonService.getMockedResponse(WEBSITES.DICE)
            : (await client.post('/unified_search', body)).data

        const sourceEventIdsToCheck: string[] = []
        apiResponse.sections.forEach((section) => {
            if (!section.events) {
                return
            }

            sourceEventIdsToCheck.push(...section.events.map((event) => event.id))
        })

        // Skip event duplications
        const storedMappedEvents = await eventsService.getEventsByWebsiteAndId(
            WEBSITES.DICE,
            sourceEventIdsToCheck
        )
        storedMappedEvents.forEach(
            (mappedEvent) => (eventIdsObj[mappedEvent.event.sourceEventId] = true)
        )
        logger.info(
            `Parsing DICE. Got ${
                sourceEventIdsToCheck.length - storedMappedEvents.length
            } new events, ${storedMappedEvents.length} duplications, cursor=${cursor}`
        )
        duplicationsTotal += storedMappedEvents.length

        let events: IEvent[] = []

        apiResponse.sections.forEach((section) => {
            if (!section.events) {
                return
            }

            section.events.forEach((event) => {
                if (eventIdsObj[event.id]) {
                    return
                }
                const isValidEventStatus = Utils.isValidEventStatus(event)
                if (!isValidEventStatus) {
                    invalidStatusTotal++
                    return
                }
                // TODO: Check if getVenueCityName required here

                events.push(event)
            })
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
                `Parsing DICE. Skipped ${eventsToSkipCount} events to fit maxEventsPerSession=${websiteDetails.maxEventsPerSession}.`
            )
        }

        const mappedItems: IMappedEvent[] = events
            .map<IMappedEvent | null>((event) => {
                try {
                    const { city, country } = Utils.getNormalizedAddressComponents(
                        CITIES.LOS_ANGELES,
                        COUNTRIES.USA
                    )

                    const tags =
                        Array.isArray(event.tags_types) && event.tags_types.length
                            ? event.tags_types.map((tags_type) => tags_type.value.split(':')).flat()
                            : null

                    const mappedEvent: IMappedEvent = {
                        websiteBaseUrl: WEBSITES.DICE,
                        sourceEventId: event.id,
                        datePosted: new Date(event.dates.announcement_date).toISOString(),
                        title: event.name,
                        startDate: new Date(event.dates.event_start_date).toISOString(),
                        endDate: new Date(event.dates.event_end_date).toISOString(),
                        category:
                            Array.isArray(event.tags_types) && event.tags_types.length
                                ? event.tags_types
                                      .map((tags_type) => {
                                          {
                                              const category = tags_type.value.split(':')[0]
                                              return `${
                                                  category[0].toUpperCase() + category.slice(1)
                                              } - ${tags_type.title}`
                                          }
                                      })
                                      .join(', ')
                                : event.event_tag,
                        ...Utils.getAllTagFields(tags, event.name),
                        venue: {
                            title: event.venues[0].name,
                            venueUrl: `${WEBSITES.DICE}/venue/${event.venues[0].perm_name}`,
                            city,
                            country,
                            address: event.venues[0].address,
                            id: event.venues[0].id
                        },
                        minAge: event.about.highlights
                            .find((highlight) => highlight.type === 'age_restriction')
                            ?.title.match(/\d+(?=\+)/)?.[0]
                            ? parseInt(
                                  event.about.highlights
                                      .find((highlight) => highlight.type === 'age_restriction')
                                      ?.title.match(/\d+(?=\+)/)?.[0]!
                              )
                            : null,
                        lineup: event.summary_lineup.top_artists?.length
                            ? event.summary_lineup.top_artists
                                  .map((artist) => artist.name)
                                  .join('\n')
                            : null,
                        artists: event.summary_lineup.top_artists.map((artist) => ({
                            id: artist.artist_id,
                            name: artist.name,
                            artistUrl: null,
                            urlSafeName: null
                        })),
                        eventUrl: `${WEBSITES.DICE}/event/${event.perm_name}`,
                        cost: event.price
                            ? event.price.amount !== null
                                ? `${
                                      event.price.amount === 0
                                          ? ''
                                          : getSymbolFromCurrency(event.price.currency)
                                  }${event.price.amount / 100}`
                                : event.price.amount_from !== null
                                  ? `${getSymbolFromCurrency(event.price.currency)}${event.price.amount_from / 100}+`
                                  : null
                            : null,
                        ticketsUrl: null,
                        imageUrl: event.images.square
                    }
                    eventIdsObj[mappedEvent.sourceEventId] = true
                    return mappedEvent
                } catch (error) {
                    logger.error(
                        `Parsing DICE. Failed to map event with id=${event.id} with error: ${error}`
                    )
                    return null
                }
            })
            .filter<IMappedEvent>((event): event is IMappedEvent => !!event)

        if (mappedItems.length) {
            const chunks = Utils.chunkArray(mappedItems, 20)

            logger.info(
                `Parsing DICE. Prepared ${chunks.length} chunks from ${mappedItems.length} mapped items`
            )

            for (const chunk of chunks) {
                logger.info(
                    `Parsing DICE. Processing mapped items chunk ${chunks.indexOf(chunk) + 1}/${chunks.length}`
                )

                // Additional processors
                await parseLineup(client, chunk)
                websiteServiceUtils.unifyCostAdditionalProcessor(chunk)
                // TODO: Pay attention websiteServiceUtils.addMissingTagsAdditionalProcessor should not be called for DICE
                // websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)

                const eventRecordBodies = websiteServiceUtils.getEventRecordBodies(chunk)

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
                eventsTotal += chunk.length

                if (callback) {
                    callback(
                        messageQueueRecords.map((messageQueueRecord) => messageQueueRecord.message)
                    )
                }

                aiService.addEventsToGenerateTagsQueue(
                    mappedEventRecords.filter(
                        (eventRecord) =>
                            eventRecord.status === EVENT_STATUS.PROCESSING &&
                            eventRecord.duplicationStatus === EVENT_DUPLICATION_STATUS.READY
                    )
                )

                telegramService.addMessagesToQueue(messageQueueRecords)

                jsonService.setLastDatePickedForWebsite(
                    WEBSITES.DICE,
                    chunk[chunk.length - 1].startDate
                )
            }
        }

        return apiResponse.next_page_cursor
    }

    let i = 0
    do {
        logger.info(`Parsing page ${i + 1} for DICE, from=${dateParams.from}`)
        const startTime = Date.now()
        nextPageCursor = await query(nextPageCursor)

        if (websiteServiceUtils.getStopParsingRequests().includes(WEBSITES.DICE)) {
            logger.info(`Parsing DICE. Got stop parsing session request. Exiting loop...`)
            break
        }

        const elapsedTime = Date.now() - startTime
        const waitTime = Math.max(1000 - elapsedTime, 0)
        if (nextPageCursor && !IS_MOCK && waitTime) {
            logger.info(`Parsing DICE. Waiting 1 s before next request...`)
            await Utils.sleep(1000)
        }
        i++
    } while (
        !IS_MOCK &&
        // @ts-ignore
        (MAX_ITERATION === 0 ? true : i < MAX_ITERATION) &&
        nextPageCursor !== null &&
        (websiteDetails.maxEventsPerSession === 0 ||
            eventsTotal < websiteDetails.maxEventsPerSession)
    )

    const parsingSessionReport = `Parsing DICE. Session ended. Parsed ${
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
