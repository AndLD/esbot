import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedCost,
    IMappedEvent,
    IMappedEventRecord,
    IMappedEventRecordBody,
    VALIDATION_REASON
} from '../../utils/interfaces/events'
import {
    BLACKLIST_KEYWORDS,
    cert,
    CITIES,
    COUNTIES,
    IS_MAX_EVENTS_PER_SESSION_STRICT,
    IS_MOCK,
    SET_VALIDATION_STATUS_TO_ALL_PARSED_EVENTS,
    SPORT_USA_BASEBALL_TEAM_NAMES,
    SPORT_USA_BASEBALL_TEAM_NAMES_WITHOUT_CITIES,
    WEBSITES,
    WEBSITES_API
} from '../../utils/constants'
import {
    FORCE_EVENTS_WITH_QUESTIONABLE_TAGS_TO_AI_TAGS_GENERATION,
    QUESTIONABLE_TAGS_TO_VALIDATE
} from '../../utils/utils'
import { ALL_NOT_USED_TAGS, CATEGORIES, Utils } from '../../utils/utils'
import { telegramService } from '../telegram'
import { jsonService } from '../json'
import { ITelegramMessage } from '../../utils/interfaces/telegram'
import { eventsService } from '../events'
import { QueryContext } from '../../utils/interfaces/websites/utils'
import { getLogger } from '../../utils/logger'
import { AxiosError, AxiosResponse } from 'axios'
import { aiQueueService } from '../ai/aiQueue'
import { ObjectId } from 'mongodb'
import { parsingSessionsService } from '../parsingSessions'
import { Logger } from 'log4js'

type WithId<T = unknown> = T & { id: string }
const wrapGetEventId =
    <T>(getEventId?: (event: T) => string) =>
    (event: T) =>
        getEventId ? getEventId(event) : (event as T & WithId).id

type Mappings<ResponseType, EventType> = {
    getTotalPages?: (apiResponse: ResponseType) => number | null | undefined
    getCurrentPage?: (apiResponse: ResponseType) => number | null | undefined
    getRawEvents: (apiResponse: ResponseType) => EventType[] | null | undefined
    getEventId?: (event: EventType) => string
    getEventTitle: (event: EventType) => string
    getEventUrl: (event: EventType) => string | null | undefined
    getEventUrlRegex?: (event: EventType) => string | null | undefined
    getEventAnnouncedDate?: (event: EventType) => string | null | undefined
    getEventStartDate: (event: EventType) => string | null | undefined
    getEventImageUrl?: (event: EventType) => string | null | undefined
    getVenueCityName?: (event: EventType) => string | null | undefined
    mapEvent: (event: EventType) => IMappedEvent

    getParamsStartDate: () => string
    setParamsStartDate: (params: any) => void
}

type ProcessMappedEventsOptions = {
    chunkSize?: number
    delayRangeBetweenChunks?: [number, number]
}

type GetQueryOptions = {
    delay?: number | [number, number]
}

const stopParsingRequests: WEBSITES[] = []

function getStopParsingRequests() {
    return stopParsingRequests
}
function addStopParsingRequest(websiteBaseUrl: WEBSITES) {
    if (!stopParsingRequests.includes(websiteBaseUrl)) {
        stopParsingRequests.push(websiteBaseUrl)
    }
}
function addStopAllParsingRequests(exceptions: WEBSITES[] = []) {
    for (const website of Object.values(WEBSITES)) {
        if (!exceptions.includes(website) && !stopParsingRequests.includes(website)) {
            stopParsingRequests.push(website)
        }
    }
}
function removeStopParsingRequest(websiteBaseUrl: WEBSITES) {
    const index = stopParsingRequests.indexOf(websiteBaseUrl)
    if (index > -1) {
        stopParsingRequests.splice(index, 1)
    }
}

function isStopRequested(context: { websiteLabel: keyof typeof WEBSITES }): boolean {
    return stopParsingRequests.includes(WEBSITES[context.websiteLabel])
}

function validateCookies<T extends Record<string, any>>(
    cookieKeys: (keyof T)[],
    context: Pick<QueryContext, 'websiteLabel' | 'logger' | 'websiteDetails'>
) {
    const cookies = context.websiteDetails.cookies
        ? Utils.parseCookies<T>(context.websiteDetails.cookies)
        : null
    if (!cookies || cookieKeys.find((key) => !cookies[key])) {
        context.logger.error(`Parsing ${context.websiteLabel}. Missing required cookies.`)
        return false
    }

    return true
}

function validateHeaders<T extends Record<string, string>>(
    headerKeys: (keyof T)[],
    context: Pick<QueryContext, 'websiteLabel' | 'logger' | 'websiteDetails'>
) {
    const headers = context.websiteDetails.headers as T
    if (!headers || headerKeys.find((key) => !headers[key])) {
        context.logger.error(`Parsing ${context.websiteLabel}. Missing required headers.`)
        return false
    }

    return true
}

async function validateEvents<T>(
    events: T[],
    mappings: Pick<
        Mappings<any, T>,
        | 'getEventId'
        | 'getEventTitle'
        | 'getEventUrl'
        | 'getEventUrlRegex'
        | 'getVenueCityName'
        | 'getEventStartDate'
        | 'getEventImageUrl'
    >,
    context: Pick<QueryContext, 'eventsByUrlsAndDates' | 'counters' | 'websiteLabel' | 'logger'>,
    additionalFilters?: ((event: T) => boolean)[]
): Promise<T[]> {
    const { eventsByUrlsAndDates, counters, websiteLabel, logger } = context

    const _getEventId = wrapGetEventId(mappings.getEventId)

    const additionalEventIdsToCheckByUrlAndDate: Record<string, true> = {}

    const filtered = await Utils.filterAsync(events, async (event) => {
        const isValidEventStatus = Utils.isValidEventStatus(event)
        if (!isValidEventStatus) {
            counters.invalidStatusTotal++
            return false
        }

        const filters = [
            (event: T) => {
                if (!mappings.getVenueCityName) {
                    return true
                }

                const city = mappings.getVenueCityName(event)
                return city ? COUNTIES[CITIES.LOS_ANGELES].includes(city) : true
            },
            (event: T) => {
                const startDate = mappings.getEventStartDate(event)
                if (!startDate) {
                    return false
                }

                const now = new Date()
                const eventDate = new Date(startDate)

                return eventDate >= now
            },
            (event: T) => {
                if (!mappings.getEventImageUrl) {
                    return true
                }

                const imageUrl = mappings.getEventImageUrl(event)
                return !!imageUrl
            },
            (event: T) => {
                const title = Utils.escapeText(mappings.getEventTitle(event) || '').toLowerCase()

                for (const keyword of BLACKLIST_KEYWORDS) {
                    if (title.includes(keyword)) {
                        return false
                    }
                }

                return true
            },
            ...(additionalFilters || [])
        ]
        if (filters.find((filter) => filter(event) === false)) {
            counters.skippedByFilters++
            return false
        }

        const eventUrl = mappings.getEventUrl(event)
        const eventUrlKey =
            (mappings.getEventUrlRegex && mappings.getEventUrlRegex(event)) || eventUrl
        const eventUrlArgumentKey = mappings.getEventUrlRegex ? 'eventUrlRegex' : 'eventUrl'

        if (eventUrlKey) {
            const localStartDate = mappings.getEventStartDate(event)
                ? Utils.formatDateShort(mappings.getEventStartDate(event)!)
                : null

            if (!localStartDate) {
                counters.missingDateTotal++
                return false
            }

            if (eventsByUrlsAndDates[eventUrlKey]) {
                if (eventsByUrlsAndDates[eventUrlKey][localStartDate]) {
                    websiteServiceUtils.incrementSpamCounter(context)
                    return false
                } else {
                    if (Object.keys(eventsByUrlsAndDates[eventUrlKey]).length === 1) {
                        const key = Object.keys(eventsByUrlsAndDates[eventUrlKey])[0]
                        additionalEventIdsToCheckByUrlAndDate[
                            eventsByUrlsAndDates[eventUrlKey][key]
                        ] = true
                    }

                    eventsByUrlsAndDates[eventUrlKey][localStartDate] = _getEventId(event)

                    const count = await eventsService.getCountEventsByFilters(
                        WEBSITES[websiteLabel],
                        {
                            [eventUrlArgumentKey]: eventUrlKey,
                            localStartDate
                        }
                    )
                    if (count) {
                        counters.duplicationsTotal++
                        return false
                    }
                }
            } else {
                eventsByUrlsAndDates[eventUrlKey] = {
                    [localStartDate]: _getEventId(event)
                }
            }
        } else {
            counters.missingUrlTotal++
            return false
        }

        return true
    })

    if (Object.keys(additionalEventIdsToCheckByUrlAndDate).length) {
        logger.info(
            `Parsing ${websiteLabel}. Additional duplication check for ${
                Object.keys(additionalEventIdsToCheckByUrlAndDate).length
            } events...`
        )

        return await Utils.filterAsync(filtered, async (event) => {
            if (!additionalEventIdsToCheckByUrlAndDate[_getEventId(event)]) {
                return true
            }

            const eventUrl = mappings.getEventUrl(event)!
            const eventUrlKey =
                (mappings.getEventUrlRegex && mappings.getEventUrlRegex(event)) || eventUrl
            const eventUrlArgumentKey = mappings.getEventUrlRegex ? 'eventUrlRegex' : 'eventUrl'
            const localStartDate = Utils.formatDateShort(mappings.getEventStartDate(event)!)

            const count = await eventsService.getCountEventsByFilters(WEBSITES[websiteLabel], {
                [eventUrlArgumentKey]: eventUrlKey,
                localStartDate
            })
            if (count) {
                counters.duplicationsTotal++
                return false
            }

            return true
        })
    }

    return filtered
}
async function preventEventsDuplications<T>(
    events: T[],
    mappings: Pick<Mappings<any, T>, 'getEventId'>,
    { eventIdsObj, counters, page, websiteLabel, logger }: QueryContext,
    rawEventsTotal: number
): Promise<void> {
    const _getEventId = wrapGetEventId(mappings.getEventId)

    const sourceEventIdsToCheck: string[] = events.map((event) => _getEventId(event))

    // Skip event duplications by website and source event ID
    const storedMappedEvents = await eventsService.getEventsByWebsiteAndId(
        WEBSITES[websiteLabel],
        sourceEventIdsToCheck
    )
    storedMappedEvents.forEach(
        (mappedEvent) => (eventIdsObj[mappedEvent.event.sourceEventId] = true)
    )

    logger.info(
        `Parsing ${websiteLabel}. Got ${rawEventsTotal} events including ${
            sourceEventIdsToCheck.length - storedMappedEvents.length
        } new events, ${storedMappedEvents.length} duplications, page=${page}`
    )
    counters.duplicationsTotal += storedMappedEvents.length
}

function updateLastPageEventDate<T>(
    rawEvents: T[] | undefined,
    getEventStartOrAnnouncedDate: (event: T) => string | null | undefined,
    context: QueryContext
) {
    if (rawEvents?.length) {
        const date = getEventStartOrAnnouncedDate(rawEvents[rawEvents.length - 1])
        if (
            date &&
            (!context.lastPageEventDate || new Date(date) > new Date(context.lastPageEventDate))
        ) {
            context.lastPageEventDate = date
        }
    }
}

function mapEvents<T>(
    events: T[],
    mappings: Pick<Mappings<any, T>, 'getEventId' | 'mapEvent'>,
    { websiteLabel, logger }: QueryContext
): IMappedEvent[] {
    const _getEventId = wrapGetEventId(mappings.getEventId)

    return events
        .map<IMappedEvent | null>((event) => {
            try {
                return mappings.mapEvent(event)
            } catch (error) {
                logger.error(
                    `Parsing ${websiteLabel}. Failed to map event with id=${_getEventId(event)} with error: ${error}`
                )
                return null
            }
        })
        .filter<IMappedEvent>((event): event is IMappedEvent => !!event)
}

async function processMappedEvents(
    mappedItems: IMappedEvent[],
    additionalProcessors: Array<(mappedEvents: IMappedEvent[]) => Promise<void> | void>,
    { counters, websiteLabel, lastPageEventDate, logger }: QueryContext,
    callback?: (messages: ITelegramMessage[]) => void,
    options?: ProcessMappedEventsOptions
) {
    const chunks = Utils.chunkArray(mappedItems, options?.chunkSize || 20)

    logger.debug(
        `Parsing ${websiteLabel}. Prepared ${chunks.length} chunks from ${mappedItems.length} mapped items`
    )

    // TODO: Attach this processor to all earliest websites that do not use websiteServiceUtils
    additionalProcessors.unshift((chunk) => {
        for (const event of chunk) {
            if (event.startDate) {
                event.localStartDate = Utils.formatDateISOToLocal(
                    // TODO: Check if startDate is parsed as UTC for all websites
                    event.startDate,
                    'America/Los_Angeles'
                )
            }
        }
    })
    additionalProcessors.push(unifyCostAdditionalProcessor, addMissingTagsAdditionalProcessor)

    for (const chunk of chunks) {
        logger.debug(
            `Parsing ${websiteLabel}. Processing mapped items chunk ${chunks.indexOf(chunk) + 1}/${
                chunks.length
            }`
        )

        if (additionalProcessors.length) {
            await Promise.all(additionalProcessors.map((fn) => fn(chunk)))
        }

        const eventRecordBodies = websiteServiceUtils.getEventRecordBodies(chunk)

        // Save mapped events to DB
        const mappedEventRecords = await eventsService.addEventsBatch(eventRecordBodies)
        counters.eventsTotal += chunk.length

        // TODO: Need to pass "callback" argument?
        websiteServiceUtils.addEventsToAllQueues(mappedEventRecords)

        jsonService.setLastDatePickedForWebsite(
            WEBSITES[websiteLabel],
            // TODO: Test "lastPageEventDate" here not breaks the flow for different websites
            lastPageEventDate || chunk[chunk.length - 1].startDate
        )

        if (options?.delayRangeBetweenChunks) {
            const delayRange = options.delayRangeBetweenChunks
            const waitTime = Utils.getRandomIntInRange(...delayRange)

            if (waitTime > 10000) {
                logger.debug(
                    `Parsing ${websiteLabel}. Processing mapped events. Waiting ${(
                        waitTime / 1000
                    ).toFixed(2)}s before next chunk processing.`
                )
            }

            await Utils.sleep(waitTime)
        }
    }
}

function getInitialQueryContext(
    websiteLabel: keyof typeof WEBSITES,
    context?: Partial<QueryContext>
): QueryContext {
    const WEBSITE_URL = WEBSITES[websiteLabel]

    const logger = getLogger(`services/websites/${websiteLabel.toLowerCase()}`)

    const proxyUrl = WEBSITES_API[WEBSITE_URL].proxyUrl

    if (proxyUrl && !cert) {
        throw new Error(`Missing "./cert/cert.pem" file to proceed on parsing ${websiteLabel}.`)
    }

    const initialPage =
        context && context.FIRST_PAGE_NUMBER !== undefined ? context.FIRST_PAGE_NUMBER : 1

    return {
        page: initialPage,
        totalPages: 0,
        pageSize: WEBSITES_API[WEBSITE_URL].pageSize,
        MAX_PAGING_DEPTH: 0,
        FIRST_PAGE_NUMBER: initialPage,
        counters: {
            eventsTotal: 0,
            duplicationsTotal: 0,
            spamTotal: 0,
            invalidStatusTotal: 0,
            missingUrlTotal: 0,
            missingDateTotal: 0,
            skippedByFilters: 0
        },
        eventIdsObj: {},
        eventsByUrlsAndDates: {},
        lastPageEventDate: null,
        delay: 500,
        websiteDetails: jsonService.getWebsiteDetails(WEBSITE_URL),
        websiteLabel,
        defaultCurrency: 'USD',
        logger,
        proxyUrl,
        ...(context || {})
    }
}

async function sendQuery<ResponseType>(
    query: () => Promise<Partial<AxiosResponse<ResponseType>>>,
    context: QueryContext,
    attempt = 1
): Promise<false | ResponseType> {
    let response: AxiosResponse<ResponseType>

    const websiteUrl = WEBSITES[context.websiteLabel]

    try {
        response = IS_MOCK
            ? ({
                  data: jsonService.getMockedResponse(websiteUrl),
                  headers: {}
              } as any)
            : await query()
    } catch (error) {
        const is403 = (error as AxiosError).status === 403
        const isSocketHangUp = (error as AxiosError).toString().includes('socket hang up')
        const isAggregateError = (error as AxiosError).toString().includes('AggregateError')

        if (is403) {
            if (attempt < 5) {
                const waitTime = Utils.getRandomIntInRange(
                    ...(context.error403DelayRange || [300_000, 360_000])
                )
                context.logger.error(
                    `Parsing ${context.websiteLabel}. Query failed with 403 error. Waiting ${(
                        waitTime / 1000
                    ).toFixed()}s before retry, attempt ${attempt + 1}...`
                )
                await websiteServiceUtils.interruptibleParsingSleep(waitTime, context)
                if (websiteServiceUtils.isStopRequested(context)) return false
                return await sendQuery(query, context, attempt + 1)
            } else {
                context.logger.error(
                    `Parsing ${context.websiteLabel}. Query failed with 403 error. It was last attempt. Exiting loop...`
                )
                return false
            }
        } else if (isSocketHangUp || isAggregateError) {
            const message = isSocketHangUp ? 'socket hang up' : 'AggregateError'

            if (attempt < 5) {
                const waitTime = Utils.getRandomIntInRange(10_000, 20_000)
                context.logger.error(
                    `Parsing ${context.websiteLabel}. Query failed: ${message}. Waiting ${(
                        waitTime / 1000
                    ).toFixed()}s before retry, attempt ${attempt + 1}...`
                )
                await websiteServiceUtils.interruptibleParsingSleep(waitTime, context)
                if (websiteServiceUtils.isStopRequested(context)) return false
                return await sendQuery(query, context, attempt + 1)
            } else {
                context.logger.error(
                    `Parsing ${context.websiteLabel}. Query failed: ${message}. It was last attempt. Exiting loop...`
                )
                return false
            }
        } else {
            const errorMessage = `Parsing ${context.websiteLabel}. Query failed. Exiting loop... Error: ${error}`

            context.logger.error(errorMessage)

            if (context.parsingSessionId) {
                await parsingSessionsService.updateParsingSessionById(
                    context.parsingSessionId,
                    new Date().toISOString(),
                    'ERROR',
                    {
                        errorMessage,
                        eventsParsedCount: context.counters.eventsTotal
                    }
                )
            }
        }

        return false
    }

    const apiResponse = response.data

    return apiResponse
}

async function processQuery<ResponseType, EventType>(
    apiResponse: ResponseType,
    mappings: Omit<Mappings<ResponseType, EventType>, 'getParamsStartDate' | 'setParamsStartDate'>,
    additionalProcessors: Array<(mappedEvents: IMappedEvent[]) => Promise<void> | void>,
    context: QueryContext,
    callback?: (messages: ITelegramMessage[]) => void,
    additionalFilters?: Array<(event: EventType) => boolean>,
    processOptions?: ProcessMappedEventsOptions
) {
    context.totalPages = (mappings.getTotalPages && mappings.getTotalPages(apiResponse)) || 0

    const page = mappings.getCurrentPage ? mappings.getCurrentPage(apiResponse) : null
    if (typeof page === 'number' && page < context.page) {
        context.logger.warn(
            `Parsing ${context.websiteLabel}. Last page reached (${page}). Exiting loop.`
        )
        return false
    }

    const rawEvents = mappings.getRawEvents(apiResponse)

    // Validate events
    let events = rawEvents?.length
        ? await websiteServiceUtils.validateEvents(rawEvents, mappings, context, additionalFilters)
        : null

    if (!events || !rawEvents) {
        if (
            context.totalPages &&
            // TODO: Test condition works correct
            context.page + (context.FIRST_PAGE_NUMBER === 0 ? 1 : 0) > context.totalPages
        ) {
            context.logger.warn(`Parsing ${context.websiteLabel}. Last page reached. Exiting loop.`)
        } else {
            context.logger.warn(
                `Parsing ${context.websiteLabel}. Response does not contain events. Exiting loop.`
            )
        }

        return false
    }

    await websiteServiceUtils.preventEventsDuplications(
        events,
        { getEventId: mappings.getEventId },
        context,
        rawEvents?.length || 0
    )

    // Filter out duplications
    const _getEventId = wrapGetEventId(mappings.getEventId)
    events = events.filter((event) => !context.eventIdsObj[_getEventId(event)])

    // Skip extra events to fit "maxEventsPerSession" if IS_MAX_EVENTS_PER_SESSION_STRICT is enabled
    if (
        IS_MAX_EVENTS_PER_SESSION_STRICT &&
        context.websiteDetails.maxEventsPerSession &&
        context.counters.eventsTotal + events.length > context.websiteDetails.maxEventsPerSession
    ) {
        const availableEventsToPickCount =
            context.websiteDetails.maxEventsPerSession - context.counters.eventsTotal
        const eventsToSkipCount = events.length - availableEventsToPickCount
        events = events.slice(0, availableEventsToPickCount)

        context.logger.debug(
            `Parsing ${context.websiteLabel}. Skipped ${eventsToSkipCount} events to fit maxEventsPerSession=${context.websiteDetails.maxEventsPerSession}.`
        )
    }

    // TODO: Test the flow works correct if condition is true
    const eventsToPickDate = rawEvents
    websiteServiceUtils.updateLastPageEventDate(
        eventsToPickDate,
        mappings.getEventAnnouncedDate || mappings.getEventStartDate,
        context
    )

    const mappedItems = websiteServiceUtils.mapEvents(
        events,
        { getEventId: mappings.getEventId, mapEvent: mappings.mapEvent },
        context
    )

    if (mappedItems.length) {
        await websiteServiceUtils.processMappedEvents(
            mappedItems,
            additionalProcessors || [],
            context,
            callback,
            processOptions
        )
    }

    context.eventIdsObj = {}

    return true
}

function getQuery<ResponseType, EventType>({
    query,
    mappings,
    additionalProcessors,
    context,
    callback,
    additionalFilters,
    processOptions,
    getQueryOptions
}: {
    query: () => Promise<Partial<AxiosResponse<ResponseType>>>
    mappings: Omit<Mappings<ResponseType, EventType>, 'getParamsStartDate' | 'setParamsStartDate'>
    additionalProcessors?: Array<(mappedEvents: IMappedEvent[]) => Promise<void> | void>
    context: QueryContext
    callback?: (messages: ITelegramMessage[]) => void
    additionalFilters?: Array<(event: EventType) => boolean>
    processOptions?: ProcessMappedEventsOptions
    getQueryOptions?: GetQueryOptions
}) {
    const fn = async (): Promise<boolean> => {
        const apiResponse = await websiteServiceUtils.sendQuery<ResponseType>(query, context)

        if (apiResponse === false) {
            return false
        }

        if (
            typeof apiResponse === 'string' &&
            apiResponse.includes('Not available at this moment')
        ) {
            const waitTime = getQueryOptions?.delay
                ? typeof getQueryOptions.delay === 'number'
                    ? getQueryOptions.delay
                    : Utils.getRandomIntInRange(...getQueryOptions.delay)
                : 1000
            context.logger.warn(
                `Parsing ${context.websiteLabel}. Invalid query result. Waiting ${(
                    waitTime / 1000
                ).toFixed(2)}s before retry...`
            )
            await Utils.sleep(waitTime)
            return await fn()
        }

        return await websiteServiceUtils.processQuery<ResponseType, EventType>(
            apiResponse,
            mappings,
            additionalProcessors || [],
            context,
            callback,
            additionalFilters,
            processOptions
        )
    }

    return fn
}

async function runParsingSession<ResponseType, EventType>(
    query: (page: number) => Promise<boolean>,
    mappings: Pick<Mappings<ResponseType, EventType>, 'getParamsStartDate' | 'setParamsStartDate'>,
    context: QueryContext
) {
    const timeStart = Date.now()

    const parsingSession = await parsingSessionsService.addParsingSession(
        WEBSITES[context.websiteLabel]
    )
    if (parsingSession) {
        context.parsingSessionId = parsingSession._id.toHexString()
    }

    const logger = context.logger
    const MAX_ITERATION = context.MAX_ITERATION || 0
    const MAX_PAGING_DEPTH = context.MAX_PAGING_DEPTH || 0
    const MAX_STUCK_CYCLES = 10
    let stuckCycles = 0
    let startDateAtCycleStart: string | null = null

    let i = 0
    do {
        if (context.page === context.FIRST_PAGE_NUMBER) {
            startDateAtCycleStart = mappings.getParamsStartDate()
        }

        if (
            MAX_PAGING_DEPTH &&
            context.lastPageEventDate &&
            context.page * context.pageSize >= MAX_PAGING_DEPTH
        ) {
            if (startDateAtCycleStart) {
                const lastEventDate = new Date(context.lastPageEventDate)
                const currentStartDate = new Date(startDateAtCycleStart)

                // TODO: Check if this condition is needed to be add to websites that does not use websiteServiceUtils.parseWebsite() or websiteServiceUtils.runParsingSession()
                if (lastEventDate.getTime() <= currentStartDate.getTime()) {
                    stuckCycles++
                    logger.warn(
                        `Parsing ${context.websiteLabel}. Date has not advanced (context.lastPageEventDate stuck). Stuck cycle count: ${stuckCycles}`
                    )

                    if (stuckCycles >= MAX_STUCK_CYCLES) {
                        logger.error(
                            `Parsing ${context.websiteLabel}. Exiting loop after ${MAX_STUCK_CYCLES} context.lastPageEventDate stuck cycles.`
                        )
                        break
                    }
                } else {
                    stuckCycles = 0
                }
            }

            context.page = context.FIRST_PAGE_NUMBER
            mappings.setParamsStartDate(context.lastPageEventDate)

            logger.info(
                `Parsing ${context.websiteLabel}. Query page and start date are reset to prevent max paging depth exceeding.`
            )
        }
        context.logger.info(
            `Parsing page ${context.page} for ${context.websiteLabel}, from=${mappings.getParamsStartDate()}`
        )
        const startTime = Date.now()
        const canContinue = await query(context.page)
        const elapsedTime = Date.now() - startTime
        if (!canContinue) {
            logger.warn(`Parsing ${context.websiteLabel}: Unexpected loop break`)
            break
        }
        if (websiteServiceUtils.isStopRequested(context)) {
            logger.info(
                `Parsing ${context.websiteLabel}. Got stop parsing session request. Exiting loop...`
            )
            websiteServiceUtils.removeStopParsingRequest(WEBSITES[context.websiteLabel])
            break
        }
        const delay = context.delayRange
            ? Utils.getRandomIntInRange(...context.delayRange)
            : context.delay
        const waitTime = Math.max(delay - elapsedTime, 0)
        if (
            (context.totalPages === 0 || context.page <= context.totalPages) &&
            !IS_MOCK &&
            waitTime
        ) {
            logger.info(
                `Parsing ${context.websiteLabel}. Waiting ${(waitTime / 1000).toFixed(2)}s before next request...`
            )
            await websiteServiceUtils.interruptibleParsingSleep(waitTime, context)
        }
        context.page++
        i++
    } while (
        !IS_MOCK &&
        // @ts-ignore
        (MAX_ITERATION === 0 ? true : i < MAX_ITERATION) &&
        (context.totalPages ? context.page <= context.totalPages : true) &&
        (context.websiteDetails.maxEventsPerSession === 0 ||
            context.counters.eventsTotal < context.websiteDetails.maxEventsPerSession) &&
        ('rateLimitAvailable' in context ? context.rateLimitAvailable! > 0 : true)
    )

    const {
        counters: {
            eventsTotal,
            duplicationsTotal,
            spamTotal,
            invalidStatusTotal,
            missingUrlTotal,
            missingDateTotal,
            skippedByFilters
        },
        websiteDetails: { maxEventsPerSession },
        rateLimitAvailable,
        page,
        totalPages
    } = context

    const conditionalVariables = {
        maxEventsPerSession,
        rateLimitAvailable,
        eventsTotal,
        page,
        totalPages
    }

    const timeEnd = Date.now()
    const elapsedSeconds = (timeEnd - timeStart) / 1000
    const elapsedTime =
        elapsedSeconds > 60
            ? `${(elapsedSeconds / 60).toFixed(2)}m`
            : `${elapsedSeconds.toFixed(2)}s`

    const countersSum = Object.values(context.counters).reduce((sum, value) => sum + value, 0)

    const parsingSessionReport = `Parsing ${
        context.websiteLabel
    }. Session ended. Elapsed time: ${elapsedTime}. Parsed ${countersSum} events: ${eventsTotal} new events, ${duplicationsTotal} duplications, ${spamTotal} spam, ${invalidStatusTotal} invalid status, ${missingUrlTotal} missing URL, ${missingDateTotal} missing start date, ${skippedByFilters} filtered out.\nSession ended under with conditional variables:\n${JSON.stringify(
        conditionalVariables
    )}`

    logger.info(parsingSessionReport)

    if (context.parsingSessionId) {
        await parsingSessionsService.updateParsingSessionById(
            context.parsingSessionId,
            new Date().toISOString(),
            'COMPLETED',
            {
                report: parsingSessionReport,
                eventsParsedCount: eventsTotal
            }
        )
    }
}

async function parseWebsite<ResponseType, EventType>({
    query,
    mappings,
    additionalProcessors,
    context,
    callback,
    additionalFilters,
    processOptions,
    getQueryOptions
}: {
    query: () => Promise<Partial<AxiosResponse<ResponseType>>>
    mappings: Mappings<ResponseType, EventType>
    additionalProcessors?: Array<(mappedEvents: IMappedEvent[]) => Promise<void> | void>
    context: QueryContext
    callback?: (messages: ITelegramMessage[]) => void
    additionalFilters?: Array<(event: EventType) => boolean>
    processOptions?: ProcessMappedEventsOptions
    getQueryOptions?: GetQueryOptions
}) {
    const _query = websiteServiceUtils.getQuery<ResponseType, EventType>({
        query,
        mappings,
        additionalProcessors,
        context,
        callback,
        additionalFilters,
        processOptions,
        getQueryOptions
    })

    await websiteServiceUtils.runParsingSession<ResponseType, EventType>(_query, mappings, context)
}

async function parseCost(
    mappedEvents: IMappedEvent[],
    filterEvent: ((event: IMappedEvent) => boolean) | null,
    parseCostForEvent: (
        event: IMappedEvent,
        context: QueryContext
    ) => Promise<IMappedCost | string | null>,
    context: QueryContext,
    options?: {
        delayRange?: [number, number]
    }
) {
    const matchedMappedEvents = mappedEvents.filter(filterEvent || ((event) => !event.cost))

    if (!matchedMappedEvents.length) {
        return
    }

    context.logger.info(
        `Parsing ${context.websiteLabel}. Parsing cost for ${matchedMappedEvents.length} costless events...`
    )

    const timeStart = Date.now()

    let i = 0
    for (const event of matchedMappedEvents) {
        if ((i + 1) % 10 === 0) {
            context.logger.info(
                `Parsing ${context.websiteLabel}. Parsed cost for ${i + 1}/${
                    matchedMappedEvents.length
                } costless events`
            )
        }

        const cost = await parseCostForEvent(event, context)

        if (cost) {
            event.cost = cost

            if (!event.ticketsUrl) {
                event.ticketsUrl = event.eventUrl
            }
        }
        if (mappedEvents.indexOf(event) !== mappedEvents.length - 1) {
            const delayRange = options?.delayRange || [1000, 10_000]

            const waitTime = Utils.getRandomIntInRange(...delayRange)

            if (waitTime > 10000) {
                context.logger.debug(
                    `Parsing ${context.websiteLabel}. Parsing cost. Waiting ${(
                        waitTime / 1000
                    ).toFixed(2)}s before next request.`
                )
            }

            await websiteServiceUtils.interruptibleParsingSleep(waitTime, context)
            if (websiteServiceUtils.isStopRequested(context)) break
        }
        i++
    }

    const timeEnd = Date.now()
    const elapsedSeconds = (timeEnd - timeStart) / 1000
    const elapsedTime =
        elapsedSeconds > 60
            ? `${(elapsedSeconds / 60).toFixed(2)}m`
            : `${elapsedSeconds.toFixed(2)}s`

    context.logger.info(
        `Parsing ${context.websiteLabel}. Parsed cost for ${matchedMappedEvents.length} events. Elapsed time: ${elapsedTime}.`
    )
}

async function parseAdditionalInfo<T = Record<string, any>>(
    mappedEvents: IMappedEvent[],
    filterEvent: (event: IMappedEvent) => boolean,
    parseAdditionalInfoForEvent: (event: IMappedEvent, context: QueryContext) => Promise<T>,
    applyAdditionalInfoForEvent: (event: IMappedEvent, additionalInfo: T) => void,
    context: QueryContext,
    options?: {
        delayRange?: [number, number]
        itemsToParse?: string[]
    }
) {
    const filteredMappedEvents = mappedEvents.filter(filterEvent)
    if (!filteredMappedEvents.length) {
        return
    }

    context.logger.info(
        `Parsing ${context.websiteLabel}. Parsing ${
            options?.itemsToParse?.join(', ') || 'additional info'
        } for ${filteredMappedEvents.length} matched events...`
    )

    const timeStart = Date.now()

    let i = 0
    for (const event of filteredMappedEvents) {
        if (websiteServiceUtils.isStopRequested(context)) {
            context.logger.info(
                `Parsing ${context.websiteLabel}. Got stop parsing session request during additional info parsing. Exiting loop...`
            )
            break
        }
        if ((i + 1) % 10 === 0) {
            context.logger.info(
                `Parsing ${context.websiteLabel}. Parsed ${
                    options?.itemsToParse?.join(', ') || 'additional info'
                } for ${i + 1}/${filteredMappedEvents.length} matched events`
            )
        }

        const result = await parseAdditionalInfoForEvent(event, context)

        if (result) {
            applyAdditionalInfoForEvent(event, result)
        }
        if (mappedEvents.indexOf(event) !== mappedEvents.length - 1) {
            const waitTime = Utils.getRandomIntInRange(...(options?.delayRange || [1000, 10_000]))
            await websiteServiceUtils.interruptibleParsingSleep(waitTime, context)
            if (websiteServiceUtils.isStopRequested(context)) break
        }
        i++
    }

    const timeEnd = Date.now()
    const elapsedSeconds = (timeEnd - timeStart) / 1000
    const elapsedTime =
        elapsedSeconds > 60
            ? `${(elapsedSeconds / 60).toFixed(2)}m`
            : `${elapsedSeconds.toFixed(2)}s`

    context.logger.info(
        `Parsing ${context.websiteLabel}. Parsed ${
            options?.itemsToParse?.join(', ') || 'additional info'
        } for ${filteredMappedEvents.length} events. Elapsed ${elapsedTime}.`
    )
}

// Remove "fixed" field from cost if it is IMappedCost object; or convert number to object if cost is just a number
function unifyCostAdditionalProcessor(chunk: IMappedEvent[]) {
    for (const event of chunk) {
        if (event.cost) {
            if (typeof event.cost === 'object' && 'fixed' in event.cost) {
                const fixed = event.cost.fixed
                delete event.cost.fixed
                if (fixed !== null) {
                    event.cost.min = fixed
                    event.cost.max = fixed
                }
            } else if (typeof event.cost === 'number') {
                const fixed = event.cost
                event.cost = {
                    // TODO: Replace with dynamic currency?
                    currency: 'USD',
                    min: fixed,
                    max: fixed
                }
            }
        }
    }
}

function addMissingTagsAdditionalProcessor(chunk: IMappedEvent[]) {
    for (const event of chunk) {
        if (!event.tags) {
            event.tags = []
        }

        const hasSportTag = event.tags.includes('#sport')
        const hasBaseballTag = event.tags.includes('#baseball')
        const hasAnotherGameTag =
            hasSportTag &&
            [
                '#basketball',
                '#wnba',
                '#soccer',
                '#football',
                '#autoracing',
                '#volleyball',
                '#hockey'
            ].find((name) => event.tags!.includes(name))

        if ((!hasSportTag || !hasBaseballTag) && !hasAnotherGameTag) {
            const title = (event.title || '').toLowerCase()
            const lineup = event.lineup
            const lineupString = Array.isArray(lineup)
                ? lineup.map((item) => (item.name || '').toLowerCase()).join(' ')
                : typeof lineup === 'string'
                  ? lineup.toLowerCase()
                  : ''

            for (let i = 0; i < SPORT_USA_BASEBALL_TEAM_NAMES.length; i++) {
                const team = SPORT_USA_BASEBALL_TEAM_NAMES[i].toLowerCase()
                const teamWithoutCity =
                    SPORT_USA_BASEBALL_TEAM_NAMES_WITHOUT_CITIES[i].toLowerCase()

                if (
                    hasSportTag
                        ? title.includes(teamWithoutCity) || lineupString.includes(teamWithoutCity)
                        : title.includes(team) || lineupString.includes(team)
                ) {
                    if (!hasSportTag) {
                        event.tags.unshift('#sport')
                    }
                    if (!hasBaseballTag) {
                        event.tags.splice(1, 0, '#baseball')
                    }
                    break
                }
            }
        }
    }
}

function incrementSpamCounter(context: Pick<QueryContext, 'counters' | 'websiteLabel' | 'logger'>) {
    context.counters.spamTotal++
    if (context.counters.spamTotal % 50 === 0) {
        context.logger.info(
            `Parsing ${context.websiteLabel}. Spam caught total count ${context.counters.spamTotal}`
        )
    }
}

/**
 * Is category+subcategory pair or category+"#more" pair presented in tags
 */
function isCategorySubcategoryPairPresentInTags(tags: string[] | null): boolean {
    if (!tags || !tags.length) {
        return false
    }

    const isMoreTagPresented = tags.includes('#more')

    for (const tag of tags) {
        if (CATEGORIES[tag]) {
            for (const subCategory of tags) {
                if (CATEGORIES[tag][subCategory]) {
                    return true
                }
            }
            if (tag !== '#more' && isMoreTagPresented) {
                return true
            }
        }
    }

    return false
}

async function interruptibleParsingSleep(
    duration: number,
    context: { logger: Logger; websiteLabel: keyof typeof WEBSITES }
) {
    await Utils.interruptibleSleep(
        duration,
        () => websiteServiceUtils.isStopRequested(context),
        `Parsing ${context.websiteLabel}. Sleep interrupted by stop parsing request.`,
        context.logger
    )
}

function getEventRecordBodies(events: IMappedEvent[]): IMappedEventRecordBody[] {
    return events.map((event) => {
        const id = new ObjectId()

        event.messageBuild = Utils.buildMessage(event)

        if (event.tags?.length && event.tags?.every((tag) => ALL_NOT_USED_TAGS.includes(tag))) {
            return {
                _id: id,
                event,
                status: EVENT_STATUS.VALIDATION,
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
                validationReasons: [VALIDATION_REASON.ALL_TAGS_NOT_USED_FOR_SEARCH]
            }
        }

        if (
            FORCE_EVENTS_WITH_QUESTIONABLE_TAGS_TO_AI_TAGS_GENERATION &&
            event.tags?.find((tag) => QUESTIONABLE_TAGS_TO_VALIDATE.includes(tag))
        ) {
            return {
                _id: id,
                event,
                status: EVENT_STATUS.AI_TAGS_GENERATION,
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED
                // TODO: Remove?
                // validationReasons: [VALIDATION_REASON.QUESTIONABLE_TAG]
            }
        }

        if (
            !event.tags?.length ||
            !websiteServiceUtils.isCategorySubcategoryPairPresentInTags(event.tags)
        ) {
            return {
                _id: id,
                event,
                status: EVENT_STATUS.AI_TAGS_GENERATION,
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.PENDING
            }
        }

        if (!event.title || event.title === VALIDATION_REASON.MISSING_TITLE) {
            return {
                _id: id,
                event,
                status: EVENT_STATUS.VALIDATION,
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
                validationReasons: [VALIDATION_REASON.MISSING_TITLE]
            }
        }

        if (SET_VALIDATION_STATUS_TO_ALL_PARSED_EVENTS) {
            return {
                _id: id,
                event,
                status: EVENT_STATUS.VALIDATION,
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
                validationReasons: [VALIDATION_REASON.NEED_FINAL_REVIEW]
            }
        }

        return {
            _id: id,
            event,
            status: EVENT_STATUS.READY,
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING,
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED
        }
    })
}

function addEventsToAllQueues(eventRecords: (IMappedEventRecord | IMappedEventRecordBody)[]) {
    aiQueueService.addEventsToGenerateTagsQueue(eventRecords)
    telegramService.addEventsToQueue(eventRecords)
}

export const websiteServiceUtils = {
    getStopParsingRequests,
    addStopParsingRequest,
    addStopAllParsingRequests,
    removeStopParsingRequest,
    isStopRequested,
    interruptibleParsingSleep,

    validateCookies,
    validateHeaders,
    validateEvents,
    preventEventsDuplications,
    updateLastPageEventDate,
    mapEvents,
    processMappedEvents,
    getInitialQueryContext,
    sendQuery,
    processQuery,
    getQuery,
    runParsingSession,
    parseWebsite,

    // Additional processors
    parseCost,
    parseAdditionalInfo,
    unifyCostAdditionalProcessor,
    addMissingTagsAdditionalProcessor,

    // Utility
    incrementSpamCounter,
    isCategorySubcategoryPairPresentInTags,
    getEventRecordBodies,
    addEventsToAllQueues
}
