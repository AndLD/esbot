import { Telegraf } from 'telegraf'
import { IMappedEvent } from './events'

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
}
