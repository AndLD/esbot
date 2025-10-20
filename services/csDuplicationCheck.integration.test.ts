import { csDuplicationCheckService } from './csDuplicationCheck'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedEventRecord
} from '../utils/interfaces/events'
import * as constants from '../utils/constants'
import { WEBSITES, WEBSITES_ORIGINALITY_ORDER } from '../utils/constants'
import { ObjectId, MongoClient, Db, Collection } from 'mongodb'
import dotenv from 'dotenv'
import { MongoMemoryServer } from 'mongodb-memory-server'

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })

jest.setTimeout(30000)

// Mock downstream services to prevent side-effects
jest.mock('./ai')
jest.mock('./telegram')

const createMockEvent = (
    id: ObjectId,
    title: string | null,
    startDate: string | null,
    website: WEBSITES,
    status: EVENT_STATUS = EVENT_STATUS.AI_TAGS_GENERATION,
    duplicationStatus: EVENT_DUPLICATION_STATUS = EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
): IMappedEventRecord => ({
    _id: id,
    event: {
        title: title || '',
        startDate: startDate || '',
        websiteBaseUrl: website,
        sourceEventId: id.toHexString(),
        datePosted: null,
        localStartDate: null,
        endDate: null,
        category: null,
        initialTags: [],
        processedTags: [],
        tags: [],
        venue: null,
        minAge: null,
        lineup: null,
        artists: [],
        eventUrl: 'http://test.com',
        cost: null,
        ticketsUrl: null,
        imageUrl: null
    },
    createdAt: Date.now(),
    status,
    duplicationStatus,
    imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID,
    imageOcrStatus:
        status === EVENT_STATUS.AI_TAGS_GENERATION
            ? EVENT_IMAGE_OCR_STATUS.PENDING
            : EVENT_IMAGE_OCR_STATUS.SKIPPED,
    rating: 0
})

describe('csDuplicationCheckService - Integration Tests', () => {
    let eventsCollection: Collection<IMappedEventRecord>
    let mongod: MongoMemoryServer
    let client: MongoClient
    let memDb: Db

    beforeAll(async () => {
        mongod = await MongoMemoryServer.create()
        const uri = mongod.getUri()
        client = new MongoClient(uri)
        await client.connect()
        memDb = client.db('test')
        Object.assign(require('./db'), { db: memDb })
        eventsCollection = memDb.collection('events')
    })

    afterAll(async () => {
        await client.close()
        await mongod.stop()
    })

    beforeEach(async () => {
        // Clean the collection before each test to ensure isolation
        await eventsCollection.deleteMany({})
        // Reset internal state of the service
        csDuplicationCheckService.stop()
    })

    it('should handle a simple duplicate group correctly', async () => {
        const commonTitle = 'Simple Duplicate Event'
        const commonDate = '2025-11-01T20:00:00.000Z'
        const originalSite = WEBSITES_ORIGINALITY_ORDER[0]
        const duplicateSite = WEBSITES_ORIGINALITY_ORDER[1]

        const eventOriginal = createMockEvent(new ObjectId(), commonTitle, commonDate, originalSite)
        const eventDuplicate = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            duplicateSite
        )

        await eventsCollection.insertMany([eventOriginal, eventDuplicate])

        await csDuplicationCheckService.runTestModeCheck()

        const originalResult = await eventsCollection.findOne({ _id: eventOriginal._id })
        const duplicateResult = await eventsCollection.findOne({ _id: eventDuplicate._id })

        expect(originalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)
        expect(duplicateResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
    })

    it('should respect a pre-existing original event (first-come, first-served)', async () => {
        Object.defineProperty(constants, 'ALLOW_ORIGINAL_EVENT_REDEFINITION', {
            value: false,
            writable: true
        })

        const commonTitle = 'First Come Original'
        const commonDate = '2025-11-02T20:00:00.000Z'
        const highOriginalitySite = WEBSITES_ORIGINALITY_ORDER[0]
        const lowOriginalitySite = WEBSITES_ORIGINALITY_ORDER[5]

        const existingOriginal = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            lowOriginalitySite,
            EVENT_STATUS.READY,
            EVENT_DUPLICATION_STATUS.READY
        )
        const newChallenger = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            highOriginalitySite
        )

        await eventsCollection.insertMany([existingOriginal, newChallenger])

        await csDuplicationCheckService.runTestModeCheck()

        const originalResult = await eventsCollection.findOne({ _id: existingOriginal._id })
        const challengerResult = await eventsCollection.findOne({ _id: newChallenger._id })

        expect(originalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY) // Should not change
        expect(challengerResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
    })

    it('should redefine original if a more original one appears and flag is ON', async () => {
        Object.defineProperty(constants, 'ALLOW_ORIGINAL_EVENT_REDEFINITION', {
            value: true,
            writable: true
        })

        const commonTitle = 'Redefine Original Test'
        const commonDate = '2025-11-07T20:00:00.000Z'
        const highOriginalitySite = WEBSITES_ORIGINALITY_ORDER[0] // e.g., RA
        const lowOriginalitySite = WEBSITES_ORIGINALITY_ORDER[5] // e.g., Vividseats

        const existingOriginal = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            lowOriginalitySite,
            EVENT_STATUS.READY,
            EVENT_DUPLICATION_STATUS.READY
        )
        const newChallenger = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            highOriginalitySite
        )

        await eventsCollection.insertMany([existingOriginal, newChallenger])

        await csDuplicationCheckService.runTestModeCheck()

        const oldOriginalResult = await eventsCollection.findOne({ _id: existingOriginal._id })
        const newOriginalResult = await eventsCollection.findOne({ _id: newChallenger._id })

        expect(oldOriginalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
        expect(newOriginalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)

        // Restore the original value
        Object.defineProperty(constants, 'ALLOW_ORIGINAL_EVENT_REDEFINITION', {
            value: false,
            writable: true
        })
    })

    it('should handle case-insensitivity correctly', async () => {
        const commonDate = '2025-11-03T20:00:00.000Z'
        const originalSite = WEBSITES_ORIGINALITY_ORDER[0]
        const duplicateSite = WEBSITES_ORIGINALITY_ORDER[1]

        const eventUpper = createMockEvent(
            new ObjectId(),
            'Case Test Event',
            commonDate,
            originalSite
        )
        const eventLower = createMockEvent(
            new ObjectId(),
            'case test event',
            commonDate,
            duplicateSite
        )

        await eventsCollection.insertMany([eventUpper, eventLower])

        await csDuplicationCheckService.runTestModeCheck()

        const upperResult = await eventsCollection.findOne({ _id: eventUpper._id })
        const lowerResult = await eventsCollection.findOne({ _id: eventLower._id })

        expect(upperResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)
        expect(lowerResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
    })

    it('should treat events with different milliseconds as duplicates', async () => {
        const commonTitle = 'Millisecond Test Event'
        const date1 = '2025-11-05T20:00:00.123Z'
        const date2 = '2025-11-05T20:00:00.987Z'
        const originalSite = WEBSITES_ORIGINALITY_ORDER[0]
        const duplicateSite = WEBSITES_ORIGINALITY_ORDER[1]

        const event1 = createMockEvent(new ObjectId(), commonTitle, date1, originalSite)
        const event2 = createMockEvent(new ObjectId(), commonTitle, date2, duplicateSite)

        await eventsCollection.insertMany([event1, event2])

        await csDuplicationCheckService.runTestModeCheck()

        const result1 = await eventsCollection.findOne({ _id: event1._id })
        const result2 = await eventsCollection.findOne({ _id: event2._id })

        expect(result1!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)
        expect(result2!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
    })

    it('should treat titles with different whitespace as duplicates', async () => {
        const commonDate = '2025-11-06T20:00:00.000Z'
        const originalSite = WEBSITES_ORIGINALITY_ORDER[0]
        const duplicateSite = WEBSITES_ORIGINALITY_ORDER[1]

        const event1 = createMockEvent(
            new ObjectId(),
            '  Whitespace Test  ',
            commonDate,
            originalSite
        )
        const event2 = createMockEvent(new ObjectId(), 'Whitespace Test', commonDate, duplicateSite)

        await eventsCollection.insertMany([event1, event2])

        await csDuplicationCheckService.runTestModeCheck()

        const result1 = await eventsCollection.findOne({ _id: event1._id })
        const result2 = await eventsCollection.findOne({ _id: event2._id })

        expect(result1!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)
        expect(result2!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
    })

    it('should ignore and not process events with null or empty data', async () => {
        const commonDate = '2025-11-04T20:00:00.000Z'

        const eventNullTitle = createMockEvent(new ObjectId(), null, commonDate, WEBSITES.RA)
        const eventEmptyTitle = createMockEvent(new ObjectId(), '', commonDate, WEBSITES.RA)
        const eventNullDate = createMockEvent(
            new ObjectId(),
            'Event With Null Date',
            null,
            WEBSITES.RA
        )
        const correctEvent = createMockEvent(
            new ObjectId(),
            'Valid Event',
            commonDate,
            WEBSITES_ORIGINALITY_ORDER[0]
        )

        await eventsCollection.insertMany([
            eventNullTitle,
            eventEmptyTitle,
            eventNullDate,
            correctEvent
        ])

        await csDuplicationCheckService.runTestModeCheck()

        const nullTitleResult = await eventsCollection.findOne({ _id: eventNullTitle._id })
        const emptyTitleResult = await eventsCollection.findOne({ _id: eventEmptyTitle._id })
        const nullDateResult = await eventsCollection.findOne({ _id: eventNullDate._id })
        const correctEventResult = await eventsCollection.findOne({ _id: correctEvent._id })

        // Status should remain unchanged because they were filtered out at the start
        expect(nullTitleResult!.duplicationStatus).toBe(
            EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
        )
        expect(emptyTitleResult!.duplicationStatus).toBe(
            EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
        )
        expect(nullDateResult!.duplicationStatus).toBe(
            EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
        )
        // The valid event should be processed normally
        expect(correctEventResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)
    })

    it('should handle a large group of duplicates correctly', async () => {
        const commonTitle = 'Large Group Test'
        const commonDate = '2025-11-08T20:00:00.000Z'
        const originalSite = WEBSITES_ORIGINALITY_ORDER[0]
        const duplicateSites = WEBSITES_ORIGINALITY_ORDER.slice(1, 10)

        const originalEvent = createMockEvent(new ObjectId(), commonTitle, commonDate, originalSite)
        const duplicateEvents = duplicateSites.map((site) =>
            createMockEvent(new ObjectId(), commonTitle, commonDate, site)
        )

        await eventsCollection.insertMany([originalEvent, ...duplicateEvents])

        await csDuplicationCheckService.runTestModeCheck()

        const originalResult = await eventsCollection.findOne({ _id: originalEvent._id })
        expect(originalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)

        for (const event of duplicateEvents) {
            const duplicateResult = await eventsCollection.findOne({ _id: event._id })
            expect(duplicateResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
        }
    })

    it('should handle a multi-stage duplication flow correctly', async () => {
        Object.defineProperty(constants, 'ALLOW_ORIGINAL_EVENT_REDEFINITION', {
            value: true,
            writable: true
        })

        const commonTitle = 'Multi-Stage Duplication Test'
        const commonDate = '2025-11-10T20:00:00.000Z'
        const midOriginalitySite = WEBSITES_ORIGINALITY_ORDER[2]
        const lowOriginalitySite = WEBSITES_ORIGINALITY_ORDER[4]
        const highOriginalitySite = WEBSITES_ORIGINALITY_ORDER[0]

        // --- Stage 1: Initial duplication check ---
        const initialEvent1 = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            midOriginalitySite
        )
        const initialEvent2 = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            lowOriginalitySite
        )

        await eventsCollection.insertMany([initialEvent1, initialEvent2])
        await csDuplicationCheckService.runTestModeCheck()

        let originalResult = await eventsCollection.findOne({ _id: initialEvent1._id })
        let duplicateResult = await eventsCollection.findOne({ _id: initialEvent2._id })

        expect(originalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)
        expect(duplicateResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // --- Stage 2: Introduce a less original event ---
        const lessOriginalEvent = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            lowOriginalitySite
        )
        await eventsCollection.insertOne(lessOriginalEvent)
        await csDuplicationCheckService.runTestModeCheck()

        originalResult = await eventsCollection.findOne({ _id: initialEvent1._id })
        duplicateResult = await eventsCollection.findOne({ _id: lessOriginalEvent._id })

        expect(originalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY) // Should remain original
        expect(duplicateResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // --- Stage 3: Introduce a more original event ---
        const moreOriginalEvent = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            highOriginalitySite
        )
        await eventsCollection.insertOne(moreOriginalEvent)
        await csDuplicationCheckService.runTestModeCheck()

        const newOriginalResult = await eventsCollection.findOne({ _id: moreOriginalEvent._id })
        const oldOriginalResult = await eventsCollection.findOne({ _id: initialEvent1._id })

        expect(newOriginalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)
        expect(oldOriginalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // Restore the original value
        Object.defineProperty(constants, 'ALLOW_ORIGINAL_EVENT_REDEFINITION', {
            value: false,
            writable: true
        })
    })

    it('should not change original when a new event with the same originality level appears', async () => {
        const commonTitle = 'Same Level Originality Test'
        const commonDate = '2025-11-12T20:00:00.000Z'
        const highOriginalitySite = WEBSITES_ORIGINALITY_ORDER[1]
        const lowOriginalitySite = WEBSITES_ORIGINALITY_ORDER[3]

        // --- Stage 1: Establish an original event ---
        const initialOriginal = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            highOriginalitySite
        )
        const initialDuplicate = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            lowOriginalitySite
        )

        await eventsCollection.insertMany([initialOriginal, initialDuplicate])
        await csDuplicationCheckService.runTestModeCheck()

        let originalResult = await eventsCollection.findOne({ _id: initialOriginal._id })
        expect(originalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)

        // --- Stage 2: Introduce a new event with the same (high) originality ---
        const sameLevelEvent = createMockEvent(
            new ObjectId(),
            commonTitle,
            commonDate,
            highOriginalitySite
        )
        await eventsCollection.insertOne(sameLevelEvent)
        await csDuplicationCheckService.runTestModeCheck()

        // The initial original should remain the original
        originalResult = await eventsCollection.findOne({ _id: initialOriginal._id })
        expect(originalResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.READY)

        // The new event with the same originality should be marked as a duplicate
        const newDuplicateResult = await eventsCollection.findOne({ _id: sameLevelEvent._id })
        expect(newDuplicateResult!.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)
    })
})
