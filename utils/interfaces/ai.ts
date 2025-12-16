import { OpenAI } from 'openai'
import { MatchKeysAndValues, ObjectId } from 'mongodb'

export interface IAiService {
    init(): Promise<void>
    getClient(): OpenAI | null
    processAiGenerateTagsWithWebSearchResult(
        traceId: string,
        eventsForAi: IGenerateTagsQueueRecord[],
        aiTagsResult: IAiGenerateTagsWithWebSearchResult
    ): Promise<void>
}

export interface IAiBatchesService {
    init(aiServiceInstance: IAiService): void
    startQueue(): void
    stopQueue(): void
    isBatchesQueueActive(): boolean
    isBatchesStatusCheckActive(): boolean
    addToBatch(
        traceId: string,
        generateTagsQueueRecords: IGenerateTagsQueueRecord[]
    ): Promise<Record<string, ObjectId>>
    processQueue(force?: boolean): Promise<void>
    getAllBatches(limit?: number): Promise<IAiTagsGenerationBatch[]>
    countAllBatches(): Promise<number>
    cancelAllBatches(): Promise<string[]>
    cancelBatchById(batchId: string): Promise<string[] | null>

    // For testing purposes
    _setQueueTimeout(timeout: NodeJS.Timeout | null): void
    _updateBatchStatuses(force?: boolean): Promise<void>
    _getBatch(traceId: string, batchId: string): Promise<IAiTagsGenerationBatch | null>
    _getActiveBatch(traceId: string): Promise<IAiTagsGenerationBatch | null>
    _createBatch(
        traceId: string,
        generateTagsQueueRecords: IGenerateTagsQueueRecord[]
    ): Promise<IAiTagsGenerationBatch>
    _createBatchesInBulk(
        traceId: string,
        chunks: IGenerateTagsQueueRecord[][]
    ): Promise<IAiTagsGenerationBatch[]>
    _updateBatch(
        traceId: string,
        batchId: string | ObjectId,
        updateBody: MatchKeysAndValues<IAiTagsGenerationBatch>
    ): Promise<void>
    _setError(traceId: string, batchId: string | ObjectId, error: Error | string): Promise<void>
    _sendBatch(traceId: string, batch: IAiTagsGenerationBatch): Promise<void>
    _getBatchesInRemoteProcessingCount(): Promise<number>
    _getBatchesToSend(limit?: number): Promise<IAiTagsGenerationBatch[]>
    _getRemoteBatch(remoteBatchId: string): Promise<OpenAI.Batch>
    _cancelRemoteBatch(remoteBatchId: string): Promise<OpenAI.Batch>
    _getBatchesByStatus(status: AI_BATCH_STATUS): Promise<IAiTagsGenerationBatch[]>
    _cancelBatch(
        batch: IAiTagsGenerationBatch,
        shouldRequeueBatch?: boolean
    ): Promise<string[] | null>
    _getRemoteBatches(remoteBatchIds: string[]): Promise<OpenAI.Batch[]>
    _downloadAndParseFileById(fileId: string): Promise<string>
    _getBatchResult(traceId: string, batch: IAiTagsGenerationBatch): Promise<IAiTagsGenerationBatch>
    _processBatchResult(traceId: string, batch: IAiTagsGenerationBatch): Promise<void>
    _requeueEventsToAnotherBatch(
        traceId: string,
        recordsToRequeue: IGenerateTagsQueueRecord[],
        batchId?: string | ObjectId
    ): Promise<void>
    _generateTagsWithWebSearchForEventsInBatch(
        traceId: string,
        generateTagsQueueRecords: IGenerateTagsQueueRecord[],
        batchId: string | ObjectId
    ): Promise<void>
}

export interface IGenerateTagsQueueRecord {
    eventId: string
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
    url: '/v1/chat/completions'
    body: {
        model: OpenAI.Chat.ChatModel
        messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]
        tools?: (OpenAI.Chat.Completions.ChatCompletionTool | IWebSearchTool)[]
    }
}

export interface IAiGenerateTagsWithWebSearchResult {
    aiTagsByIds: Record<string, string[]>
    aiTagsSourceUrlsByIds: Record<string, string[]>
}
