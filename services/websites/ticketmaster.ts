import axios, { Axios, AxiosError, AxiosResponse } from 'axios'
import {
    IS_MAX_EVENTS_PER_SESSION_STRICT,
    IS_MOCK,
    SEND_ALL_PARSED_EVENTS_FOR_VALIDATION,
    SEND_PARSED_EVENTS_TO_TELEGRAM,
    WEBSITES,
    WEBSITES_API
} from '../../utils/constants'
import { IMessageQueueRecord, ITelegramMessage } from '../../utils/interfaces/telegram'
import { Utils } from '../../utils/utils'
import { jsonService } from '../json'
import { eventsService } from '../events'
import { getLogger } from '../../utils/logger'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_STATUS,
    IMappedCost,
    IMappedEvent
} from '../../utils/interfaces/events'
import getSymbolFromCurrency from 'currency-symbol-map'
import { IApiResponse, IEvent, IOfferResponse } from '../../utils/interfaces/websites/ticketmaster'
import { telegramService } from '../telegram'
import { websiteServiceUtils } from './utils'
import { Counters } from '../../utils/interfaces/websites/utils'
import { aiService } from '../ai'
import { parsingSessionsService } from '../parsingSessions'

const logger = getLogger('services/websites/ticketmaster')

const MAX_ITERATION = 0
const MAX_PAGING_DEPTH = 1000

async function parseCostForEvent(
    client: Axios,
    sourceEventId: string,
    allowedRetriesCount: number
): Promise<IMappedCost | null> {
    try {
        const response: AxiosResponse<IOfferResponse> = await client.get(
            `/api/ismds/event/${sourceEventId}/offers`,
            {
                headers: {
                    'TMPS-Correlation-Id': crypto.randomUUID()
                }
            }
        )
        const offers = response.data._embedded?.item

        if (!offers?.length) {
            return null
        }

        let minPrice = offers[0].totalPrice
        let maxPrice = offers[0].totalPrice

        for (const offer of offers) {
            if (offer.totalPrice < minPrice) {
                minPrice = offer.totalPrice
            }
            if (offer.totalPrice > maxPrice) {
                maxPrice = offer.totalPrice
            }
        }

        if (minPrice === maxPrice) {
            return {
                currency: offers[0].currency,
                fixed: minPrice
            }
        }

        return {
            currency: offers[0].currency,
            min: minPrice,
            max: maxPrice
        }
    } catch (error) {
        logger.error(
            `Parsing TICKETMASTER. Failed to fetch cost for event ${sourceEventId}:`,
            (error as AxiosError).status || error
        )
        if (
            allowedRetriesCount > 0 &&
            ((error as AxiosError).status === 403 ||
                (error as AxiosError).toString().includes('getaddrinfo'))
        ) {
            const waitTime = Utils.getRandomIntInRange(240_000, 360_000)
            logger.warn(
                `Parsing TICKETMASTER. Waiting ${(waitTime / 1000).toFixed(
                    2
                )}s to retry to fetch cost for event ${sourceEventId}...`
            )
            await Utils.sleep(waitTime)
            logger.warn(
                `Parsing TICKETMASTER. Retring to fetch cost for event ${sourceEventId}... ${
                    allowedRetriesCount - 1
                } retries left`
            )
            return parseCostForEvent(client, sourceEventId, allowedRetriesCount - 1)
        }
        return null
    }
}
async function parseCost(mappedEvents: IMappedEvent[], headers?: Record<string, string>) {
    const costlessEventsCount = mappedEvents.filter((mappedEvent) => !mappedEvent.cost).length
    if (!costlessEventsCount) {
        return
    }

    logger.info(`Parsing TICKETMASTER. Parsing cost for ${costlessEventsCount} costless events...`)

    const client = axios.create({
        baseURL: 'https://services.ticketmaster.com',
        headers: {
            Referer: `${WEBSITES.TICKETMASTER}/`,
            'User-Agent':
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            'TMPS-Correlation-Id': '8a513dc1-b782-4630-813e-79c646557e7f',
            ...(headers || {})
        },
        params: {
            apikey: 'b462oi7fic6pehcdkzony5bxhe',
            apisecret: 'pquzpfrfz7zd2ylvtz3w5dtyse'
        },
        responseType: 'json'
    })

    let i = 0
    for (const event of mappedEvents) {
        if (event.cost) {
            continue
        }

        if ((i + 1) % 10 === 0) {
            logger.info(
                `Parsing TICKETMASTER. Parsed cost for ${i + 1}/${costlessEventsCount} costless events`
            )
        }

        const url = event.eventUrl || event.ticketsUrl

        if (
            (url && !url.startsWith(WEBSITES.TICKETMASTER)) ||
            !url ||
            (url.startsWith(WEBSITES.TICKETMASTER) && event.onsale === false)
        ) {
            continue
        }

        const splitted = url.split('/')
        const urlEventId = splitted[splitted.length - 1]
        if (!urlEventId) {
            continue
        }

        // TODO: Implement rate limiting for 40 events per 1 minute?
        const cost = await parseCostForEvent(client, urlEventId, 5)

        if (cost) {
            event.cost = cost
        }
        if (mappedEvents.indexOf(event) !== mappedEvents.length - 1) {
            const waitTime = Utils.getRandomIntInRange(60_000, 120_000)
            logger.debug(
                `Parsing TICKETMASTER. Waiting ${(waitTime / 1000).toFixed(2)}s before next request...`
            )
            await Utils.sleep(waitTime)
        }
        i++
    }

    logger.info(`Parsed cost for ${costlessEventsCount} events`)
}

function mapEvent(event: IEvent): IMappedEvent {
    const categories = event.classifications?.length
        ? [
              event.classifications[0].segment?.name,
              event.classifications[0].genre?.name,
              event.classifications[0].subGenre?.name
          ].filter((category) => category && category !== 'Undefined')
        : []
    const types = event.classifications?.length
        ? [event.classifications[0].type?.name, event.classifications[0].subType?.name].filter(
              (type) => type && type !== 'Undefined'
          )
        : []

    const priceRanges = event.priceRanges?.length
        ? event.priceRanges
              .map((priceRange) => {
                  if (!priceRange.min) {
                      return null
                  }
                  const currencySymbol =
                      priceRange.min === 0 && !('max' in priceRange)
                          ? ''
                          : getSymbolFromCurrency(priceRange.currency)
                  const minPrice = `${currencySymbol}${priceRange.min}`
                  const maxPrice = priceRange.max
                      ? `-${currencySymbol}${priceRange.max}`
                      : priceRange.min > 0
                        ? '+'
                        : ''
                  const result = `${minPrice}${maxPrice}`
                  const splitted = result.split('-')

                  return splitted.length > 1 && splitted[0] === splitted[1] ? minPrice : result
              })
              .filter((price) => !!price)
        : null
    const cost = priceRanges?.length ? priceRanges.join(', ') : null

    const addressComponents = event._embedded.venues
        ? Utils.getNormalizedAddressComponents(
              event._embedded.venues[0].city.name,
              event._embedded.venues[0].country.countryCode
          )
        : null

    return {
        websiteBaseUrl: WEBSITES.TICKETMASTER,
        sourceEventId: event.id,
        datePosted: null,
        title: event.name,
        startDate: Utils.normalizeDate(event.dates.start.dateTime),
        endDate: event.dates.end?.dateTime || null,
        category: categories.length
            ? `${Array.from(new Set(categories)).join(' - ')}${
                  types.length ? ` (${Array.from(new Set(types)).join(', ')})` : ''
              }`
            : null,
        ...Utils.getAllTagFields([...categories, ...types], event.name),
        venue: event._embedded.venues
            ? {
                  title: event._embedded.venues[0].name,
                  venueUrl: event._embedded.venues[0].url || null,
                  city: addressComponents!.city,
                  country: addressComponents!.country,
                  address: event._embedded.venues[0].address
                      ? `${event._embedded.venues[0].address.line1}, ${event._embedded.venues[0].city.name}, ${event._embedded.venues[0].state.stateCode}, ${event._embedded.venues[0].country.countryCode}, ${event._embedded.venues[0].postalCode}`
                      : null,
                  id: event._embedded.venues[0].id || null
              }
            : null,
        minAge: event.ageRestrictions?.legalAgeEnforced ? 18 : null,
        lineup:
            event._embedded.attractions?.map((attraction) => ({
                name: attraction.name,
                url: attraction.url
            })) || null,
        artists:
            event._embedded.attractions?.map((attraction) => ({
                id: attraction.id,
                name: attraction.name,
                artistUrl: attraction.url,
                urlSafeName: null
            })) || [],
        eventUrl: event.url || null,
        cost,
        onsale:
            event.dates.status?.code === 'onsale'
                ? true
                : event.dates.status?.code === 'offsale'
                  ? false
                  : null,
        ticketsUrl:
            event.sales && new Date(event.sales.public.startDateTime) <= new Date()
                ? event.url || null
                : null,
        imageUrl: event.images?.length
            ? (
                  event.images.find((image) => image.width >= 600 && image.height >= 600) ||
                  event.images.reduce((maxImage, image) =>
                      image.width * image.height > maxImage.width * maxImage.height
                          ? image
                          : maxImage
                  )
              ).url
            : null
    }
}

export async function parseTICKETMASTER(callback?: (messages: ITelegramMessage[]) => void) {
    const apiKeys = WEBSITES_API[WEBSITES.TICKETMASTER].apiKeys

    if (!apiKeys?.length) {
        logger.error('Failed to parse TICKETMASTER. No API keys!')
        return
    }
    let currentApiKey = apiKeys[0]

    let rateLimitAvailable = 0

    const counters: Counters = {
        eventsTotal: 0,
        duplicationsTotal: 0,
        spamTotal: 0,
        invalidStatusTotal: 0,
        missingUrlTotal: 0,
        missingDateTotal: 0,
        skippedByFilters: 0
    }

    const eventsByUrlsAndDates: Record<string, Record<string, string>> = {}

    const apiBaseUrl = WEBSITES_API[WEBSITES.TICKETMASTER].apiBaseUrl

    const client = axios.create({
        baseURL: apiBaseUrl,
        responseType: 'json'
    })

    const websiteDetails = jsonService.getWebsiteDetails(WEBSITES.TICKETMASTER)

    if (
        !websiteServiceUtils.validateHeaders(['c-tmpt'], {
            logger,
            websiteLabel: 'TICKETMASTER',
            websiteDetails
        })
    ) {
        return
    }

    let lastPageEventDate: string | null = null

    const from = new Date().toISOString()
    const toDate = new Date(from)
    toDate.setFullYear(toDate.getFullYear() + 3)
    const to = toDate.toISOString()

    const dateParams = {
        startDateTime: Utils.removeMillisFromISOStr(from),
        // endDateTime: Utils.removeMillisFromISOStr(to),
        region: 200,
        sort: 'date,asc',
        // Include To Be Announced
        includeTBA: 'yes'
    }
    let page = 0
    let totalPages = 0
    const pageSize = WEBSITES_API[WEBSITES.TICKETMASTER].pageSize
    const areaParams = {
        city: 'Los Angeles'
    }

    const switchApiKey = () => {
        const currentApiKeyIndex = apiKeys.indexOf(currentApiKey)
        if (currentApiKeyIndex === apiKeys.length - 1) {
            logger.warn(
                'Parsing TICKETMASTER. It was last API key to use. Parsing session stopped.'
            )
            return
        }

        logger.warn(
            `Parsing TICKETMASTER. Switching to ${currentApiKeyIndex + 2}/${apiKeys.length} API key`
        )
        currentApiKey = apiKeys[currentApiKeyIndex + 1]

        return true
    }

    const parsingSession = await parsingSessionsService.addParsingSession(WEBSITES.TICKETMASTER)

    const query = async (page: number): Promise<boolean | undefined> => {
        const eventIdsObj: { [id: string]: true } = {}

        let response: AxiosResponse

        try {
            response = IS_MOCK
                ? ({
                      data: jsonService.getMockedResponse(WEBSITES.TICKETMASTER),
                      headers: {}
                  } as any)
                : await client.get('/discovery/v2/events', {
                      params: {
                          apikey: currentApiKey,
                          page,
                          ...areaParams,
                          ...dateParams,
                          size: pageSize
                      }
                  })

            if (response.status === 429) {
                throw new Error(`Failed TICKETMASTER API request with 429 status code`)
            }
        } catch (error) {
            logger.error(error)
            // Switch API key in case of error to handle a case when per day rate limit reached
            if (!switchApiKey()) {
                return
            }
            logger.warn('Parsing TICKETMASTER. Retrying the query...')
            return await query(page)
        }

        // Handle daily rate limit
        if (response.headers['rate-limit-available']) {
            try {
                rateLimitAvailable = parseInt(response.headers['rate-limit-available'])
                const rateLimitReset = response.headers['rate-limit-reset']
                    ? parseInt(response.headers['rate-limit-reset'])
                    : 0

                if (rateLimitAvailable < 100 || rateLimitAvailable % 100 === 0) {
                    logger.info(
                        `Parsing TICKETMASTER. Rate limit available is ${rateLimitAvailable}${
                            rateLimitReset
                                ? `. Reset on ${new Date(rateLimitReset).toISOString()}`
                                : ''
                        }`
                    )
                }
            } catch {
                logger.error('Failed to parse Rate Limit headers as numbers')
            }
        }

        const apiResponse: IApiResponse = response.data

        totalPages = apiResponse.page.totalPages

        const rawEvents = apiResponse?._embedded?.events

        // Validate events
        let events = rawEvents
            ? await websiteServiceUtils.validateEvents(
                  rawEvents,
                  {
                      getEventTitle: (event) => event.name || '',
                      getEventUrl: (event) => event.url || null,
                      getVenueCityName: (event) =>
                          (event._embedded.venues?.length && event._embedded.venues[0].city.name) ||
                          null,
                      getEventStartDate: (event) => event.dates.start.dateTime
                  },
                  {
                      counters,
                      logger,
                      websiteLabel: 'TICKETMASTER',
                      eventsByUrlsAndDates
                  }
              )
            : null

        if (!events) {
            if (apiResponse.page.number >= apiResponse.page.totalPages) {
                logger.warn('Parsing TICKETMASTER. Last page reached. Exiting loop.')
                return true
            } else {
                logger.warn(
                    'Parsing TICKETMASTER. Response does not contain "_embedded.events". Exiting loop.'
                )
                logger.warn(
                    `Parsing TICKETMASTER. apiResponse.page = ${JSON.stringify(apiResponse.page)}`
                )
                return false
            }
        }

        const sourceEventIdsToCheck: string[] = events.map((event) => event.id)

        // Skip event duplications by website and source event ID
        const storedMappedEvents = await eventsService.getEventsByWebsiteAndId(
            WEBSITES.TICKETMASTER,
            sourceEventIdsToCheck
        )
        storedMappedEvents.forEach(
            (mappedEvent) => (eventIdsObj[mappedEvent.event.sourceEventId] = true)
        )

        logger.info(
            `Parsing TICKETMASTER. Got ${apiResponse._embedded?.events.length} events including ${
                sourceEventIdsToCheck.length - storedMappedEvents.length
            } new events, ${storedMappedEvents.length} duplications, page=${page}`
        )
        counters.duplicationsTotal += storedMappedEvents.length

        events = events.filter((event) => !eventIdsObj[event.id])

        // Skip extra events to fit "maxEventsPerSession" if IS_MAX_EVENTS_PER_SESSION_STRICT is enabled
        if (
            IS_MAX_EVENTS_PER_SESSION_STRICT &&
            websiteDetails.maxEventsPerSession &&
            counters.eventsTotal + events.length > websiteDetails.maxEventsPerSession
        ) {
            const availableEventsToPickCount =
                websiteDetails.maxEventsPerSession - counters.eventsTotal
            const eventsToSkipCount = events.length - availableEventsToPickCount
            events = events.slice(0, availableEventsToPickCount)

            logger.debug(
                `Parsing TICKETMASTER. Skipped ${eventsToSkipCount} events to fit maxEventsPerSession=${websiteDetails.maxEventsPerSession}.`
            )
        }

        const eventsToPickDate = rawEvents
        if (eventsToPickDate?.length) {
            const date = eventsToPickDate[eventsToPickDate.length - 1].dates.start.dateTime
            if (date && (!lastPageEventDate || new Date(date) > new Date(lastPageEventDate))) {
                lastPageEventDate = date
            }
        }

        const mappedItems: IMappedEvent[] = events
            .map<IMappedEvent | null>((event) => {
                try {
                    return mapEvent(event)
                } catch (error) {
                    logger.error(
                        `Parsing TICKETMASTER. Failed to map event with id=${event.id} with error: ${error}`
                    )
                    return null
                }
            })
            .filter<IMappedEvent>((event): event is IMappedEvent => !!event)

        if (mappedItems.length) {
            const chunks = Utils.chunkArray(mappedItems, 4)

            logger.info(
                `Parsing TICKETMASTER. Prepared ${chunks.length} chunks from ${mappedItems.length} mapped items`
            )

            for (const chunk of chunks) {
                logger.info(
                    `Parsing TICKETMASTER. Processing mapped items chunk ${chunks.indexOf(chunk) + 1}/${chunks.length}`
                )

                // Additional processors
                await parseCost(chunk, websiteDetails.headers)
                websiteServiceUtils.unifyCostAdditionalProcessor(chunk)
                websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)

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
                counters.eventsTotal += chunk.length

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
                    WEBSITES.TICKETMASTER,
                    chunk[chunk.length - 1].startDate
                )
            }
        }

        // Stop parsing session if rate limit reached and no more API keys left
        if (
            response.headers['Rate-Limit-Available'] &&
            rateLimitAvailable === 0 &&
            !switchApiKey()
        ) {
            return
        }

        return true
    }

    let i = 0
    do {
        if (MAX_PAGING_DEPTH && lastPageEventDate && page * pageSize >= MAX_PAGING_DEPTH) {
            page = 0
            dateParams.startDateTime = Utils.removeMillisFromISOStr(lastPageEventDate)
            logger.info(
                'Parsing TICKETMASTER. Query page and start date are reset to prevent max paging depth exceeding.'
            )
        }
        logger.info(`Parsing page ${page} for TICKETMASTER, from=${dateParams.startDateTime}`)
        const startTime = Date.now()
        const canContinue = await query(page)
        const elapsedTime = Date.now() - startTime
        if (!canContinue) {
            logger.warn('Parsing TICKETMASTER: Unexpected loop break')
            break
        }
        if (websiteServiceUtils.getStopParsingRequests().includes(WEBSITES.TICKETMASTER)) {
            logger.info(`Parsing TICKETMASTER. Got stop parsing session request. Exiting loop...`)
            break
        }
        const waitTime = Math.max(200 - elapsedTime, 0)
        if ((totalPages === 0 || page <= totalPages) && !IS_MOCK && waitTime) {
            logger.info(`Parsing TICKETMASTER. Waiting ${waitTime} ms before next request...`)
            await Utils.sleep(waitTime)
        }
        page++
        i++
    } while (
        !IS_MOCK &&
        // @ts-ignore
        (MAX_ITERATION === 0 ? true : i < MAX_ITERATION) &&
        (totalPages === 0 || page <= totalPages) &&
        (websiteDetails.maxEventsPerSession === 0 ||
            counters.eventsTotal < websiteDetails.maxEventsPerSession) &&
        rateLimitAvailable > 0
    )

    const conditionalVariables = {
        maxEventsPerSession: websiteDetails.maxEventsPerSession,
        rateLimitAvailable,
        eventsTotal: counters.eventsTotal,
        totalPages,
        MAX_ITERATION
    }

    const parsingSessionReport = `Parsing TICKETMASTER. Session ended. Parsed ${
        counters.eventsTotal +
        counters.duplicationsTotal +
        counters.spamTotal +
        counters.invalidStatusTotal +
        counters.missingUrlTotal +
        counters.missingDateTotal +
        counters.skippedByFilters
    } events: ${counters.eventsTotal} new events, ${counters.duplicationsTotal} duplications, ${
        counters.spamTotal
    } spam, ${counters.invalidStatusTotal} invalid status, ${
        counters.missingUrlTotal
    } missing URL, ${counters.missingDateTotal} missing start date, ${
        counters.skippedByFilters
    } filtered out.\nSession ended under with conditional variables:\n${JSON.stringify(conditionalVariables)}`

    logger.info(parsingSessionReport)

    if (parsingSession) {
        await parsingSessionsService.updateParsingSessionById(
            parsingSession._id.toHexString(),
            new Date().toISOString(),
            'COMPLETED',
            {
                report: parsingSessionReport,
                eventsParsedCount: counters.eventsTotal
            }
        )
    }
}
