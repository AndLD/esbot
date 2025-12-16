import { randomUUID } from 'crypto'
import log4js from 'log4js'
import moment from 'moment'

log4js.configure({
    appenders: {
        file: {
            type: 'file',
            filename: `logs/${moment(Date.now()).format('DD.MM.YYYY_HH-mm-ss')}.log`
        },
        con: { type: 'console' }
    },

    categories: {
        default: { appenders: ['file', 'con'], level: 'info' }
    }
})

export function getLogger(module: string) {
    const logger = log4js.getLogger(module)
    logger.level = 'debug'
    return logger
}

export function getLoggerJson<T extends Record<string, any> = {}>(module: string) {
    const logger = getLogger(module)

    type LogObject = {
        traceId: string
        unit?: string
        message: string
    } & T

    return {
        info: (logObject: LogObject) => logger.info(logObject),
        debug: (logObject: LogObject) => logger.debug(logObject),
        warn: (logObject: LogObject) => logger.warn(logObject),
        error: (logObject: LogObject) => logger.error(logObject)
    }
}

export function getTraceId() {
    return randomUUID()
}
