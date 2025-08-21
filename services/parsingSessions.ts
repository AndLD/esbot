import { db, dbService } from './db'
import { COLLECTION, WEBSITES } from '../utils/constants'
import { IParsingSession, ParsingSessionStatus } from '../utils/interfaces/parsingSessions'
import { ObjectId } from 'mongodb'
import { getLogger } from '../utils/logger'

const logger = getLogger('services/parsingSessions')

const addParsingSession = async (websiteBaseUrl: WEBSITES) => {
    try {
        const newSession: Omit<IParsingSession, '_id'> = {
            websiteBaseUrl,
            startDate: new Date().toISOString(),
            status: 'PROCESSING',
            createdAt: Date.now()
        }
        const result = await db.collection(COLLECTION.PARSING_SESSIONS).insertOne(newSession)
        return { _id: result.insertedId, ...newSession } as IParsingSession
    } catch (e) {
        logger.error('Error adding parsing session:', e)
    }
}

const updateParsingSessionById = async (
    id: string,
    endDate: string,
    status: ParsingSessionStatus,
    options?: {
        report?: string
        eventsParsedCount?: number
        errorMessage?: string
    }
) => {
    try {
        const update: Partial<IParsingSession> = {
            endDate,
            status,
            updatedAt: Date.now()
        }

        if (options?.report) {
            update.report = options.report
        }
        if (options?.eventsParsedCount) {
            update.eventsParsedCount = options.eventsParsedCount
        }
        if (options?.errorMessage) {
            update.errorMessage = options.errorMessage
        }

        await dbService.updateDocByFilter<IParsingSession>(
            COLLECTION.PARSING_SESSIONS,
            { _id: new ObjectId(id) },
            { $set: update }
        )
    } catch (e) {
        logger.error(`Error updating parsing session with id ${id}:`, e)
    }
}

const updateLatestParsingSessionByWebsite = async (
    websiteBaseUrl: WEBSITES,
    endDate: string,
    status: ParsingSessionStatus,
    options?: {
        report?: string
        eventsParsedCount?: number
        errorMessage?: string
    }
) => {
    try {
        const session = await db
            .collection(COLLECTION.PARSING_SESSIONS)
            .findOne({ websiteBaseUrl }, { sort: { createdAt: -1 }, projection: { _id: 1 } })

        if (session) {
            await updateParsingSessionById(session._id.toString(), endDate, status, options)
        } else {
            logger.warn('updateLatestParsingSessionByWebsite: No session found to update')
        }
    } catch (e) {
        logger.error(`Error updating latest parsing session for website ${websiteBaseUrl}:`, e)
    }
}

export const parsingSessionsService = {
    addParsingSession,
    updateParsingSessionById,
    updateLatestParsingSessionByWebsite
}
