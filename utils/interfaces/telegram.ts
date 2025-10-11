import { Telegraf } from 'telegraf'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedEvent,
    VALIDATION_REASON
} from './events'
import { ObjectId } from 'mongodb'

export enum MESSAGE_PART_ID {
    MAIN = 'main',
    IMAGE = 'image',
    TEXT = 'text',
    TEXT_AND_TECH_INFO = 'text_and_tech_info',
    TECH_INFO = 'tech_info'
}

export interface ITelegramMessage {
    imageUrl: string | null
    text: string
}

export interface ITelegramBotRecord {
    bot: Telegraf
    queuedMessages: number
    locked: boolean
    retryAfter: number
    lastMessageProcessedAt: number
}

export interface IMessageQueueRecord {
    _id: ObjectId
    message: ITelegramMessage
    mappedEvent: IMappedEvent
    status: EVENT_STATUS
    duplicationStatus: EVENT_DUPLICATION_STATUS
    imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS
    validationReasons?: VALIDATION_REASON[]
    messagePartId?: MESSAGE_PART_ID
}
