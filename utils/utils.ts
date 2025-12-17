import fs from 'fs'
import moment from 'moment-timezone'
import {
    CITIES,
    COUNTRIES,
    COUNTRIES_BY_CODES,
    EVENT_STATUSES_TO_SKIP,
    MAX_MESSAGE_TEXT_SIZE,
    MESSAGE_FORMAT,
    SEND_ALL_PARSED_EVENTS_FOR_VALIDATION,
    SEND_PARSED_EVENTS_TO_TELEGRAM,
    SPORT_GAME_NAMES,
    TECHNICAL_INFO_SEPARATOR,
    WEBHOOK_BASE_URL,
    WEBSITES
} from './constants'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedCost,
    IMappedEvent,
    IMappedEventRecord,
    IMappedEventRecordBody,
    VALIDATION_REASON,
    EVENT_IMAGE_OCR_STATUS
} from './interfaces/events'
import getSymbolFromCurrency from 'currency-symbol-map'
import { getLogger } from './logger'
import { deburr } from 'lodash'
import { Logger } from 'log4js'
import axios, { AxiosError } from 'axios'
import { IMessageQueueRecord } from './interfaces/telegram'
import { IWebSearchTool } from './interfaces/ai'

function applyTagRules(
    finalTags: Set<string>,
    initialTagsSet: Set<string>,
    additionalTagRules?: ITagRule[]
): Set<string> {
    const allRules = [...TAG_RULES, ...(additionalTagRules || [])]

    let tagsToAdd: string[] = []

    for (const rule of allRules) {
        const ruleIsActive =
            (!rule.ifPresent && !rule.ifAllPresent) ||
            rule.ifPresent?.some((tag) => finalTags.has(tag)) ||
            rule.ifAllPresent?.every((tag) => finalTags.has(tag))

        if (ruleIsActive) {
            if (rule.thenRemoveAll) {
                finalTags.clear()
            } else if (rule.thenRemove) {
                let tagsToRemove = [...rule.thenRemove]

                if (rule.removeNestedTags) {
                    const categoriesToKeep = Object.keys(CATEGORIES).filter(
                        (category) =>
                            finalTags.has(category) && !rule.thenRemove?.includes(category)
                    )
                    const tagsToKeep = new Set<string>()
                    for (const categoryToKeep of categoriesToKeep) {
                        const subcategories = CATEGORIES[categoryToKeep]
                        for (const subcategoryTag in subcategories) {
                            tagsToKeep.add(subcategoryTag)
                            subcategories[subcategoryTag].forEach((t) => tagsToKeep.add(t))
                        }
                    }

                    for (const categoryTag of rule.thenRemove) {
                        const category = CATEGORIES[categoryTag]
                        if (category) {
                            for (const subcategoryTag in category) {
                                // Add the subcategory tag itself
                                if (!tagsToKeep.has(subcategoryTag)) {
                                    tagsToRemove.push(subcategoryTag)
                                }
                                // Add all of its triggers
                                const triggers = category[subcategoryTag]
                                for (const trigger of triggers) {
                                    if (!tagsToKeep.has(trigger)) {
                                        tagsToRemove.push(trigger)
                                    }
                                }
                            }
                        }
                    }
                }

                const uniqueTagsToRemove = [...new Set(tagsToRemove)]

                uniqueTagsToRemove.forEach((tag) => {
                    if (
                        finalTags.has(tag) &&
                        (rule.forceInitialTagDelete || !initialTagsSet.has(tag))
                    ) {
                        finalTags.delete(tag)
                    }
                })
            }

            if (rule.thenAdd) {
                tagsToAdd.push(...rule.thenAdd)
            }
        }
    }
    return new Set([...tagsToAdd, ...finalTags])
}

function sortTags(tags: string[]): string[] {
    return tags.sort((a, b) => {
        const aIsCategory = CATEGORIES.hasOwnProperty(a)
        const bIsCategory = CATEGORIES.hasOwnProperty(b)
        const aIsSubcategory = SUBCATEGORIES_CATEGORIES.hasOwnProperty(a)
        const bIsSubcategory = SUBCATEGORIES_CATEGORIES.hasOwnProperty(b)

        const getRank = (isCat: boolean, isSub: boolean) => {
            if (isCat) return 0 // Highest rank
            if (isSub) return 1 // Middle rank
            return 2 // Lowest rank (triggers or not listed tags)
        }

        const rankA = getRank(aIsCategory, aIsSubcategory)
        const rankB = getRank(bIsCategory, bIsSubcategory)

        return rankA - rankB
    })
}

const logger = getLogger('utils/utils')

export type EventUrlType = 'event' | 'tickets' | 'venue' | 'lineup-item'

export const Utils = {
    // Format to local "Month DD, YYYY"
    formatDateRedeable(dateStr: string, options: Intl.DateTimeFormatOptions = {}): string {
        const date = new Date(dateStr)
        return date.toLocaleDateString('en-US', {
            timeZone: 'America/Los_Angeles',
            day: 'numeric',
            month: 'long',
            year: 'numeric',
            ...options
        })
    },
    // Format to local "YYYY-MM-DD"
    formatDateShort(dateStr: string): string {
        return moment.tz(dateStr, 'America/Los_Angeles').format('YYYY-MM-DD')
    },
    // Format to local "YYYY-MM-DD HH:mm"
    formatDateSplitted(dateStr: string): string {
        return moment.tz(dateStr, 'America/Los_Angeles').format('YYYY-MM-DD HH:mm')
    },
    // Format to UTC "YYYY-MM-DD"
    formatDateShortUTC(dateStr: string): string {
        return new Date(dateStr).toISOString().split('T')[0]
    },
    // Format to "HH:MM AM/PM"
    formatTime(dateStr: string) {
        const date = new Date(dateStr)
        return date.toLocaleTimeString('en-US', {
            timeZone: 'America/Los_Angeles',
            hour: '2-digit',
            minute: '2-digit'
        })
    },
    // Format dateStr and timeStr to ISO
    formatDateAndTimeToISOString(
        dateStr: string,
        timeStr: string,
        timezone: string = 'America/Los_Angeles'
    ) {
        return (
            moment
                .tz(`${dateStr} ${timeStr}`, 'YYYY-MM-DD HH:mm', timezone)
                .utc()
                .format('YYYY-MM-DDTHH:mm:ss') + 'Z'
        )
    },
    // Format local date YYYY-MM-DD to ISO
    formatDateShortToISOString(dateStr: string) {
        return (
            moment
                .tz(dateStr, 'YYYY-MM-DD', 'America/Los_Angeles')
                .utc()
                .format('YYYY-MM-DDTHH:mm:ss') + 'Z'
        )
    },
    // Format ISO to local "YYYY-MM-DDTHH:mm:ss"
    formatDateISOToLocal(dateStr: string, timezone: string) {
        return moment.tz(dateStr, timezone).format('YYYY-MM-DDTHH:mm:ss')
    },
    // Main date normalization function for IMappedEvent.startDate field, applied to IMappedEvent.startDate in every website parsing flow
    normalizeDate(dateStr: string): string {
        if (!dateStr) return ''
        const m = moment(dateStr)
        if (!m.isValid()) return ''
        return m.utc().format('YYYY-MM-DDTHH:mm:ss') + 'Z'
    },
    getDateRange(yearsBetween = 3) {
        const from = new Date().toISOString()
        const toDate = new Date(from)
        toDate.setFullYear(toDate.getFullYear() + yearsBetween)
        const to = toDate.toISOString()
        return { from, to }
    },
    sleep(ms: number) {
        return new Promise((res) => setTimeout(res, ms))
    },
    async interruptibleSleep(
        duration: number,
        interruptCallback: () => boolean,
        logMessage: string,
        logger: Logger,
        checkInterval = 60_000
    ) {
        const startTime = Date.now()

        while (Date.now() - startTime < duration) {
            if (interruptCallback()) {
                logger.info(logMessage)
                return
            }
            const remainingTime = duration - (Date.now() - startTime)
            await new Promise((resolve) =>
                setTimeout(resolve, Math.min(checkInterval, remainingTime))
            )
        }
    },
    getEnumKeyByValue(enumObj: any, value: string): string | undefined {
        return Object.keys(enumObj).find((key) => enumObj[key] === value)
    },
    escapeSpecialChars(str: string) {
        return deburr(str)
    },
    escapeTitle(str: string, format: MESSAGE_FORMAT) {
        if (!str) {
            return 'MISSING TITLE'
        }

        return Utils.escapeDots(Utils.escapeText(str).replace(/([()[]])/g, '\\$1'), format)
    },
    escapeText(str: string) {
        return Utils.escapeSpecialChars(
            str
                .replace(/@/g, '')
                .replace(/([_`~])/g, '\\$1')
                .replace(/\*/g, '')
        )
    },
    escapeDots(str: string, format: MESSAGE_FORMAT) {
        // Escape all dots with a backslash (for Markdown/Telegram)
        if (format === MESSAGE_FORMAT.MARKDOWN || format === MESSAGE_FORMAT.TELEGRAM_MARKDOWN) {
            return str.replace(/\./g, '\u200B.')
        }

        return str
    },
    escapeRegex(str: string) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    },
    escapeAllNonAllowedChars(str: string) {
        return str.replace(/[^a-zA-Z0-9]/g, '') // Relies OCR service escapes \n on its own
    },
    escapeTags(tags: string[]) {
        if (!tags || !tags.length) {
            return []
        }

        let escapedTags = Array.from(
            new Set(
                tags
                    .map((item) => {
                        let unified = Utils.escapeSpecialChars(
                            Utils.escapeAllNonAllowedChars(item)
                            // TODO: Remove. Or revert on any tags normalization issue.
                            // item.replace(/([_`~\s.,!?’'+\-–—])/g, '')
                        ).toLowerCase()

                        if (unified.length === 3) {
                            unified = unified.replace('&', '')
                        } else {
                            unified = unified.replace('&', 'n')
                        }

                        return unified
                    })
                    .flat()
                    .filter((item) => item)
                    .map((item) => item.split('/'))
                    .flat()
                    .map((item) => (item.startsWith('#') ? item : `#${item}`))
                    .filter((item) => item.length > 2)
            )
        )

        // Replace particular tags
        escapedTags = Array.from(
            new Set(
                escapedTags.map((tag) => {
                    if (tag === '#sports') {
                        return '#sport'
                    }
                    if (tag === '#music' || tag === '#concert') {
                        return '#concerts'
                    }
                    if (tag === '#partys') {
                        return '#party'
                    }
                    if (tag === '#rnb') {
                        return '#rb'
                    }
                    if (tag === '#festival') {
                        return '#festivals'
                    }
                    if (tag === '#theatre') {
                        return '#theater'
                    }
                    if (tag === '#families') {
                        return '#family'
                    }

                    return tag
                })
            )
        )

        return escapedTags
    },
    refineTags(
        tags: string[] | null,
        options?: {
            eventTextToParseTags?: string | string[]
            minAge: number | null
            additionalTagRules?: ITagRule[]
        }
    ) {
        const escapedTags = Utils.escapeTags(tags || [])

        const processTags = (tagsToProcess: string[], currentTags: string[]) => {
            for (const [categoryTag, subcategories] of Object.entries(CATEGORIES)) {
                let categoryShouldBeAdded = tagsToProcess.includes(categoryTag)

                for (const [subcategoryTag, triggers] of Object.entries(subcategories)) {
                    const allPossibleTriggers = [subcategoryTag, ...triggers]
                    let subcategoryFound = false
                    for (const trigger of allPossibleTriggers) {
                        if (tagsToProcess.includes(trigger)) {
                            if (!OVERLAPPED_TAGS.has(trigger)) {
                                subcategoryFound = true
                                break
                            } else {
                                // If the trigger is overlapped, check if the parent category is already in the tags.
                                if (tagsToProcess.includes(categoryTag)) {
                                    subcategoryFound = true
                                    break
                                }
                            }
                        }
                    }

                    if (subcategoryFound) {
                        if (!currentTags.includes(subcategoryTag)) {
                            currentTags.unshift(subcategoryTag)
                        }
                        categoryShouldBeAdded = true
                    }
                }

                if (categoryShouldBeAdded && !currentTags.includes(categoryTag)) {
                    currentTags.unshift(categoryTag)
                }
            }
        }

        if (tags) {
            processTags(escapedTags, escapedTags)
        }

        if (options?.eventTextToParseTags) {
            const eventTextTags = Utils.escapeTags(
                Array.isArray(options.eventTextToParseTags)
                    ? options.eventTextToParseTags
                    : options.eventTextToParseTags.split(' ')
            )
            processTags(eventTextTags, escapedTags)
        }

        let finalTags = new Set(escapedTags)
        const initialTagsSet = new Set(Utils.escapeTags(tags || []))

        const additionalTagRules: ITagRule[] = [...(options?.additionalTagRules || [])]

        if (options?.minAge && options.minAge >= 16) {
            additionalTagRules.push({
                thenRemove: ['#family'],
                removeNestedTags: true,
                forceInitialTagDelete: true
            })
        }
        if (options?.eventTextToParseTags?.length) {
            const eventText = Utils.escapeText(
                Array.isArray(options.eventTextToParseTags)
                    ? options.eventTextToParseTags.join('|')
                    : options.eventTextToParseTags
            ).toLowerCase()

            if (eventText.includes('Hot Dog Sundays'.toLowerCase())) {
                additionalTagRules.push({
                    thenAdd: ['#party', '#lgbtq']
                })
            } else if (eventText.includes('Nightshift Afterhours'.toLowerCase())) {
                additionalTagRules.push({
                    thenAdd: ['#party', '#house']
                })
            } else if (eventText.includes('Rose Bowl'.toLowerCase())) {
                additionalTagRules.push({
                    thenRemove: ['#bowling']
                })
            } else if (eventText.includes('Hot Chocolate Nutcracker'.toLowerCase())) {
                additionalTagRules.push({
                    thenRemoveAll: true,
                    thenAdd: ['#theater', '#musicals']
                })
            } else if (eventText.includes('Sunday Sessions LA'.toLowerCase())) {
                additionalTagRules.push({
                    thenRemoveAll: true,
                    thenAdd: ['#party', '#house', '#deephouse']
                })
            }
        }

        finalTags = applyTagRules(finalTags, initialTagsSet, additionalTagRules)

        TAGS_TO_BE_REMOVED.forEach((tagToRemove) => {
            finalTags.delete(tagToRemove)
        })

        return sortTags(Array.from(finalTags))
    },
    getAllTagFields(
        tags: string[] | null | undefined,
        options: {
            eventTextToParseTags: string
            minAge: number | null
            additionalTagRules?: ITagRule[]
        }
    ) {
        const initialTags = tags ? Utils.escapeTags(tags) : null

        const initialTagsWithKeyTagsExcluded = initialTags
            ? initialTags.filter((tag) => !RESERVED_SYSTEM_TAGS.includes(tag))
            : null

        const processedTags = Utils.refineTags(initialTagsWithKeyTagsExcluded, options)

        const result = {
            initialTags,
            processedTags,
            tags: processedTags
        }

        logger.debug(
            `getAllTagFields result: ${JSON.stringify(result)}; eventTextToParseTags="${options.eventTextToParseTags}"`
        )

        return result
    },
    // Escape category tags and trigger tags
    escapeCategoryAndTriggerTags(RAW_CATEGORIES: Record<string, Record<string, Array<string>>>) {
        const escapedCategories: Record<string, Record<string, string[]>> = {}
        for (const [category, subcategories] of Object.entries(RAW_CATEGORIES)) {
            const escapedCategory = Utils.escapeTags([category])[0]
            escapedCategories[escapedCategory] = {}
            for (const [subcategory, triggers] of Object.entries(subcategories)) {
                const escapedSubcategory = Utils.escapeTags([subcategory])[0]
                escapedCategories[escapedCategory][escapedSubcategory] = Utils.escapeTags(triggers)
            }
        }
        return escapedCategories
    },
    filterOutUnrecognizedTags(tags: string[]) {
        return tags.filter((tag) => ALL_AVAILABLE_TAGS.includes(tag))
    },
    formatting: {
        bold: (text: string, format: MESSAGE_FORMAT) => {
            if (format === MESSAGE_FORMAT.HTML) {
                return `<b>${Utils.escapeText(text)}</b>`
            } else if (
                format === MESSAGE_FORMAT.MARKDOWN ||
                format === MESSAGE_FORMAT.TELEGRAM_MARKDOWN
            ) {
                return `*${Utils.escapeText(text)}*`
            }
            return text
        },
        link: (text: string, url: string, urlType: EventUrlType, format: MESSAGE_FORMAT) => {
            url = Utils.getRedirectUrlTemplate(url, urlType)

            if (format === MESSAGE_FORMAT.HTML) {
                return `<a href="${Utils.encodeTelegramUnsafeChars(url)}">${Utils.escapeText(text)}</a>`
            } else if (format === MESSAGE_FORMAT.MARKDOWN) {
                return `${Utils.escapeText(text)}: ${Utils.encodeTelegramUnsafeChars(url)}`
            } else if (format === MESSAGE_FORMAT.TELEGRAM_MARKDOWN) {
                return `[${Utils.escapeText(text)}](${url})`
            }
            return text
        }
    },
    toBase64Url(str: string): string {
        return Buffer.from(str, 'utf-8')
            .toString('base64')
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '')
    },
    fromBase64Url(base64url: string): string {
        let base64 = base64url.replace(/-/g, '+').replace(/_/g, '/')
        while (base64.length % 4) {
            base64 += '='
        }
        return Buffer.from(base64, 'base64').toString('utf-8')
    },
    getRedirectUrlTemplate(originalUrl: string, urlType: EventUrlType): string {
        const base64Url = Utils.toBase64Url(originalUrl)
        return `{{WEBHOOKBASEURL}}/event?originalUrl=${base64Url}&urlType=${urlType}&eventId={{EVENTID}}&contactId={{CONTACTID}}`
    },
    fillMessageTemplate(messageTemplate: string, eventId: string, contactId?: string): string {
        if (!WEBHOOK_BASE_URL) {
            throw new Error('WEBHOOK_BASE_URL is not set')
        }

        const webhookBaseUrlPlaceholder = '{{WEBHOOKBASEURL}}'
        const webhookBaseUrlPlaceholder_safe = encodeURIComponent(webhookBaseUrlPlaceholder)
        const eventIdPlaceholder = '{{EVENTID}}'
        const eventIdPlaceholder_safe = encodeURIComponent(eventIdPlaceholder)
        const contactIdPlaceholder = '{{CONTACTID}}'
        const contactIdPlaceholder_safe = encodeURIComponent(contactIdPlaceholder)

        const result = messageTemplate
            .replace(
                new RegExp(`${webhookBaseUrlPlaceholder}|${webhookBaseUrlPlaceholder_safe}`, 'g'),
                WEBHOOK_BASE_URL
            )
            .replace(new RegExp(`${eventIdPlaceholder}|${eventIdPlaceholder_safe}`, 'g'), eventId)

        if (contactId) {
            return result.replace(
                new RegExp(`${contactIdPlaceholder}|${contactIdPlaceholder_safe}`, 'g'),
                contactId
            )
        } else {
            return result.replace(
                new RegExp(
                    `&contactId=(${contactIdPlaceholder}|${contactIdPlaceholder_safe})`,
                    'g'
                ),
                ''
            )
        }
    },
    formatMarkdownLinksToHtml(text: string): string {
        // Replace [text](url) with <a href="url">text</a>
        return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, linkText, url) => {
            // Escape HTML special chars in text and url
            const escapedText = linkText.replace(/</g, '&lt;').replace(/>/g, '&gt;')
            const escapedUrl = Utils.getRedirectUrlTemplate(url, 'lineup-item').replace(
                /"/g,
                '&quot;'
            )
            return `<a href="${escapedUrl}">${escapedText}</a>`
        })
    },
    replaceMarkdownLinksWithRedirectTemplates(text: string): string {
        // Replace [text](url) with <a href="url">text</a>
        return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, linkText, url) => {
            const redirectTemplateUrl = Utils.getRedirectUrlTemplate(url, 'lineup-item')
            return `[${linkText}](${redirectTemplateUrl})`
        })
    },
    convertMappedEventToMessageText(event: IMappedEvent, format: MESSAGE_FORMAT) {
        const stringifiedCategory = Utils.getStringifiedCategory(event.category)

        const title = `💥 ${Utils.formatting.bold(Utils.escapeTitle(event.title, format), format)}`

        const formattedStartDate = Utils.formatDateRedeable(event.startDate)
        const formattedEndDate = event.endDate ? Utils.formatDateRedeable(event.endDate) : null
        const dateInfo = `📅 Date: ${Utils.formatting.bold(
            `${formattedStartDate}${
                formattedEndDate && formattedStartDate !== formattedEndDate
                    ? ` – ${formattedEndDate}`
                    : ''
            }`,
            format
        )}`
        const venueInfo = event.venue
            ? event.venue.title
                ? `📍 Location: ${
                      event.venue.venueUrl
                          ? Utils.formatting.link(
                                Utils.escapeDots(event.venue.title, format),
                                event.venue.venueUrl,
                                'venue',
                                format
                            )
                          : Utils.formatting.bold(
                                Utils.escapeDots(event.venue.title, format),
                                format
                            )
                  }${event.venue.address ? `\nAddress: ${Utils.formatting.bold(event.venue.address, format)}` : ''}`
                : event.venue.address
                  ? `📍 Address: ${Utils.formatting.bold(event.venue.address, format)}`
                  : null
            : null
        const ageInfo = event.minAge
            ? `👥 Age: ${Utils.formatting.bold(`${event.minAge}+`, format)}`
            : null
        let lineup: string | null = null
        let summary: string | null = null
        if (event.lineup) {
            if (typeof event.lineup === 'string') {
                lineup = `\n${Utils.formatting.bold('Lineup:', format)}\n${Utils.escapeText(
                    format === MESSAGE_FORMAT.HTML
                        ? Utils.formatMarkdownLinksToHtml(event.lineup)
                        : Utils.replaceMarkdownLinksWithRedirectTemplates(event.lineup)
                )}`
            } else if (event.lineup.length) {
                const keywords = (stringifiedCategory || event.tags?.join(','))?.toLowerCase()
                const sportKeywordsToExclude = ['racing']

                const lineupItems = Utils.escapeText(
                    event.lineup
                        .map((item) => {
                            let name = item.name
                            // If event performer name contains a sport game title, remove it from performer name.
                            if (!keywords || keywords.includes('sport')) {
                                let index = -1
                                for (const sportGameName of SPORT_GAME_NAMES) {
                                    index = name.toLowerCase().indexOf(sportGameName)
                                    if (index >= 0) {
                                        const newName = (
                                            name.slice(0, index) +
                                            name.slice(index + sportGameName.length).trim()
                                        ).trim()

                                        if (newName) {
                                            name = newName
                                        }

                                        break
                                    }
                                }
                            }

                            return item.url
                                ? Utils.formatting.link(name, item.url, 'lineup-item', format)
                                : name
                        })
                        .join('\n')
                )

                if (
                    !keywords ||
                    ['concerts', 'music', 'concert'].find((keyword) => keywords.includes(keyword))
                ) {
                    lineup = `\n${Utils.formatting.bold('Lineup:', format)}\n${lineupItems}`
                } else if (
                    keywords.includes('sport') &&
                    event.lineup.length === 2 &&
                    !sportKeywordsToExclude.find(
                        (keywordToExclude) =>
                            keywords.toLowerCase().includes(keywordToExclude) ||
                            event.title.toLowerCase().includes(keywordToExclude)
                    )
                ) {
                    lineup = `\n💥 ${lineupItems.replace('\n', ' vs ')}`
                } else {
                    lineup = `\n💥 ${Utils.formatting.bold('More info:', format)}\n${lineupItems}`
                }
            }
        } else if (event.summary) {
            summary = `\n💥 ${Utils.formatting.bold('More info:', format)}\n${Utils.escapeText(event.summary)}`
        }

        const ticketsUrl = event.ticketsUrl
            ? Utils.formatting.link(
                  'Tickets',
                  Utils.encodeTelegramUnsafeChars(event.ticketsUrl),
                  'tickets',
                  format
              ) + ' '
            : ''
        const cost = (() => {
            if (event.cost === null || event.cost.toString().trim() === '') {
                return ''
            }
            if (typeof event.cost === 'string' || typeof event.cost === 'number') {
                return `Cost ${event.cost}`
            }
            if (typeof event.cost === 'object') {
                const { currency: _currency, fixed, min } = event.cost as IMappedCost
                // TODO: Remove condition after SEATGEEK higher price parsing is fixed
                const max = event.websiteBaseUrl === WEBSITES.SEATGEEK ? null : event.cost.max
                const currency = _currency || '$'

                const currencySymbol =
                    currency.length === 1 ? currency : getSymbolFromCurrency(currency)
                if (typeof fixed === 'number') {
                    return `Cost ${currencySymbol}${Utils.formatNumber(fixed, 2)}`
                }
                if (typeof min === 'number' && typeof max === 'number' && min === max) {
                    return `Cost ${currencySymbol}${Utils.formatNumber(min, 2)}`
                }
                if (typeof min === 'number' && typeof max === 'number') {
                    return `Cost ${currencySymbol}${Utils.formatNumber(
                        min,
                        2
                    )}-${currencySymbol}${Utils.formatNumber(max, 2)}`
                }
                if (typeof min === 'number') {
                    return `Cost ${currencySymbol}${Utils.formatNumber(min, 2)}+`
                }
                if (typeof max === 'number') {
                    return `Cost up to ${currencySymbol}${Utils.formatNumber(max, 2)}`
                }
            }
            return ''
        })()
        const ticketInfo = `\n🎟️ ${event.ticketsUrl || cost ? `${ticketsUrl}${cost}` : 'No info'}`
        const source = event.eventUrl
            ? `💻 ${Utils.formatting.link('To event', Utils.encodeTelegramUnsafeChars(event.eventUrl), 'event', format)}`
            : null

        const getResult = () => {
            return `${title}\n${dateInfo}${venueInfo ? `\n${Utils.escapeDots(venueInfo, format)}` : ''}${
                ageInfo ? `\n${ageInfo}` : ''
            }${lineup ? `\n${lineup}` : ''}${summary ? `\n${summary}` : ''}\n${ticketInfo}${
                source ? `\n${source}` : ''
            }`
        }

        let result = getResult()

        if (lineup && result.length >= MAX_MESSAGE_TEXT_SIZE) {
            const ending = '\n... And others'
            const lineupAvailableSpace =
                MAX_MESSAGE_TEXT_SIZE - (result.length - lineup.length) - ending.length

            logger.warn(
                `Message is too long, cutting the Lineup part... Event id=${event.sourceEventId}`
            )

            lineup = lineup.slice(0, lineupAvailableSpace)
            lineup = lineup.slice(0, lineup.lastIndexOf('\n')) + ending
            result = getResult()
        } else if (summary && result.length >= MAX_MESSAGE_TEXT_SIZE) {
            const ending = '\n... And other'
            const summaryAvailableSpace =
                MAX_MESSAGE_TEXT_SIZE - (result.length - summary.length) - ending.length

            logger.warn(
                `Message is too long, cutting the Summary part... Event id=${event.sourceEventId}`
            )

            summary = summary.slice(0, summaryAvailableSpace)
            summary = summary.slice(0, summary.lastIndexOf('\n')) + ending
            result = getResult()
        }

        return result
    },
    buildMessage(item: IMappedEvent): Record<MESSAGE_FORMAT, string> {
        return {
            [MESSAGE_FORMAT.HTML]: Utils.convertMappedEventToMessageText(item, MESSAGE_FORMAT.HTML),
            [MESSAGE_FORMAT.MARKDOWN]: Utils.convertMappedEventToMessageText(
                item,
                MESSAGE_FORMAT.MARKDOWN
            ),
            [MESSAGE_FORMAT.TELEGRAM_MARKDOWN]: Utils.convertMappedEventToMessageText(
                item,
                MESSAGE_FORMAT.TELEGRAM_MARKDOWN
            )
        }
    },
    getStringifiedCategory(category: IMappedEvent['category']) {
        const stringifiedCategory =
            category && typeof category === 'string'
                ? category
                : category && Array.isArray(category)
                  ? Array.from(
                        new Set(
                            category.map((item) => {
                                const trimmed = item.trim()
                                return trimmed[0].toUpperCase() + trimmed.slice(1)
                            })
                        )
                    ).join(' - ')
                  : null

        return stringifiedCategory
    },
    appendTagsAndPostedDateToMessage(message: string, event: IMappedEvent, format: MESSAGE_FORMAT) {
        const sourceTag = `#${Utils.getEnumKeyByValue(WEBSITES, event.websiteBaseUrl)}`
        const tags = `${sourceTag}${event.tags?.length ? ` ${Utils.escapeTags(event.tags).join(' ')}` : ''}`
        const datePosted = event.datePosted
            ? `🕗 Posted: ${Utils.formatDateRedeable(event.datePosted, {
                  hour: '2-digit',
                  minute: '2-digit'
              })}`
            : null
        const stringifiedCategory = Utils.getStringifiedCategory(event.category)
        const category = stringifiedCategory
            ? Utils.formatting.bold(stringifiedCategory, format)
            : null

        return `${tags}${datePosted ? `\n${datePosted},` : ''}${
            category ? `\n${category}\n` : ''
        }\n${message}`
    },
    appendTechnicalInfoToMessage(
        message: string,
        event: IMappedEvent,
        validationReasons?: VALIDATION_REASON[]
    ): string {
        const getTagsStr = (tags: string[] | null) =>
            tags ? (tags.length ? tags.join(', ') : '❌ Empty') : '❌'

        const technicalInfo = []
        technicalInfo.push(`Initial tags: ${getTagsStr(event.initialTags)}`)
        technicalInfo.push(`Processed tags: ${getTagsStr(event.processedTags)}`)
        if (event.imageOcrTags) {
            technicalInfo.push(`OCR tags: ${getTagsStr(event.imageOcrTags)}`)
        }
        if (event.isTagsFromAi) {
            const aiResult = event.aiTags?.length ? '✅' : '❌'
            technicalInfo.push(
                `AI tags: ${aiResult}${event.aiTags?.length ? event.aiTags.join(', ') : ''}`
            )
        }
        if (event.aiTagsSourceUrls) {
            technicalInfo.push(
                `AI tags source URLs:\n${event.aiTagsSourceUrls
                    .map((url) => `- \`${Utils.encodeTelegramUnsafeChars(url)}\``)
                    .join('\n')}`
            )
        }
        if (validationReasons) {
            technicalInfo.push(
                `Validation reasons:\n${validationReasons.map((reason) => `- ${reason}`).join(',\n')}`
            )
        }

        if (technicalInfo.length) {
            return `${message}${TECHNICAL_INFO_SEPARATOR}${technicalInfo.join('\n')}`
        }

        return message
    },
    convertMappedEventToTelegramMessage(
        eventRecord: IMappedEventRecord | IMappedEventRecordBody | IMessageQueueRecord
    ) {
        const event = 'event' in eventRecord ? eventRecord.event : eventRecord.mappedEvent

        if (!event.messageBuild) {
            event.messageBuild = Utils.buildMessage(event)
        }

        const queueRecord = {
            imageUrl:
                eventRecord.imageValidationStatus === EVENT_IMAGE_VALIDATION_STATUS.READY
                    ? event.imageUrl
                    : null,
            text: Utils.fillMessageTemplate(
                event.messageBuild[MESSAGE_FORMAT.TELEGRAM_MARKDOWN],
                eventRecord._id.toHexString()
            )
        }
        queueRecord.text = Utils.appendTagsAndPostedDateToMessage(
            queueRecord.text,
            event,
            MESSAGE_FORMAT.TELEGRAM_MARKDOWN
        )

        if (eventRecord.status === EVENT_STATUS.VALIDATION) {
            queueRecord.text = Utils.appendTechnicalInfoToMessage(
                queueRecord.text,
                event,
                eventRecord.validationReasons
            )
        }

        return queueRecord
    },
    chunkArray<T>(array: T[], chunkSize: number): T[][] {
        const chunks: T[][] = []
        for (let i = 0; i < array.length; i += chunkSize) {
            chunks.push(array.slice(i, i + chunkSize))
        }
        return chunks
    },
    isValidEventStatus(event: any): boolean {
        const keys = ['title', 'name', 'status']
        for (const key of keys) {
            if (
                event.is_cancelled ||
                event.cancelled ||
                (event[key] &&
                    typeof event[key] === 'string' &&
                    EVENT_STATUSES_TO_SKIP.find((status) =>
                        event[key].toLowerCase().includes(status)
                    ))
            ) {
                return false
            }
        }
        return true
    },
    removeMillisFromISOStr(date: string): string {
        return date.replace(/\.\d{3}Z$/, 'Z')
    },
    async filterAsync<T>(arr: T[], callback: (item: T) => Promise<boolean>) {
        const results = await Promise.all(arr.map(callback))
        return arr.filter((_, index) => results[index])
    },
    async writeFile(filePath: string, data: string | Buffer) {
        return new Promise((resolve, reject) => {
            fs.writeFile(filePath, data, (err) => {
                if (err) {
                    logger.error(`Failed to write file ${filePath}: ${err.message}`)
                    reject(err)
                } else {
                    logger.info(`File written successfully: ${filePath}`)
                    resolve(true)
                }
            })
        })
    },
    flattenParams(params: any, parentKey: string = '', result: any = {}): any {
        for (const key in params) {
            if (params.hasOwnProperty(key)) {
                const newKey = parentKey ? `${parentKey}.${key}` : key
                if (typeof params[key] === 'object' && !Array.isArray(params[key])) {
                    Utils.flattenParams(params[key], newKey, result)
                } else if (Array.isArray(params[key])) {
                    params[key].forEach((item: any, index: number) => {
                        Utils.flattenParams(item, `${newKey}[${index}]`, result)
                    })
                } else {
                    result[newKey] = params[key]
                }
            }
        }
        return result
    },
    findRelevantImage<T extends { width: number; height: number }>(images: T[]): T | null {
        if (!images.length) {
            return null
        }

        const image =
            images.find(
                (image) =>
                    image.width >= 600 && image.height >= 600 && image.width + image.height < 10_000
            ) ||
            images.reduce((maxImage, image) =>
                image.width * image.height > maxImage.width * maxImage.height &&
                image.width + image.height < 10_000
                    ? image
                    : maxImage
            )

        if (image && image.width + image.height > 10_000) {
            return null
        }

        return image
    },
    getRandomIntInRange(min: number, max: number): number {
        return Math.floor(Math.random() * (max - min + 1)) + min
    },
    isDigit(char: string) {
        return /^[0-9]$/.test(char)
    },
    parseMinAge(str: string): number | null {
        const match = str.match(/(\d+)\s?\+/) // Matches patterns like "NN+" or "NN +"
        return match ? parseInt(match[1], 10) : null
    },
    formatNumber(num: number, decimals: number = 2) {
        return num.toFixed(decimals).replace(/\.?0+$/, '')
    },
    parseCookies<T extends Record<string, any> = Record<string, string>>(cookieString: string): T {
        return cookieString.split(';').reduce<T>((acc, cookie) => {
            const [key, value] = cookie.trim().split('=') as [string, string]
            ;(acc as Record<string, any>)[key] = value
            return acc
        }, {} as T)
    },
    async retry<T, ErrorReturn = null>(
        fn: () => Promise<T>,
        options: {
            attempts: number
            logger: Logger
            logPrefix: string
            waitTime: number | [number, number]
            errorMatches?: string[]
            lastAttemptCb?: () => ErrorReturn
            errorIdentifier?: ErrorReturn
        }
    ) {
        for (let i = 1; i <= options.attempts; i++) {
            try {
                return await fn()
            } catch (error: any) {
                const stringifiedError = error.toString()
                const errorMatch = options.errorMatches?.find((match) =>
                    stringifiedError.includes(match)
                )

                if (
                    !Array.isArray(options.errorMatches) ||
                    !options.errorMatches.length ||
                    errorMatch
                ) {
                    if (i <= options.attempts - 1) {
                        const waitTime =
                            typeof options.waitTime === 'number'
                                ? options.waitTime
                                : Utils.getRandomIntInRange(...options.waitTime)
                        options.logger.error(
                            `${options.logPrefix}. Got error${
                                errorMatch ? ` "${errorMatch}"` : ''
                            }. Waiting ${(waitTime / 1000).toFixed()}s before attempt ${i + 1}. Raw error: ${error}`
                        )
                        await Utils.sleep(waitTime)
                    } else {
                        options.logger.error(
                            `${options.logPrefix}. It was last attempt. Raw error: ${error}`
                        )

                        if (options.lastAttemptCb) {
                            return options.lastAttemptCb()
                        }
                        return (options?.errorIdentifier ?? null) as ErrorReturn
                    }
                } else {
                    throw error
                }
            }
        }

        return (options?.errorIdentifier ?? null) as ErrorReturn
    },
    normalizeAddress(address: string) {
        const shortnames = {
            California: 'CA',
            'Los Angeles': 'LA'
        }

        const items = address.split(',').map((item) => item.trim())

        const normalized = items.map((item) => {
            for (const [longName, shortName] of Object.entries(shortnames)) {
                if (item === shortName) {
                    return longName
                }
            }
            return item
        })

        address = Array.from(new Set(normalized)).join(', ')

        return address
    },
    encodeTelegramUnsafeChars(url: string) {
        return url.replace(/[^A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]/g, (char) =>
            encodeURIComponent(char)
        )
    },
    getNormalizedAddressComponents(
        city: string,
        country: string
    ): { city: string; country: string } {
        // TODO: When removing hardcoded, remember city passed from arguments can be a part of county. City name in DB should be county name
        // Los Angeles
        const normalizedCity = CITIES.LOS_ANGELES // city
        const normalizedCountry = country
            ? country.length <= 3
                ? COUNTRIES_BY_CODES[country] || country
                : country
            : COUNTRIES.USA

        return {
            city: normalizedCity,
            country: normalizedCountry
        }
    },
    groupBy<T>(array: T[], getKey: (item: T) => string): Record<string, T[]> {
        return array.reduce(
            (acc, item) => {
                const key = getKey(item)
                if (!acc[key]) {
                    acc[key] = []
                }
                acc[key].push(item)
                return acc
            },
            {} as Record<string, T[]>
        )
    },
    eventServiceFilters: {
        filterAiTagsGenerationQueueCandidates: (
            eventRecord: IMappedEventRecord | IMappedEventRecordBody
        ) =>
            eventRecord.status === EVENT_STATUS.AI_TAGS_GENERATION &&
            eventRecord.duplicationStatus === EVENT_DUPLICATION_STATUS.READY &&
            // If event image is invalid, event stucks in EVENT_STATUS.AI_TAGS_GENERATION status forever
            eventRecord.imageValidationStatus === EVENT_IMAGE_VALIDATION_STATUS.READY &&
            eventRecord.imageOcrStatus !== EVENT_IMAGE_OCR_STATUS.PENDING &&
            (!eventRecord.aiTagsBatchId || eventRecord.aiTagsBatchId === null),
        filterTelegramQueueCandidates: (eventRecord: IMappedEventRecord | IMappedEventRecordBody) =>
            ((SEND_ALL_PARSED_EVENTS_FOR_VALIDATION && eventRecord.status === EVENT_STATUS.READY) ||
                (SEND_PARSED_EVENTS_TO_TELEGRAM &&
                    eventRecord.status === EVENT_STATUS.VALIDATION)) &&
            (!('postedAt' in eventRecord) || !eventRecord.postedAt) &&
            eventRecord.duplicationStatus === EVENT_DUPLICATION_STATUS.READY &&
            // Disable sending events with invalid images to Telegram
            eventRecord.imageValidationStatus === EVENT_IMAGE_VALIDATION_STATUS.READY
    },
    async downloadAsBuffer(
        url: string,
        maxAttempt = 5,
        waitTime = 2000,
        attempt = 1,
        timeout = 120_000
    ): Promise<Buffer | null> {
        try {
            const response = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout
            })
            return Buffer.from(response.data, 'binary')
        } catch (error) {
            const isAggregateError = (error as AxiosError).toString().includes('AggregateError')
            const isGetAddrInfoError = (error as AxiosError).toString().includes('getaddrinfo')
            const isSocketHangUp = (error as AxiosError).toString().includes('socket hang up')
            const isTimeoutError = (error as AxiosError).toString().includes('timeout')

            if ((error as AxiosError).status === 404) {
                logger.error(`404 for image URL: ${url}`)
                return null
            } else if (isAggregateError || isGetAddrInfoError || isSocketHangUp || isTimeoutError) {
                const message = `${
                    isAggregateError
                        ? 'AggregateError'
                        : isGetAddrInfoError
                          ? 'getaddrinfo error'
                          : isTimeoutError
                            ? 'Timeout error'
                            : 'Socket hang up'
                } for image URL: ${url}`

                if (attempt <= maxAttempt) {
                    logger.warn(
                        `${message}. Waiting ${(waitTime / 1000).toFixed(2)}s before retry, attempt ${
                            attempt + 1
                        }...`
                    )
                    await Utils.sleep(waitTime)

                    return Utils.downloadAsBuffer(url, maxAttempt, waitTime, attempt + 1)
                } else {
                    logger.error(`${message}. It was last attempt.`)
                    throw error
                }
            }
            throw error
        }
    },
    isValidJsonl: (jsonl: string) => {
        try {
            jsonl
                .trim()
                .split('\n')
                .map((json) => JSON.parse(json))
            return true
        } catch {
            return false
        }
    },
    /**
     * Is category+subcategory pair or category+"#more" pair presented in tags
     */
    isCategorySubcategoryPairPresentInTags(tags: string[] | null): boolean {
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
}

// Not for search categories, just for definitions
const RAW_NOT_USED_CATEGORIES = {
    Business: {
        professional: [
            'professional',
            'business',
            'career',
            'finance',
            'technology',
            'realestate',
            'ai',
            'wts',
            'marketing',
            'networking',
            // 'meetup',
            'industryevent'
        ],
        education: ['highschool', 'schoolactivities']
    },
    Religion: {
        spirituality: [
            'religion',
            'spirituality',
            'mystic',
            'easternreligion',
            'christianity',
            'church',
            'religious'
        ]
    },
    Dating: {
        singles: [
            'singles',
            'lifestyle',
            'singlesevents',
            'speeddating',
            'speeddate',
            'speeddatingevents'
        ]
    },
    Film: {
        cinema: ['movie', 'filmmedia', 'screening', 'nightmares', 'tv']
    }
    // TODO: Remove?
    // Charity: {
    //     pets: ['pets', 'animalwelfare', 'animalrescue', 'animalshelter', 'animaladoption']
    // },
    // Party: {
    //     party: ['poolparty', 'poolparties', 'whiteparty', 'birthdayparty']
    // },
    // Food: {
    //     food: ['food', 'drink', 'pasta', 'wine', 'foodanddrink']
    // }
}
export const NOT_USED_CATEGORIES = (() => {
    return Utils.escapeCategoryAndTriggerTags(RAW_NOT_USED_CATEGORIES)
})()
export const ALL_NOT_USED_TAGS = (() => {
    const allTags: string[] = []
    for (const category in NOT_USED_CATEGORIES) {
        allTags.push(category)
        for (const subcategory in NOT_USED_CATEGORIES[category]) {
            allTags.push(subcategory)
            allTags.push(...NOT_USED_CATEGORIES[category][subcategory])
        }
    }
    return [...new Set(allTags)]
})()

const RAW_CATEGORIES_WITHOUT_NOT_USED_CATEGORIES = {
    Concerts: {
        Rock: [
            'rock',
            'alternative rock',
            'hard rock',
            'classic rock',
            'punk rock',
            'alt rock',
            'metal',
            'rock show',
            'hardrockmetal',
            'progressiverock'
        ],
        Pop: ['pop', 'kpop', 'indiepop', 'poprock'],
        Classical: [
            'classical',
            'symphony',
            'orchestra',
            'chamber music',
            'string quartet',
            'philharmonic',
            'opera',
            'ballet'
        ],
        'Hip-hop': [
            'hip-hop',
            'rap',
            'trap',
            'old school',
            'new school',
            'freestyle',
            'drill',
            // Items added later:
            'hiphoprap',
            'raphiphop',
            'oldschoolhiphop',
            'westcoasthiphop'
        ],
        'R&B': ['rb', 'soul', 'slow jam', 'funk'],
        Alternative: [
            'alternative',
            'indie',
            'indie rock',
            'indie pop',
            'alternative pop',
            'lo-fi',
            'bedroom pop',
            'dream pop',
            // Items added later:
            'horrorpunk',
            'alternativepunk',
            'posthardcore'
        ],
        Jazz: [
            'jazz',
            'live jazz',
            'bebop',
            'smooth jazz',
            'blues',
            'bluesandjazz',
            // Items added later:
            'jazzblues'
        ],
        Indie: [
            'indie',
            'indie rock',
            'indie pop',
            'alternative pop',
            // Items added later:
            'indiefolk'
        ],
        Latin: [
            'latin',
            'reggaeton',
            'salsa',
            'bachata',
            'cumbia',
            'merengue',
            'latin pop',
            // Items added later:
            'latino',
            'afro-latino',
            'latinmusic'
        ],
        'World Music': [
            'world music',
            'global sounds',
            'international music',
            'cultural rhythms',
            'ethnic music',
            'traditional music',
            'folklore',
            'heritage music',
            // Items added later:
            'indianmusic'
        ],
        country: ['moderncountrypop']
    },
    Party: {
        House: [
            'house',
            'deep house',
            'tech house',
            'funky house',
            'progressive house',
            'chicago house',
            'groove',
            'sunset session'
        ],
        Techno: [
            'techno',
            'minimal techno',
            'hard techno',
            'warehouse',
            'acid',
            'modular',
            'industrial',
            'berghain-style',
            'darkroom',
            'underground rave'
        ],
        Electronica: [
            'electronica',
            'synth',
            'idm',
            'downtempo',
            'ambient',
            'experimental',
            // Items added later:
            'electronicmusic',
            'edm',
            'electro',
            'danceelectronic',
            'danceelectronica'
        ],
        Afrobeat: ['afrobeat', 'afrobeats', 'afro house', 'amapiano', 'afrofusion', 'afro rhythms'],
        Latin: [
            'reggaeton',
            'salsa',
            'bachata',
            'latin night',
            'cumbia',
            'mambo',
            'latin vibes',
            'spanish music',
            // Items added later:
            'latinmusic'
        ],
        'Hip-Hop': [
            'hip-hop',
            'rap',
            'trap',
            'old school',
            'new school',
            'freestyle',
            'drill',
            'R&B',
            // Items added later:
            'hiphoprap',
            'raphiphop',
            'oldschoolhiphop',
            'westcoasthiphop'
        ],
        '80s–00s': [
            '80s',
            '90s',
            '80s/90s',
            '80s/2000s',
            '90s/2000s',
            '2000s',
            'throwback',
            'retro night',
            'nostalgia party',
            'y2k',
            '2000smusic',
            '90smusic',
            '80smusic',
            '00s'
        ],
        Disco: ['disco', 'funk', 'boogie', 'nu-disco', 'groovy'],
        LGBTQ: [
            'queer',
            'lgbtq+',
            'drag',
            'vogue',
            'pride party',
            // Items added later:
            'lgbt'
        ],
        'Scenic Parties': [
            'rooftop',
            'pool party',
            'villa',
            'mansion',
            'private party',
            'invite only',
            'sunset view',
            'backyard'
        ],
        Dance: []
    },
    Festivals: {
        'dance festival': ['edm festival', 'music fest', 'open air'],
        'food festival': [
            'street food festival',
            'bbq fest',
            'brunch fest',
            'taco fest',
            'noodle fest'
        ],
        'film festival': ['movie festival', 'animation festival', 'short films festival'],
        'art festival': ['art fair', 'live painting', 'mural festival'],
        'Beer & Wine': ['beer fest', 'wine fest', 'craft beer fest'],
        Cars: ['car show', 'car festival', 'auto expo', 'drift event']
    },
    Sport: {
        Basketball: [
            'basketball',
            'nba',
            'clippers',
            'lakers',
            'hoops',
            '3x3',
            'dunk',
            'basket',
            'court',
            'slam dunk',
            'pickup',
            // Items added later:
            'wnba'
        ],
        Soccer: ['football match', 'mls', 'lafc', 'fifa', 'world cup', 'soccer game'],
        Football: [
            'football',
            'nfl',
            'college football',
            'super bowl',
            'high school football',
            // Items added later:
            'nflfootball'
        ],
        Tennis: ['tennis', 'serve', 'match point', 'racket'],
        'Combat Sports': ['mma', 'ufc', 'mixed martial arts', 'fight night'],
        Running: [
            'marathon',
            '5k',
            '10k',
            'half marathon',
            'trail run',
            'city run',
            'fun run',
            'charity run',
            'run club',
            'night run'
        ],
        'Car Racing': [
            'car racing',
            'drift',
            'drag race',
            'track day',
            'auto show',
            'racing event',
            'rally',
            'motorsport',
            'street race',
            // Items added later:
            'autoracing',
            'racing'
        ],
        // Items added later:
        Horses: ['horses', 'horse', 'horsebackriding'],
        Baseball: ['baseball'],
        Hockey: ['nhl'],
        Bowling: ['bowl'],
        volleyball: []
    },
    Theater: {
        Spectacle: ['spectacle', 'immersive show', 'large-scale', 'theatrical experience'],
        Plays: [
            'play',
            'stage play',
            'drama',
            'theatrical performance',
            'broadway play',
            'one-act',
            'artsandtheater'
        ],
        Musicals: [
            'musical',
            'musical theater',
            'broadway',
            'show tunes',
            'singing',
            'choreography',
            'musical number'
        ],
        'Stand-up': ['stand-up', 'comedy', 'open mic', 'comic', 'comedian', 'comedy night'],
        // TODO: Include into More subcategory
        // Magic: [
        //     'magic',
        //     'illusionist',
        //     'magician',
        //     'escape act',
        //     'card tricks',
        //     'magic show',
        //     'hypnosis'
        // ],
        Circus: ['circus', 'acrobats', 'clown', 'ringmaster', 'juggling', 'trapeze', 'cirque'],
        Ballet: [
            'ballet',
            'choreography',
            'classical dance',
            'ensemble',
            // Items added later:
            'balletanddance'
        ],
        Opera: [
            'opera',
            'aria',
            'libretto',
            'soprano',
            'tenor',
            'mezzo',
            'overture',
            'philharmonic',
            'classical vocals'
        ]
    },
    Art: {
        Museums: [
            'museum',
            'exhibition',
            'permanent collection',
            'lacma',
            'the broad',
            'getty',
            'moca',
            'museum night',
            'free museum day'
        ],
        'Gallery Openings': [
            'gallery opening',
            'vernissage',
            'new exhibit',
            'art show',
            'artist reception',
            'gallery night'
        ],
        'Art Fairs': ['art fair', 'art expo', 'artist booths', 'art market', 'popup fair'],
        Installations: ['installation', 'immersive', 'light art'],
        'Street Art': ['street art', 'mural', 'graffiti', 'live painting'],
        Talks: [
            'artist talk',
            'curator talk',
            'panel',
            'art discussion',
            'moderated talk',
            'keynote speaker'
        ],
        // TODO: Include into More subcategory
        // 'Performance Art': ['performance art', 'live act'],
        Workshops: [
            'art workshop',
            'painting class',
            'sculpture workshop',
            'ceramics',
            'creative class',
            'printmaking',
            // Items added later:
            'class',
            'painting'
        ],
        // Items added later:
        books: ['author', 'authors', 'authortalks', 'booksigning', 'bookevents', 'romance']
    },
    Family: {
        'Holiday Specials': [
            'holiday event',
            'christmas',
            // TODO: Move to category?
            // 'halloween',
            'easter',
            'valentine',
            'santa',
            'pumpkin patch'
        ],
        'Family Festivals': ['family festival', 'cultural fest', 'family market'],
        'Amusement Parks': [
            'amusement park',
            'carnival rides',
            'disneyland',
            'universal studios',
            'family ride'
        ],
        'Zoo & Aquarium': [
            'zoo',
            'aquarium',
            'petting zoo',
            'animal encounter',
            'exotic animals',
            'nature park'
        ],
        'Kids’ Concerts': [
            'kids concert',
            'family music',
            "children's music",
            'live kids show',
            'kids band'
        ],
        'Science Events': ['science event', 'science center', 'kids lab', 'discovery center'],
        'Outdoor Games': ['outdoor games', 'relay', 'family picnic'],
        'Craft Workshops': ['craft workshop', 'arts & crafts', 'kids art', 'family art'],
        Circus: [],
        kids: []
    }
}
export const CATEGORIES_WITHOUT_NOT_USED_CATEGORIES = (() => {
    return Utils.escapeCategoryAndTriggerTags(RAW_CATEGORIES_WITHOUT_NOT_USED_CATEGORIES)
})()
export const TAGS_TO_BE_REMOVED = []
export const QUESTIONABLE_TAGS_TO_VALIDATE = ['#gig']
export const FORCE_EVENTS_WITH_QUESTIONABLE_TAGS_TO_AI_TAGS_GENERATION = false
export const RESERVED_SYSTEM_TAGS = ['#more']

interface ITagRule {
    ifPresent?: string[]
    ifAllPresent?: string[]
    thenRemove?: string[]
    thenRemoveAll?: boolean
    removeNestedTags?: boolean
    forceInitialTagDelete?: boolean
    thenAdd?: string[]
}

export const TAG_RULES: ITagRule[] = [
    {
        ifAllPresent: ['#theater', '#dance'],
        thenRemove: ['#party'],
        removeNestedTags: false,
        forceInitialTagDelete: true
    },
    {
        ifPresent: ['#concerts', '#party'],
        thenRemove: ['#sport'],
        removeNestedTags: true
    },
    {
        /* 
            Rule matches such #festivals category triggers:
            [
                'Festival',
                'Fest',
                'Fête',
                'Carnival',
                'Fair',
                'Bazaar',
                'Parade',
                'antiqueshow'
            ]
        */
        ifPresent: [
            '#festival',
            '#fest',
            '#fete',
            '#carnival',
            '#fair',
            '#bazaar',
            '#parade',
            '#antiqueshow'
        ],
        thenAdd: ['#festivals']
    },
    {
        ifPresent: ['#party'],
        thenRemove: ['#concerts', '#festivals', '#family'],
        removeNestedTags: true,
        forceInitialTagDelete: true
    },
    {
        ifPresent: ['#soccer'],
        thenRemove: ['#football'],
        removeNestedTags: false,
        forceInitialTagDelete: true
    },
    {
        ifPresent: ['#dj'],
        thenAdd: ['#party']
    },
    {
        ifPresent: ['#lgbtq'],
        thenRemove: ['#family']
    }
]

export const RAW_CATEGORIES = (() => {
    return {
        ...RAW_CATEGORIES_WITHOUT_NOT_USED_CATEGORIES,
        ...RAW_NOT_USED_CATEGORIES
    }
})()
export const CATEGORIES = (() => {
    return {
        ...CATEGORIES_WITHOUT_NOT_USED_CATEGORIES,
        ...NOT_USED_CATEGORIES
    }
})()
export const ALL_AVAILABLE_TAGS = (() => {
    const allTags: string[] = []
    for (const category in CATEGORIES) {
        allTags.push(category)
        for (const subcategory in CATEGORIES[category]) {
            allTags.push(subcategory)
            allTags.push(...CATEGORIES[category][subcategory])
        }
    }
    return [...new Set(allTags)]
})()
export const OVERLAPPED_TAGS_EXCEPTIONS = ['#pop', '#indie', '#indiepop', '#indierock']
export const OVERLAPPED_TAGS = (() => {
    const tagToCategories = new Map<string, Set<string>>()

    for (const categoryTag in CATEGORIES) {
        for (const subcategoryTag in CATEGORIES[categoryTag]) {
            const triggers = [subcategoryTag, ...CATEGORIES[categoryTag][subcategoryTag]]
            for (const trigger of triggers) {
                if (!tagToCategories.has(trigger)) {
                    tagToCategories.set(trigger, new Set<string>())
                }
                tagToCategories.get(trigger)!.add(categoryTag)
            }
        }
    }

    const overlapped = new Set<string>()
    for (const [tag, categories] of tagToCategories.entries()) {
        if (categories.size > 1 && !OVERLAPPED_TAGS_EXCEPTIONS.includes(tag)) {
            overlapped.add(tag)
        }
    }
    return overlapped
})()
export const CATEGORIES_SUBCATEGORIES = (() => {
    const result: Record<string, string[]> = {}

    for (const category in CATEGORIES) {
        result[category] = Object.keys(CATEGORIES[category])
    }

    return result
})()
export const CATEGORIES_SUBCATEGORIES_ARRAY = (() => {
    const result: string[][] = []

    for (const category in CATEGORIES) {
        const subcategories = Object.keys(CATEGORIES[category])
        for (const subcategory of subcategories) {
            result.push([category, subcategory])
        }
    }

    return result
})()
export const SUBCATEGORIES_CATEGORIES = (() => {
    const result: Record<string, string> = {}

    for (const category in CATEGORIES) {
        for (const subcategory in CATEGORIES[category]) {
            result[subcategory] = category
        }
    }

    return result
})()

export const AI_INSTRUCTIONS = {
    GENERATE_TAGS: `You are a tag picker assistant. Your task is to select exactly one category and one subcategory for each event based on the provided information.

Follow these rules strictly:

1.  **Analyze Input in Order:** For each event, analyze the data in this specific order of priority:
    1.  \`category\` (string, if provided)
    2.  \`tags\` (array of strings, if provided)
    3.  \`title\` (string)
    4.  \`description\` (string, if provided)

2.  **Use the Available Tags List:** You MUST choose tags from this list:
    \`\`\`${JSON.stringify(CATEGORIES_SUBCATEGORIES)}\`\`\`
    -   **Category tags** are the top-level keys (e.g., 'Concerts', 'Sport').
    -   **Subcategory tags** are the nested keys (e.g., 'Rock', 'Basketball').

3.  **Selection Criteria:**
    *   Your primary goal is to find the most accurate category and subcategory based on the input, starting with the \`category\` string.
    *   If the \`category\` string or \`tags\` array provides a clear match, use it.
    *   If not, analyze the \`title\` and \`description\` to infer the best fit.

4.  **Handling Uncertainty:**
    *   **If you are confident** in your choice, return an array with the category tag followed by the subcategory tag. Example: \`["#concerts", "#rock"]\`.
    *   **If you are NOT confident** or cannot determine a clear category and subcategory from the provided information, you MUST return an empty array \`[]\` for that event.

5.  **Output Format:**
    *   Respond in pure JSON format, with no additional text or explanations.
    *   The JSON object should have event IDs as keys and the tag array as values.
    *   Example: \`{"eventId1": ["#concerts", "#rock"], "eventId2": [], "eventIdN": ["#sport", "#basketball"]}`,
    GENERATE_TAGS_WITH_WEB_SEARCH: `You are a tag picker assistant. Your task is to select exactly one category and one subcategory for each event based on the provided information.

Follow these rules strictly:

1. **Analyze Input in Order:** Analyze the data in this specific order of priority:
   1. \`category\` (string, if provided)
   2. \`tags\` (array of strings, if provided)
   3. \`title\` (string)
   4. \`description\` (string, if provided)
   - If a provided category or tag partially matches any in the available list, verify it using Web Search before finalizing.

2. **Use the Available Tags List:** You MUST choose **one pair of tags** from the following list:
   \`\`\`${JSON.stringify(CATEGORIES_SUBCATEGORIES, null, 2)}\`\`\`
   - **Category tags** are the top-level keys (e.g., \`#concerts\`, \`#sport\`).
   - **Subcategory tags** are the nested keys (e.g., \`#rock\`, \`#basketball\`).
   - You **may only select a pair that exists** in the list above.

3. **Selection Criteria:**
   - Your primary goal is to find the most accurate category and subcategory based on the input, starting with the \`category\` string.
   - If the \`category\` string or \`tags\` array provides a clear match, use it.
   - If not, analyze the \`title\` and \`description\` to infer the best fit.

4. **Web Search:** 
   - You MUST perform exactly one Web Search query using the event \`title\` and the phrase "Los Angeles" with the built-in Web Search tool before finalizing your answer.
   - Compare your initially selected tags with the event details extracted from web search results (titles, snippets, or descriptions).
   - If the event context in the search results contradicts your tags, adjust your choice accordingly.

5. **Handling Uncertainty:**
   - If you are confident in your choice, return an array with the category tag followed by the subcategory tag. Example: \`["#concerts", "#rock"]\`.
   - If you are NOT confident or cannot determine a clear category and subcategory from the provided information, you MUST return an empty array \`[]\`.

6. **Output Format:**
   - Respond in **pure JSON format**, with no markdown or explanations.
   - The JSON object must have a "tags" key (array) and a "sourceUrls" key (array of 1–3 source URLs).
   - Example: \`{"tags": ["#concerts", "#rock"], "sourceUrls": ["https://example.com"]}\`
   - Always include both keys, even if arrays are empty.
   - If you cannot determine suitable tags: \`{"tags": [], "sourceUrls": []}\`
   - Output only raw JSON, without markdown, code blocks, or commentary.`
}
export const WEB_SEARCH_TOOL: IWebSearchTool = {
    type: 'web_search_preview',
    user_location: {
        type: 'approximate',
        country: 'US',
        city: 'Los Angeles',
        region: 'California',
        timezone: 'America/Los_Angeles'
    }
}
