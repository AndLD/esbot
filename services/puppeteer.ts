import { Browser, KeyInput, Page, PuppeteerLifeCycleEvent } from 'puppeteer'
import puppeteer from 'puppeteer-real-browser'
import { getLogger } from '../utils/logger'
import { AxiosResponse } from 'axios'
import parse, { HTMLElement } from 'node-html-parser'
import { Utils } from '../utils/utils'

const logger = getLogger('services/puppeteer')

export const DEFAULT_PAGE = 'about:blank'

let browser: Browser
const allowedTargets = new Set<string>()
const pageToUrlMap = new Map<Page, string>()

export const PUPPETEER_ERROR_MATCHES = [
    'ProtocolError',
    'Execution context was destroyed',
    'protocolTimeout',
    'Attempted to use detached Frame',
    'Target closed'
]

async function closePage(page: Page): Promise<void> {
    const pageUrl =
        pageToUrlMap.get(page) || puppeteerService.getPageUrl(page, 'puppeteerService.closePage') // Get URL from map or fallback to current URL
    if (pageUrl && allowedTargets.has(pageUrl)) {
        allowedTargets.delete(pageUrl)
    }
    if (pageToUrlMap.has(page)) {
        pageToUrlMap.delete(page)
    }

    try {
        page.removeAllListeners('framenavigated') // Remove listener to prevent memory leaks
    } catch (error) {
        logger.warn(`Failed to remove listeners from page: ${pageUrl}. Error: ${error}`)
    }

    try {
        if (!_isPageClosed(page)) {
            await page.close()
        }
    } catch (error) {
        logger.warn(`Failed to close page: ${pageUrl}. Error: ${error}`)
    }
}

async function init() {
    const response = await puppeteer.connect({
        headless: true,
        args: [],
        customConfig: {},
        turnstile: true,
        connectOption: { defaultViewport: { width: 1280, height: 720 }, protocolTimeout: 180_000 },
        disableXvfb: false,
        ignoreAllFlags: false
    })

    // @ts-ignore
    browser = response.browser

    browser.on('targetcreated', async (target) => {
        if (target.type() === 'page') {
            const page = await target.page()
            if (!page) return

            const pageUrl = puppeteerService.getPageUrl(
                page,
                "puppeteerService.init: browser.on('targetcreated')"
            )

            // Check if this target is explicitly allowed by our code
            if (!(pageUrl == DEFAULT_PAGE || (pageUrl && allowedTargets.has(pageUrl)))) {
                logger.warn(`Closing unexpected page: ${pageUrl}`)
                try {
                    await page.close()
                } catch (error) {
                    logger.error(`Failed to close unexpected page. Error: ${error}`)
                }
            }
        }
    })

    logger.info('Puppeteer browser started.')
}

function getPageUrl(page: Page, source?: string): string | null {
    try {
        if (_isPageClosed(page)) return null
        return page.url()
    } catch (err) {
        logger.error(`Failed to get page URL ${source ? `in "${source}"` : ''}:`, err)
        return null
    }
}

function _isPageClosed(page: Page): boolean {
    try {
        return page.isClosed()
    } catch (err) {
        logger.error('Failed to identify if page closed:', err)
        return false
    }
}

async function _getBrowserPages(browser: Browser): Promise<Page[]> {
    try {
        return (await browser?.pages()) || []
    } catch (err) {
        logger.error('Failed to get browser pages:', err)
        return []
    }
}

async function getStat() {
    const allowedTargets = _getAllowedTargets()
    const browser = puppeteerService.getBrowser()

    let pagesCount = 0
    let pagesInfo: string[] = []

    const pages = await _getBrowserPages(browser)
    pagesCount = pages.length

    pagesInfo = pages.map((page) => {
        if (_isPageClosed(page)) return `{ isClosed: true }`
        return `{ url: "${puppeteerService.getPageUrl(page, 'puppeteerService.getStat')}" }`
    })

    const allowedTargetsList = [DEFAULT_PAGE, ...Array.from(allowedTargets)]

    return {
        puppeteerPages: `${pagesCount}${
            pagesCount > 1
                ? `,\npuppeteer_pages_list (${pagesInfo.length}): [\n${pagesInfo.join(',\n')}\n]`
                : ''
        }`,
        allowedTargetsList: `${allowedTargets.size + 1}${
            allowedTargets.size + 1 > 1
                ? `,\nallowed_targets_list (${allowedTargetsList.length}): [\n${allowedTargetsList
                      .map((url) => `{ url: "${url}" }`)
                      .join(',\n')}\n]`
                : ''
        }`
    }
}

async function getPage(
    url: string,
    options?: { userAgent?: string; waitUntil?: PuppeteerLifeCycleEvent; delay?: number }
) {
    logger.debug(`Puppeteer getPage: Creating new page for URL: "${url}`)
    const page = await _newPage()
    await pageGoTo(page, url, { waitUntil: options?.waitUntil, delay: options?.delay })
    return page
}

async function _newPage(userAgent?: string, attempt = 1): Promise<Page> {
    let page: Page | undefined
    try {
        page = await browser.newPage()
        const initialUrl = puppeteerService.getPageUrl(page, 'puppeteerService._newPage')

        if (!initialUrl) {
            logger.error(`_newPage: Failed to get initial URL of the new page. `)
            return page
        }

        allowedTargets.add(initialUrl)
        pageToUrlMap.set(page, initialUrl)

        const navigationHistory: string[] = [] // New: history of URLs

        page.on('framenavigated', async (frame) => {
            if (frame === page?.mainFrame()) {
                const oldUrl = pageToUrlMap.get(page!)
                const newUrl = puppeteerService.getPageUrl(page, 'puppeteerService._newPage')

                if (!newUrl) {
                    logger.warn(
                        'puppeteerService._newPage -> page.on("framenavigated"): newUrl is null unexpectedly.'
                    )
                    return
                }

                // New: Loop detection
                navigationHistory.push(newUrl)
                if (navigationHistory.length > 40) {
                    // Keep the last 40 URLs
                    navigationHistory.shift()
                }
                const recentNavigations = navigationHistory.slice(-20) // Check the last 20 navigations
                const uniqueUrls = new Set(recentNavigations)
                if (recentNavigations.length === 20 && uniqueUrls.size <= 10) {
                    logger.warn(`Redirect loop detected on page: ${newUrl}. Closing page.`)
                    try {
                        await closePage(page!)
                    } catch (error) {
                        logger.error(
                            `puppeteerPage._newPage, page.on("framenavigated"): Failed to close page. Error: ${error}`
                        )
                    }
                    return
                }

                if (oldUrl && oldUrl !== newUrl) {
                    allowedTargets.delete(oldUrl)
                    allowedTargets.add(newUrl)
                    pageToUrlMap.set(page!, newUrl)
                    logger.debug(`Page navigated: ${oldUrl} -> ${newUrl}`)
                }
            }
        })

        await Promise.all([
            page.setUserAgent(
                userAgent ||
                    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
            ),
            page.setExtraHTTPHeaders({
                'sec-ch-ua-platform': '"macOS"'
            })
        ])

        return page
    } catch (error: any) {
        if (page) {
            // If page creation failed, ensure it's removed from allowedTargets if it was added
            const pageUrl =
                pageToUrlMap.get(page) ||
                puppeteerService.getPageUrl(page, 'puppeteerService._newPage')
            if (pageUrl) {
                allowedTargets.delete(pageUrl)
            }
            pageToUrlMap.delete(page)
            try {
                await page.close()
            } catch (closeError) {
                logger.error(
                    `_newPage: Failed to close page during error handling. Error: ${closeError}`
                )
            }
        }

        if (
            attempt < 3 &&
            (error.toString().includes('ProtocolError') ||
                error.toString().includes('protocolTimeout'))
        ) {
            logger.error(
                `Puppeteer failed to create a new page due to ProtocolError. Retrying, attempt ${
                    attempt + 1
                }... Error: ${error}`
            )
            await Utils.sleep(3000 * attempt)
            return _newPage(userAgent, attempt + 1)
        } else {
            logger.error(
                `Puppeteer failed to create a new page. It was the last attempt. Error: ${error}`
            )
            throw error
        }
    }
}

async function pageGoTo(
    page: Page,
    url: string,
    options?: { waitUntil?: PuppeteerLifeCycleEvent; timeout?: number; delay?: number },
    attempt = 1
) {
    const waitUntil = options?.waitUntil || 'networkidle2'
    const timeout = options?.timeout || 60_000
    const delay = options?.delay || 3_000

    try {
        await page.goto(url, { waitUntil, timeout })
        if (waitUntil === 'domcontentloaded') {
            logger.debug(
                `Puppeteer is waiting ${(delay / 1000).toFixed(2)}s after "domcontentloaded"... Page URL: ${url}`
            )
            await Utils.sleep(delay)
        }
    } catch (error) {
        if (attempt < 3) {
            logger.error(
                `Puppeteer failed to open page with error. Retrying opening the page, attempt ${
                    attempt + 1
                }... Page URL: ${url}. Error: ${error}`
            )

            const newTimeout =
                waitUntil !== 'domcontentloaded'
                    ? timeout * 2 > 360_000
                        ? 360_000
                        : timeout * 2
                    : timeout
            const newDelay =
                waitUntil === 'domcontentloaded' ? (delay * 2 > 90_000 ? 90_000 : delay * 2) : delay

            await pageGoTo(
                page,
                url,
                { waitUntil, timeout: newTimeout, delay: newDelay },
                attempt + 1
            )
        } else {
            logger.error(
                `Puppeteer failed to open page with error. It was last attempt. Page URL: ${url}. Error: ${error}`
            )
            try {
                const pageToClose = page
                await puppeteerService.closePage(pageToClose)
            } catch (error) {
                logger.error(
                    `pageGoTo: Failed to close page during cleanup for url ${url}. Error: ${error}`
                )
            }
            throw error
        }
    }
}

async function _sendRequestFromPage<T>(
    page: Page,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    data: {
        body?: BodyInit
        params?: Record<string, string | number | boolean>
    },
    headers?: Record<string, string>
): Promise<Partial<AxiosResponse<T>>> {
    try {
        // Construct query string from params
        const queryString = data.params
            ? `?${new URLSearchParams(data.params as any).toString()}`
            : ''
        const body = data.body
        const fullUrl = `${url}${queryString}`

        // Evaluate the fetch request in the context of the page
        const response = await page.evaluate(
            (fullUrl, method, headers, body) => {
                const options: RequestInit = {
                    method,
                    headers: headers ? new Headers(headers) : undefined
                }
                if (body) {
                    options.body = body
                }
                return fetch(fullUrl, options)
                    .then((res) => res.text())
                    .then((text) => {
                        try {
                            return JSON.parse(text)
                        } catch {
                            return text
                        }
                    })
                    .catch((error) => ({
                        error: error.toString(),
                        name: error.name,
                        message: error.message,
                        stack: error.stack
                    }))
            },
            fullUrl,
            method,
            headers,
            body
        )

        if (response.error) {
            throw new Error(
                `Failed sending http request via Puppeteer browser. Page URL: "${puppeteerService.getPageUrl(page, 'puppeteerService._sendRequestFromPage')}", request: ${method} ${url}, ${
                    data.params ? `params: ${JSON.stringify(data.params)},` : ''
                } error: ${response.error}`
            )
        }

        return { data: response as T }
    } catch (error: any) {
        throw new Error(`Failed to send request from page: ${error.message}`)
    }
}

async function sendRequestFromPage<T>(
    page: Page,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    data: {
        body?: BodyInit
        params?: Record<string, string | number | boolean>
    },
    headers?: Record<string, string>
): Promise<Partial<AxiosResponse<T>>> {
    return Utils.retry(() => _sendRequestFromPage(page, method, url, data, headers), {
        attempts: 5,
        logger,
        logPrefix: 'Send request from Puppeteer page',
        waitTime: [5000, 10_000],
        lastAttemptCb: () => ({ data: undefined }) as Partial<AxiosResponse<T>>
    })
}

async function getPageHtml(url: string): Promise<HTMLElement> {
    const puppeteerPage = await puppeteerService.getPage(url)

    try {
        const html = await puppeteerPage.content()
        const root = parse(html)

        return root
    } finally {
        try {
            await puppeteerService.closePage(puppeteerPage)
        } catch (error) {
            logger.error(
                `getPageHtml: Failed to close page during cleanup for url: ${url}. Error: ${error}`
            )
        }
    }
}

function getBrowser() {
    return browser
}

function _getAllowedTargets() {
    return allowedTargets
}

async function pressKey(page: Page, key: KeyInput) {
    try {
        await page.keyboard.press(key)
    } catch (error) {
        logger.error(`Failed to press ${key} key. Error: ${error}`)
        throw error
    }
}

export const puppeteerService = {
    init,
    getBrowser,
    getPage,
    pageGoTo,
    sendRequestFromPage,
    getPageHtml,
    closePage,
    getStat,
    getPageUrl,
    pressKey
}
