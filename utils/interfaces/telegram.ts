import { Telegraf } from 'telegraf'
import { EVENT_DUPLICATION_STATUS, EVENT_STATUS, IMappedEvent } from './events'

export interface ITelegramMessage {
    imageUrl: string | null
    text: string
}

export interface ITelegramBotRecord {
    bot: Telegraf
    queuedMessages: number
    locked: boolean
    retryAfter: number
}

export interface IMessageQueueRecord {
    message: ITelegramMessage
    mappedEvent: IMappedEvent
    status: EVENT_STATUS
    duplicationStatus: EVENT_DUPLICATION_STATUS
}
