import { CronJob } from 'cron'
import { getLogger } from '../utils/logger'
import { websitesService } from './websites'

const logger = getLogger('services/cron')

let jobs: CronJob[] = []

const defaultCronTime = '*/3:0'

function init() {
    stopCron()
    const schedule = [defaultCronTime]
    _applyCronSchedule(schedule)
    logger.info('Cron initialized:', schedule)
}

function isActive() {
    return !!jobs.length
}

function _applyCronSchedule(schedule: string[]) {
    schedule.forEach((label) => {
        const [hour, minute] = label.split(':')
        const cronTime = `${minute} ${hour} * * *`
        const job = new CronJob(cronTime, websitesService.parseWebsites, null, true, 'Europe/Kiev')
        jobs.push(job)
        job.start()
    })
}

function stopCron() {
    jobs.forEach((job) => job.stop())
    jobs = []
    logger.info('Cron stopped')
}

export const cronService = {
    init,
    isActive,
    stopCron
}
