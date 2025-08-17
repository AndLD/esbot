import { ObjectId } from 'mongodb'

export type ParsingSessionStatus = 'PROCESSING' | 'COMPLETED' | 'ERROR'

export interface IParsingSession {
    _id: ObjectId
    createdAt: number
    updatedAt?: number
    websiteBaseUrl: string
    startDate: string
    endDate?: string
    status: ParsingSessionStatus
    errorMessage?: string
    report?: string
    eventsParsedCount?: number
}
