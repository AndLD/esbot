import { OpenAI } from 'openai'
import { ObjectId } from 'mongodb'
import { ResponseCreateParams } from 'openai/resources/responses/responses'

export interface IGenerateTagsQueueRecord {
    eventId: string
    title: string
    description?: string
    tags?: string[]
    category?: string
}

export interface IGenerateTagsInputBody {
    title: string
    description?: string
    tags?: string[]
    category?: string
}

export interface IGenerateTagsResponseBody {
    tags: string[]
    sourceUrls: string[]
}

export type GenerateTagsOutputData = Record<string, IGenerateTagsResponseBody>

export enum AI_BATCH_STATUS {
    ACTIVE = 'ACTIVE',
    READY_TO_SEND = 'READY_TO_SEND',
    REMOTE_PROCESSING = 'REMOTE_PROCESSING',
    CANCELLED = 'CANCELLED',
    ERROR = 'ERROR',
    POST_PROCESSING = 'POST_PROCESSING',
    COMPLETED = 'COMPLETED'
}

export enum AI_BATCH_TYPE {
    AI_TAGS_GENERATION_BATCH = 'AI_TAGS_GENERATION_BATCH'
}

export type AI_REMOTE_BATCH_STATUS = OpenAI.Batch['status']
export type AI_REMOTE_BATCH = OpenAI.Batch

interface IAiBatch {
    _id: ObjectId
    type: AI_BATCH_TYPE
    status: AI_BATCH_STATUS
    remoteStatus: AI_REMOTE_BATCH_STATUS | null
    remoteBatchId: AI_REMOTE_BATCH['id'] | null
    remoteBatch?: AI_REMOTE_BATCH
    createdAt: number
    updatedAt: number
    checkedAt: number
    inputSentAt?: number
    outputReceivedAt?: number
    erroredAt?: number
    error?: string
    inputDataBody?: string
    inputData: unknown[]
    outputDataBody?: string
    errorDataBody?: string
    outputData?: Record<string, unknown> | unknown[]
}

export interface IAiTagsGenerationBatch extends IAiBatch {
    type: AI_BATCH_TYPE.AI_TAGS_GENERATION_BATCH
    inputData: IGenerateTagsQueueRecord[]
    outputData?: GenerateTagsOutputData
}

export interface IWebSearchTool {
    type: 'web_search_preview'
    user_location?: {
        type: 'approximate'
        country: string
        city: string
        region: string
        timezone: string
    }
}

export interface IAiBatchRequest {
    custom_id: string
    method: 'POST'
    url: '/v1/responses'
    body: ResponseCreateParams
}

export interface IAiGenerateTagsWithWebSearchResult {
    aiTagsByIds: Record<string, string[]>
    aiTagsSourceUrlsByIds: Record<string, string[]>
}
