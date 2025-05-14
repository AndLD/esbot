import moment from 'moment-timezone'
import {
    EVENT_STATUSES_TO_SKIP,
    MAX_MESSAGE_CAPTION_SIZE,
    SPORT_GAME_NAMES,
    WEBSITES
} from './constants'
import { IMappedCost, IMappedEvent } from './interfaces/events'
import getSymbolFromCurrency from 'currency-symbol-map'
import { getLogger } from './logger'
import { deburr } from 'lodash'
import { Logger } from 'log4js'

const logger = getLogger('utils/utils')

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
    formatDateAndTimeToISOString(dateStr: string, timeStr: string, timezone: string) {
        return moment.tz(`${dateStr} ${timeStr}`, 'YYYY-MM-DD HH:mm', timezone).toISOString()
    },
    // Format local date YYYY-MM-DD to ISO
    formatDateShortToISOString(dateStr: string) {
        return moment.tz(dateStr, 'YYYY-MM-DD', 'America/Los_Angeles').toISOString()
    },
    // Format ISO to local "YYYY-MM-DDTHH:mm:ss"
    formatDateISOToLocal(dateStr: string, timezone: string) {
        return moment.tz(dateStr, timezone).format('YYYY-MM-DDTHH:mm:ss')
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
    getEnumKeyByValue(enumObj: any, value: string): string | undefined {
        return Object.keys(enumObj).find((key) => enumObj[key] === value)
    },
    escapeSpecialChars(str: string) {
        return deburr(str)
    },
    escapeTitle(str: string) {
        return Utils.escapeText(str).replace(/([()[]])/g, '\\$1')
    },
    escapeText(str: string) {
        return Utils.escapeSpecialChars(str.replace(/([_`~])/g, '\\$1').replace(/\*/g, ''))
    },
    escapeTags(tags: string[]) {
        return Array.from(
            new Set(
                tags
                    .map((item) => {
                        // Skip tag which starts with number
                        if (Utils.isDigit(item[0])) {
                            return ''
                        }

                        const unified = Utils.escapeSpecialChars(
                            item.replace(/([_`~\s.,!?\-])/g, '')
                        ).toLowerCase()

                        if (unified.length === 3) {
                            return unified.replace('&', '')
                        }

                        return unified.split('&')
                    })
                    .flat()
                    .filter((item) => item)
                    .map((item) => item.split('/'))
                    .flat()
                    .map((item) => (item.startsWith('#') ? item : `#${item}`))
            )
        )
    },
    convertMappedEventToMarkdown(event: IMappedEvent) {
        const sourceTag = `#${Utils.getEnumKeyByValue(WEBSITES, event.websiteBaseUrl)}`
        const tags = `${sourceTag}${
            event.tags?.length ? ` ${Utils.escapeTags(event.tags).join(' ')}` : ''
        }`
        const datePosted = event.datePosted
            ? `🕗 Posted: ${Utils.formatDateRedeable(event.datePosted, {
                  hour: '2-digit',
                  minute: '2-digit'
              })}`
            : null
        const title = `🎤 *${Utils.escapeTitle(event.title)}*`

        const stringifiedCategory =
            event.category && typeof event.category === 'string'
                ? event.category
                : event.category && Array.isArray(event.category)
                ? Array.from(
                      new Set(
                          event.category.map((item) => {
                              const trimmed = item.trim()
                              return trimmed[0].toUpperCase() + trimmed.slice(1)
                          })
                      )
                  ).join(' - ')
                : null
        const category = stringifiedCategory ? `*${stringifiedCategory}*` : null

        const formattedStartDate = Utils.formatDateRedeable(event.startDate)
        const formattedEndDate = event.endDate ? Utils.formatDateRedeable(event.endDate) : null
        const dateInfo = `📅 Дата: *${formattedStartDate}${
            formattedEndDate && formattedStartDate !== formattedEndDate
                ? ` – ${formattedEndDate}`
                : ''
        }*`
        const venueInfo = event.venue
            ? event.venue.title
                ? `📍 Локация: ${
                      event.venue.venueUrl
                          ? `[${event.venue.title}](${event.venue.venueUrl})`
                          : `*${event.venue.title}*`
                  }${event.venue.address ? `\nАдрес: *${event.venue.address}*` : ''}`
                : event.venue.address
                ? `📍 Адрес: ${event.venue.address}`
                : null
            : null
        const ageInfo = event.minAge ? `👥 Возраст: *${event.minAge}+*` : null
        let lineup: string | null = null
        let summary: string | null = null
        if (event.lineup) {
            if (typeof event.lineup === 'string') {
                lineup = `\n💥 *Lineup:*\n${Utils.escapeText(event.lineup)}`
            } else if (event.lineup.length) {
                const keywords = (stringifiedCategory || event.tags?.join(','))?.toLowerCase()
                const sportKeywordsToExclude = ['racing']

                const lineupItems = Utils.escapeText(
                    event.lineup
                        .map((item) => {
                            let name = item.name
                            // If event performer name contains a sport game title, remove it from performer name.
                            if (!keywords || keywords.includes('sports')) {
                                let index = -1
                                for (const sportGameName of SPORT_GAME_NAMES) {
                                    index = name.toLowerCase().indexOf(sportGameName)
                                    if (index >= 0) {
                                        name = (
                                            name.slice(0, index) +
                                            name.slice(index + sportGameName.length).trim()
                                        ).trim()

                                        break
                                    }
                                }
                            }

                            return item.url ? `[${name}](${item.url})` : item.name
                        })
                        .join('\n')
                )

                if (
                    !keywords ||
                    ['music', 'concert'].find((keyword) => keywords.includes(keyword))
                ) {
                    lineup = `\n💥 *Lineup:*\n${lineupItems}`
                } else if (
                    keywords.includes('sports') &&
                    event.lineup.length === 2 &&
                    !sportKeywordsToExclude.find(
                        (keywordToExclude) =>
                            keywords.toLowerCase().includes(keywordToExclude) ||
                            event.title.toLowerCase().includes(keywordToExclude)
                    )
                ) {
                    lineup = `\n💥 ${lineupItems.replace('\n', ' vs ')}`
                } else {
                    lineup = `\n💥 *More info:*\n${lineupItems}`
                }
            }
        } else if (event.summary) {
            summary = `\n💥 *More info:*\n${Utils.escapeText(event.summary)}`
        }

        const ticketsUrl = event.ticketsUrl
            ? `[Tickets](${Utils.encodeTelegramUnsafeChars(event.ticketsUrl)}) `
            : ''
        const cost = (() => {
            if (event.cost === null || event.cost.toString().trim() === '') {
                return ''
            }
            if (typeof event.cost === 'string' || typeof event.cost === 'number') {
                return `Cost ${event.cost}`
            }
            if (typeof event.cost === 'object') {
                const { currency, fixed, min, max } = event.cost as IMappedCost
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
            ? `💻 [To event](${Utils.encodeTelegramUnsafeChars(event.eventUrl)})`
            : null

        const getResult = () => {
            return `${tags}${datePosted ? `\n${datePosted},` : ''}${
                category ? `\n${category}\n` : ''
            }\n${title}\n${dateInfo}${venueInfo ? `\n${venueInfo}` : ''}${
                ageInfo ? `\n${ageInfo}` : ''
            }${lineup ? `\n${lineup}` : ''}${summary ? `\n${summary}` : ''}\n${ticketInfo}${
                source ? `\n${source}` : ''
            }`
        }

        let result = getResult()

        if (lineup && result.length >= MAX_MESSAGE_CAPTION_SIZE) {
            const ending = '\n... And others'
            const lineupAvailableSpace =
                MAX_MESSAGE_CAPTION_SIZE - (result.length - lineup.length) - ending.length

            logger.warn(
                `Message is too long, cutting the Lineup part... Event id=${event.sourceEventId}`
            )

            lineup = lineup.slice(0, lineupAvailableSpace)
            lineup = lineup.slice(0, lineup.lastIndexOf('\n')) + ending
            result = getResult()
        }

        return result
    },
    convertMappedEventToTelegramMessage(item: IMappedEvent) {
        return {
            imageUrl: item.imageUrl,
            text: Utils.convertMappedEventToMarkdown(item)
        }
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
                            }. Waiting ${(waitTime / 1000).toFixed()}s before attempt ${
                                i + 1
                            }. Raw error: ${error}`
                        )
                        await Utils.sleep(waitTime)
                    } else {
                        options.logger.error(
                            `${options.logPrefix}. It was last attempt. Raw error: ${error}`
                        )

                        if (options.lastAttemptCb) {
                            return options.lastAttemptCb()
                        }
                        return null as ErrorReturn
                    }
                } else {
                    throw error
                }
            }
        }

        return null as ErrorReturn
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
    }
}
