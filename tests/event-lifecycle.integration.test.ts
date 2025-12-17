import { MongoMemoryServer } from 'mongodb-memory-server'
import { ObjectId } from 'mongodb'
import * as fs from 'fs'
import * as path from 'path'
import { dbService, db } from '../services/db'
import { eventsService } from '../services/events'
import { csDuplicationCheckService } from '../services/csDuplicationCheck'
import { imageValidationService } from '../services/imageValidation'
import { imageOcrService } from '../services/imageOcr'
import { aiQueueService } from '../services/ai/aiQueue'
import { telegramService } from '../services/telegram'
import { websiteServiceUtils } from '../services/websites/utils'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    IMappedEvent,
    IMappedEventRecord,
    VALIDATION_REASON
} from '../utils/interfaces/events'
import { WEBSITES } from '../utils/constants'
import { googleVisionService } from '../services/ocr/googleVision'
import OpenAI from 'openai'
import { Utils, QUESTIONABLE_TAGS_TO_VALIDATE } from '../utils/utils'
import { aiService } from '../services/ai'
import { eventServiceUtils } from '../services/events/utils'

// --- Mocks ---

jest.mock('../utils/constants', () => {
    const originalConstants = jest.requireActual('../utils/constants')
    return {
        ...originalConstants,
        SEND_ALL_PARSED_EVENTS_FOR_VALIDATION: true,
        SEND_PARSED_EVENTS_TO_TELEGRAM: true,
        FORCE_EVENTS_WITH_QUESTIONABLE_TAGS_TO_AI_TAGS_GENERATION: true
    }
})

jest.mock('../utils/utils', () => {
    const originalUtils = jest.requireActual('../utils/utils')
    return {
        ...originalUtils,
        Utils: {
            ...originalUtils.Utils,
            downloadAsBuffer: jest.fn(),
            sleep: jest.fn().mockResolvedValue(undefined) // Mock sleep to prevent timeouts
        }
    }
})

jest.mock('../services/ocr/googleVision')

jest.mock('../services/telegram', () => ({
    telegramService: {
        addEventsToQueue: jest.fn(),
        processQueue: jest.fn(),
        postMessagesBulk: jest.fn()
    }
}))

// Mock the OpenAI class
jest.mock('openai')
const mockOpenAICreate = jest.fn()
;(OpenAI as unknown as jest.Mock).mockImplementation(() => {
    return {
        responses: {
            create: mockOpenAICreate
        }
    }
})

describe('Event Status Lifecycle Integration Test', () => {
    let mongod: MongoMemoryServer
    let validImageBuffer: Buffer
    let addEventsToAllQueuesSpy: jest.SpyInstance

    const createMockEvent = (overrides: Partial<IMappedEvent> = {}): IMappedEvent => ({
        websiteBaseUrl: WEBSITES.RA,
        sourceEventId: new ObjectId().toHexString(),
        title: 'Test Event for Full Lifecycle',
        startDate: new Date(Date.now() + 86400000).toISOString(),
        imageUrl: 'http://example.com/image.jpg',
        tags: [],
        datePosted: new Date().toISOString(),
        localStartDate: new Date().toISOString(),
        endDate: null,
        category: null,
        initialTags: [],
        processedTags: [],
        eventUrl: 'http://example.com/event',
        venue: {
            title: 'Test Venue',
            venueUrl: null,
            city: 'Los Angeles',
            country: 'USA',
            address: '123 Test St',
            id: 'venue-1'
        },
        minAge: null,
        lineup: [],
        artists: [],
        cost: null,
        ticketsUrl: null,
        ...overrides
    })

    const createInitialEventRecord = async (
        event: IMappedEvent,
        status?: EVENT_STATUS
    ): Promise<IMappedEventRecord> => {
        const [body] = websiteServiceUtils.getEventRecordBodies([event])
        if (!body) throw new Error('Could not create event record body')
        if (status) {
            body.status = status
        }
        const [record] = await eventsService.addEventsBatch([body])
        return record
    }

    beforeAll(async () => {
        validImageBuffer = fs.readFileSync(path.join(__dirname, 'fixtures/dj.jpg'))
        process.env.OPENAI_API_KEY = 'test-key'
        mongod = await MongoMemoryServer.create()
        process.env.MONGO_DB_URI = mongod.getUri()
        process.env.MONGO_DB_NAME = 'test'
        await dbService.init()
        aiService.init()
    })

    afterAll(async () => {
        await dbService.close()
        await mongod.stop()
    })

    beforeEach(async () => {
        await db.collection('events').deleteMany({})
        if (aiQueueService.getGenerateTagsQueueItemsCount() > 0) {
            mockOpenAICreate.mockResolvedValue({ output_text: JSON.stringify({}), usage: {} })
            await aiQueueService.processQueue(true)
        }
        addEventsToAllQueuesSpy = jest
            .spyOn(eventServiceUtils, 'addEventsToAllQueues')
            .mockImplementation(jest.fn())
        ;(googleVisionService.recognize as jest.Mock).mockClear()
        ;(telegramService.postMessagesBulk as jest.Mock).mockClear()
        ;(Utils.downloadAsBuffer as jest.Mock).mockClear()
        mockOpenAICreate.mockClear()
    })

    afterEach(() => {
        addEventsToAllQueuesSpy.mockRestore()
    })

    it('should process an event through the happy path and set postedAt', async () => {
        // 1. Initial State
        const eventData = createMockEvent({ tags: ['#some-random-tag'] })
        let eventRecord = await createInitialEventRecord(eventData, EVENT_STATUS.AI_TAGS_GENERATION)

        // 2. CS Duplication Check, Image Validation, Image OCR
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.READY)
        ;(googleVisionService.recognize as jest.Mock).mockResolvedValue('some random text')
        await imageOcrService.runImageOcr()
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.READY)

        // 3. AI Processing -> status: VALIDATION
        const mockAiResponse = { [eventRecord._id.toHexString()]: ['#concerts', '#rock'] }
        mockOpenAICreate.mockResolvedValue({
            output_text: JSON.stringify(mockAiResponse),
            usage: {}
        })
        aiQueueService.addEventsToGenerateTagsQueue([eventRecord])
        await aiQueueService.processQueue(true)
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.status).toBe(EVENT_STATUS.VALIDATION)

        // 4. Telegram Candidacy & Posting
        const isCandidate = Utils.eventServiceFilters.filterTelegramQueueCandidates(eventRecord)
        expect(isCandidate).toBe(true)

        // 5. Simulate Posting
        await eventsService.setEventPostedAt(
            eventRecord.event.websiteBaseUrl,
            eventRecord.event.sourceEventId,
            Date.now()
        )
        const finalEventRecord = (
            await eventsService.getEventsByIds([eventRecord._id.toHexString()])
        )[0]
        expect(finalEventRecord.postedAt).toBeDefined()

        // 6. Verify it is no longer a candidate
        const isCandidateAfterPosting =
            Utils.eventServiceFilters.filterTelegramQueueCandidates(finalEventRecord)
        expect(isCandidateAfterPosting).toBe(false)
    })

    it('should skip AI if OCR provides sufficient tags', async () => {
        // 1. Initial State
        let eventRecord = await createInitialEventRecord(
            createMockEvent(),
            EVENT_STATUS.AI_TAGS_GENERATION
        )

        // 2. Pre-AI steps
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        ;(googleVisionService.recognize as jest.Mock).mockResolvedValue('#party #house')
        await imageOcrService.runImageOcr()

        // 3. AI Processing
        const eventForAi = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        aiQueueService.addEventsToGenerateTagsQueue([eventForAi])
        await aiQueueService.processQueue(true)
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]

        // 4. Assert
        expect(eventRecord.status).toBe(EVENT_STATUS.VALIDATION)
        expect(eventRecord.validationReasons).toContain(
            VALIDATION_REASON.TAGS_FROM_IMAGE_OCR_SKIP_AI_TAGS_GENERATION
        )
        expect(mockOpenAICreate).not.toHaveBeenCalled()
    })

    it('should handle happy path for an event with initial status READY', async () => {
        // 1. Initial State
        const eventData = createMockEvent({ tags: ['#sport', '#basketball'] })
        let eventRecord = await createInitialEventRecord(eventData)
        expect(eventRecord.status).toBe(EVENT_STATUS.READY)

        // 2. Run all intermediate services
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        await imageOcrService.runImageOcr()
        await aiQueueService.processQueue(true)

        // 3. Assert
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.status).toBe(EVENT_STATUS.READY)
        expect(mockOpenAICreate).not.toHaveBeenCalled()

        // 4. Check if it would be picked up by Telegram
        const isCandidate = Utils.eventServiceFilters.filterTelegramQueueCandidates(eventRecord)
        expect(isCandidate).toBe(true)
    })

    it('should set status to VALIDATION if an event with READY status has an invalid image', async () => {
        // 1. Initial State
        const eventData = createMockEvent({ tags: ['#sport', '#basketball'] })
        let eventRecord = await createInitialEventRecord(eventData)
        await eventsService.bulkUpdateDuplicationStatus([
            {
                eventId: eventRecord._id.toHexString(),
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY
            }
        ])
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.status).toBe(EVENT_STATUS.READY)

        // 2. Mock image download to fail
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(null)

        // 3. Run Image Validation
        await imageValidationService.validateImages()

        // 4. Assert
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.status).toBe(EVENT_STATUS.VALIDATION)
        expect(eventRecord.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
        expect(eventRecord.validationReasons).toContain(VALIDATION_REASON.IMAGE_FAILED_TO_DOWNLOAD)
    })

    it('should stop processing a duplicate event', async () => {
        // 1. Setup
        const originalEventData = createMockEvent({ title: 'Duplicate Event' })
        const [originalRecord] = await eventsService.addEventsBatch([
            websiteServiceUtils.getEventRecordBodies([originalEventData])[0]
        ])
        await eventsService.bulkUpdateDuplicationStatus([
            {
                eventId: originalRecord._id.toHexString(),
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY
            }
        ])

        const duplicateEventData = createMockEvent({
            title: 'Duplicate Event',
            startDate: originalEventData.startDate
        })
        let duplicateRecord = await createInitialEventRecord(
            duplicateEventData,
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        expect(duplicateRecord.duplicationStatus).toBe(
            EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
        )
        const initialImageStatus = duplicateRecord.imageValidationStatus

        // 2. Run Duplication Check
        await csDuplicationCheckService.checkCrossSiteDuplications()
        duplicateRecord = (
            await eventsService.getEventsByIds([duplicateRecord._id.toHexString()])
        )[0]

        // 3. Assert status is CS_DUPLICATION
        expect(duplicateRecord.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // 4. Assert next service does not process it
        await imageValidationService.validateImages()
        const finalDuplicateRecord = (
            await eventsService.getEventsByIds([duplicateRecord._id.toHexString()])
        )[0]
        expect(finalDuplicateRecord.imageValidationStatus).toBe(initialImageStatus) // Status should not change
    })

    it('should set imageOcrStatus to SKIPPED if image validation fails', async () => {
        // 1. Initial State
        let eventRecord = await createInitialEventRecord(
            createMockEvent(),
            EVENT_STATUS.AI_TAGS_GENERATION
        )

        // 2. Pre-steps
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(null)

        // 3. Image Validation
        await imageValidationService.validateImages()
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]

        // 4. Assert
        expect(eventRecord.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
        expect(eventRecord.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.SKIPPED)
    })

    it('should set imageOcrStatus to ERROR if OCR recognition fails', async () => {
        // 1. Initial State
        let eventRecord = await createInitialEventRecord(
            createMockEvent(),
            EVENT_STATUS.AI_TAGS_GENERATION
        )

        // 2. Pre-steps
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        ;(googleVisionService.recognize as jest.Mock).mockRejectedValue(new Error('OCR Failed'))

        // 3. Run OCR
        await imageOcrService.runImageOcr()
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]

        // 4. Assert
        expect(eventRecord.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.ERROR)
        expect(eventRecord.imageOcrError).toBe('OCR Failed')
    })

    it('should re-queue an event if the AI service returns a 429 error', async () => {
        const setEventsTagsBulkSpy = jest
            .spyOn(eventsService, 'setEventsTagsBulk')
            .mockResolvedValue(0)
        // 1. Initial State & Pre-AI steps
        let eventRecord = await createInitialEventRecord(
            createMockEvent(),
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        ;(googleVisionService.recognize as jest.Mock).mockResolvedValue('no useful tags here')
        await imageOcrService.runImageOcr()

        // 2. Setup AI mock to fail
        mockOpenAICreate.mockRejectedValue(new Error('429 You exceeded your current quota'))

        // 3. Run AI processing
        const initialQueueSize = aiQueueService.getGenerateTagsQueueItemsCount()
        const eventForAi = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        aiQueueService.addEventsToGenerateTagsQueue([eventForAi])
        await aiQueueService.processQueue(true)

        // 4. Assert
        expect(aiQueueService.getGenerateTagsQueueItemsCount()).toBe(initialQueueSize + 1)
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.status).toBe(EVENT_STATUS.AI_TAGS_GENERATION)
        setEventsTagsBulkSpy.mockRestore()
    })

    it.failing(
        'FAILING: should set status to ERROR if AI processing fails with a non-transient error',
        async () => {
            // 1. Initial State & Pre-AI steps
            let eventRecord = await createInitialEventRecord(
                createMockEvent(),
                EVENT_STATUS.AI_TAGS_GENERATION
            )
            await csDuplicationCheckService.checkCrossSiteDuplications()
            ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
            await imageValidationService.validateImages()
            ;(googleVisionService.recognize as jest.Mock).mockResolvedValue('no useful tags here')
            await imageOcrService.runImageOcr()

            // 2. Setup AI mock to fail with a generic error
            mockOpenAICreate.mockRejectedValue(new Error('Something went terribly wrong'))

            // 3. Run AI processing
            const eventForAi = (
                await eventsService.getEventsByIds([eventRecord._id.toHexString()])
            )[0]
            aiQueueService.addEventsToGenerateTagsQueue([eventForAi])
            await aiQueueService.processQueue(true)

            // 4. Assert
            eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
            expect(eventRecord.status).toBe(EVENT_STATUS.ERROR)
            expect(eventRecord.error).toContain('Something went terribly wrong')
        }
    )

    it.failing('FAILING: should not process a DISABLED event', async () => {
        // 1. Initial State
        const eventData = createMockEvent()
        let eventRecord = await createInitialEventRecord(eventData, EVENT_STATUS.DISABLED)
        const originalRecord = { ...eventRecord }

        // 2. Run all services
        await csDuplicationCheckService.checkCrossSiteDuplications()
        await imageValidationService.validateImages()
        await imageOcrService.runImageOcr()
        await aiQueueService.processQueue(true)

        // 3. Assert nothing has changed
        eventRecord = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventRecord.status).toBe(EVENT_STATUS.DISABLED)
        expect(eventRecord.duplicationStatus).toBe(originalRecord.duplicationStatus)
        expect(eventRecord.imageValidationStatus).toBe(originalRecord.imageValidationStatus)
        expect(eventRecord.imageOcrStatus).toBe(originalRecord.imageOcrStatus)
    })

    it('should start with PROCESSING status if a questionable tag is present', async () => {
        // 1. Initial State
        const eventData = createMockEvent({ tags: [QUESTIONABLE_TAGS_TO_VALIDATE[0]] })
        const eventRecord = await createInitialEventRecord(eventData)

        // 2. Assert
        expect(eventRecord.status).toBe(EVENT_STATUS.AI_TAGS_GENERATION)
    })

    it('should not send to AI tags generation if a questionable tag is present but FORCE_EVENTS_WITH_QUESTIONABLE_TAGS_TO_AI_TAGS_GENERATION is false', async () => {
        // Temporarily override the constant for this test
        jest.mock('../utils/constants', () => {
            const originalConstants = jest.requireActual('../utils/constants')
            return {
                ...originalConstants,
                FORCE_EVENTS_WITH_QUESTIONABLE_TAGS_TO_AI_TAGS_GENERATION: false
            }
        })
        // Re-import the module to apply the mock
        const { websiteServiceUtils } = await import('../services/websites/utils')
        const { eventsService } = await import('../services/events')
        const { EVENT_STATUS } = await import('../utils/interfaces/events')
        const { Utils, QUESTIONABLE_TAGS_TO_VALIDATE } = await import('../utils/utils')

        // 1. Initial State: Event with questionable tag and a valid category-subcategory pair
        const eventData = createMockEvent({
            tags: [QUESTIONABLE_TAGS_TO_VALIDATE[0], '#party', '#dj'],
            processedTags: [QUESTIONABLE_TAGS_TO_VALIDATE[0], '#party', '#dj']
        })
        // Manually create the event record body to ensure the correct constant is used
        const [body] = websiteServiceUtils.getEventRecordBodies([eventData])
        if (!body) throw new Error('Could not create event record body')
        const [eventRecord] = await eventsService.addEventsBatch([body])

        // 2. Assert
        expect(eventRecord.status).toBe(EVENT_STATUS.READY)

        // Restore original mock
        jest.mock('../utils/constants', () => {
            const originalConstants = jest.requireActual('../utils/constants')
            return {
                ...originalConstants,
                FORCE_EVENTS_WITH_QUESTIONABLE_TAGS_TO_AI_TAGS_GENERATION: true
            }
        })
        await import('../services/websites/utils')
        await import('../services/events')
        await import('../utils/interfaces/events')
        await import('../utils/utils')
    })

    it('should rebuild message for an event with BUILD status', async () => {
        // 1. Initial State: Create a processed event and set it to BUILD
        let eventRecord = await createInitialEventRecord(createMockEvent())
        await eventsService.updateEventById(eventRecord._id, {
            $set: { status: EVENT_STATUS.BUILD },
            $unset: { 'event.messageBuild': '' }
        })

        let eventInDb = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventInDb.status).toBe(EVENT_STATUS.BUILD)
        expect(eventInDb.event.messageBuild).toBeUndefined()

        // 2. Run the BUILD status processor
        await eventsService.processBuildStatusEvents()

        // 3. Assert
        eventInDb = (await eventsService.getEventsByIds([eventRecord._id.toHexString()]))[0]
        expect(eventInDb.status).toBe(EVENT_STATUS.READY)
        expect(eventInDb.event.messageBuild).toBeDefined()
    })

    it('should halt processing if duplicationStatus changes mid-flight', async () => {
        // 1. Setup: Event A is processed and ready for the next stage
        let eventA = await createInitialEventRecord(
            createMockEvent({ websiteBaseUrl: WEBSITES.DICE }),
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        eventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(eventA.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.PENDING)

        // 2. The Race: A more original event (from RA) appears and CSDC runs again
        await createInitialEventRecord(
            createMockEvent({
                title: eventA.event.title,
                startDate: eventA.event.startDate,
                websiteBaseUrl: WEBSITES.RA
            })
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()

        // 3. Assert Event A was demoted
        const updatedEventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(updatedEventA.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // 4. Run the next service (OCR)
        await imageOcrService.runImageOcr()

        // 5. Assert Event A was NOT processed by OCR
        const finalEventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(finalEventA.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.PENDING)
    })

    it('should be rejected by Telegram queue if duplicationStatus changes while in AI queue', async () => {
        // 1. Setup: Event A is processed and added to the AI queue
        let eventA = await createInitialEventRecord(
            createMockEvent({ websiteBaseUrl: WEBSITES.DICE }),
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        ;(googleVisionService.recognize as jest.Mock).mockResolvedValue('no useful tags here')
        await imageOcrService.runImageOcr()
        eventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        aiQueueService.addEventsToGenerateTagsQueue([eventA])
        expect(aiQueueService.getGenerateTagsQueueItemsCount()).toBe(1)

        // 2. The Race: A more original event appears and CSDC demotes Event A in the DB
        await createInitialEventRecord(
            createMockEvent({
                title: eventA.event.title,
                startDate: eventA.event.startDate,
                websiteBaseUrl: WEBSITES.RA
            })
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        const updatedEventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(updatedEventA.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // 3. AI service processes the stale event from its queue
        const mockAiResponse = { [eventA._id.toHexString()]: ['#concerts', '#rock'] }
        mockOpenAICreate.mockResolvedValue({
            output_text: JSON.stringify(mockAiResponse),
            usage: {}
        })
        await aiQueueService.processQueue(true)

        // 4. Assert Final State
        const finalEventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(finalEventA.status).toBe(EVENT_STATUS.VALIDATION)
        expect(finalEventA.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // 5. Assert it is NOT a candidate for the Telegram queue
        const isCandidate = Utils.eventServiceFilters.filterTelegramQueueCandidates(finalEventA)
        expect(isCandidate).toBe(false)
    })

    it('should be rejected by AI if duplicationStatus changes while in OCR queue', async () => {
        // 1. Setup: Event A is ready for OCR
        let eventA = await createInitialEventRecord(
            createMockEvent({ websiteBaseUrl: WEBSITES.DICE }),
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()
        eventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(eventA.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.PENDING)

        // 2. The Race: CSDC demotes Event A in the DB while it is notionally in the OCR queue
        await createInitialEventRecord(
            createMockEvent({
                title: eventA.event.title,
                startDate: eventA.event.startDate,
                websiteBaseUrl: WEBSITES.RA
            })
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        const updatedEventA_in_db = (
            await eventsService.getEventsByIds([eventA._id.toHexString()])
        )[0]
        expect(updatedEventA_in_db.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // 3. OCR service processes the stale event record it fetched before the race
        ;(googleVisionService.recognize as jest.Mock).mockResolvedValue('some text')
        await imageOcrService.runImageOcr()

        // 4. Assert AI queue filter rejects it
        const eventForAi = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        const isCandidateForAi =
            Utils.eventServiceFilters.filterAiTagsGenerationQueueCandidates(eventForAi)
        expect(isCandidateForAi).toBe(false)
    })

    it('should be rejected by OCR service if duplicationStatus changes while in validation queue', async () => {
        // 1. Setup: Event A is ready for image validation
        let eventA = await createInitialEventRecord(
            createMockEvent({ websiteBaseUrl: WEBSITES.DICE }),
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        eventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(eventA.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.PENDING)

        // 2. The Race: A more original event appears and CSDC runs again
        await createInitialEventRecord(
            createMockEvent({
                title: eventA.event.title,
                startDate: eventA.event.startDate,
                websiteBaseUrl: WEBSITES.RA
            })
        )
        await csDuplicationCheckService.checkCrossSiteDuplications()
        const updatedEventA_in_db = (
            await eventsService.getEventsByIds([eventA._id.toHexString()])
        )[0]
        expect(updatedEventA_in_db.duplicationStatus).toBe(EVENT_DUPLICATION_STATUS.CS_DUPLICATION)

        // 3. Image validation service processes its work
        ;(Utils.downloadAsBuffer as jest.Mock).mockResolvedValue(validImageBuffer)
        await imageValidationService.validateImages()

        // 4. Assert Event A was NOT processed by image validation
        const processedEventA = (await eventsService.getEventsByIds([eventA._id.toHexString()]))[0]
        expect(processedEventA.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.PENDING)
    })
})
