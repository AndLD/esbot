import { Logger } from 'log4js'
import { WEBSITES } from '../../constants'
import { IWebsiteDetails } from '../json'

export type Counters = {
    eventsTotal: number
    duplicationsTotal: number
    spamTotal: number
    invalidStatusTotal: number
    missingUrlTotal: number
    missingDateTotal: number
    skippedByFilters: number
}

export type QueryContext = {
    parsingSessionId?: string
    page: number
    totalPages: number
    pageSize: number
    MAX_ITERATION?: number
    MAX_PAGING_DEPTH: number
    FIRST_PAGE_NUMBER: number
    counters: Counters
    eventIdsObj: { [id: string]: true }
    eventsByUrlsAndDates: Record<string, Record<string, string>>
    lastPageEventDate: string | null
    rateLimitAvailable?: number
    delay: number
    delayRange?: [number, number]
    error403DelayRange?: [number, number]
    websiteDetails: IWebsiteDetails
    websiteLabel: keyof typeof WEBSITES
    defaultCurrency: string
    logger: Logger
    proxyUrl?: string
}
