import { getLogger } from '../utils/logger'
import { DEFAULT_PAGE, puppeteerService } from './puppeteer'
import os from 'os'

const logger = getLogger('services/stat')

let previousCpuInfo = getCpuTimes()

function getCpuTimes() {
    const cpus = os.cpus()

    let idle = 0
    let total = 0

    cpus.forEach((cpu) => {
        for (const type in cpu.times) {
            total += cpu.times[type as keyof typeof cpu.times]
        }
        idle += cpu.times.idle
    })

    return { idle, total }
}

function getCpuUsagePercent() {
    const current = getCpuTimes()
    const idleDiff = current.idle - previousCpuInfo.idle
    const totalDiff = current.total - previousCpuInfo.total

    previousCpuInfo = current

    if (totalDiff === 0) return 0

    const usage = 100 - Math.round((idleDiff / totalDiff) * 100)
    return usage
}

function init() {
    setInterval(async () => {
        const totalMem = os.totalmem() / (1024 * 1024)
        const availableMemory = os.freemem() / (1024 * 1024)
        const usedMemory = process.memoryUsage.rss() / (1024 * 1024)
        const cpuPercent = getCpuUsagePercent()

        const allowedTargets = puppeteerService.getAllowedTargets()

        const pages = (await puppeteerService.getBrowser()?.pages()) || []
        const pagesCount = pages.length

        logger.info(
            `Stat: { cpu: ${cpuPercent}%, avai_memory: ${availableMemory.toFixed(
                2
            )}, memory_used: ${usedMemory.toFixed(2)}, total_memory: ${totalMem.toFixed(
                2
            )}, puppeteer_pages: ${pagesCount}${
                pagesCount > 1
                    ? `,\npuppeteer_pages_list: [\n${pages
                          .map((page) =>
                              page.isClosed() ? `{ isClosed: true }` : `{ url: "${page.url()}" }`
                          )
                          .join(',\n')}\n]`
                    : ''
            }, allowed_targets: ${allowedTargets.size + 1}${
                allowedTargets.size + 1 > 1
                    ? `,\nallowed_targets_list: [\n${[DEFAULT_PAGE, ...Array.from(allowedTargets)]
                          .map((url) => `{ url: "${url}" }`)
                          .join(',\n')}\n] }`
                    : ''
            }`
        )
    }, 30_000)
}

export const statService = {
    init
}
