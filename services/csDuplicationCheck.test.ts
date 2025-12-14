import { csDuplicationCheckService } from './csDuplicationCheck'
import { eventsService } from './events'
import { aiQueueService } from './ai/aiQueue'
import { telegramService } from './telegram'
import { Utils } from '../utils/utils'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    EVENT_STATUS,
    ICSDuplicateGroup,
    IMappedEventRecord
} from '../utils/interfaces/events'
import * as constants from '../utils/constants'
import { WEBSITES } from '../utils/constants'
import { ObjectId } from 'mongodb'

// Mock dependencies
jest.mock('./events')
jest.mock('./ai')
jest.mock('./telegram')
jest.mock('../utils/utils', () => ({
    ...jest.requireActual('../utils/utils'),
    Utils: {
        ...jest.requireActual('../utils/utils').Utils,
        sleep: jest.fn().mockResolvedValue(undefined),
        convertMappedEventToTelegramMessage: jest
            .fn()
            .mockReturnValue({ text: 'mock message', imageUrl: null })
    }
}))

const mockedEventsService = eventsService as jest.Mocked<typeof eventsService>
const mockedAiService = aiQueueService as jest.Mocked<typeof aiQueueService>
const mockedTelegramService = telegramService as jest.Mocked<typeof telegramService>

describe('csDuplicationCheckService', () => {
    beforeEach(() => {
        // Reset mocks before each test
        jest.clearAllMocks()
        // Reset internal state of the service
        csDuplicationCheckService.stop() // This sets isSchedulerEnabled to false and shouldCancelTask to true
    })

    const createMockEvent = (
        id: string,
        title: string,
        startDate: string,
        website: WEBSITES,
        status: EVENT_STATUS = EVENT_STATUS.AI_TAGS_GENERATION
    ): IMappedEventRecord => ({
        _id: new ObjectId(id),
        event: {
            title,
            startDate,
            websiteBaseUrl: website,
            // Add other necessary IMappedEvent fields
            sourceEventId: 'test-id',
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
        duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING,
        imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID,
        imageOcrStatus:
            status === EVENT_STATUS.AI_TAGS_GENERATION
                ? EVENT_IMAGE_OCR_STATUS.PENDING
                : EVENT_IMAGE_OCR_STATUS.SKIPPED,
        rating: 0
    })

    it('should do nothing if no events are found for checking', async () => {
        mockedEventsService.getIdsForCSCheck.mockResolvedValue([])

        await csDuplicationCheckService.runManualCheck()

        expect(mockedEventsService.getCSDuplicateGroups).not.toHaveBeenCalled()
    })

    it('should mark non-duplicates as READY and queue for AI if PROCESSING', async () => {
        const event1 = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Event 1',
            '2025-10-10T20:00:00.000Z',
            WEBSITES.RA,
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        const ids = [event1._id]
        const updates: any[] = []

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: event1._id, duplicationStatus: event1.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([]) // No groups with count > 1
        mockedEventsService.getEventsByIds.mockResolvedValue([event1]) // For the final cleanup step
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        // Check that the event is marked as READY
        expect(updates).toContainEqual({
            eventId: event1._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })

        // Check that the event was sent to the AI queue
        expect(mockedAiService.addEventsToGenerateTagsQueue).toHaveBeenCalledTimes(1)
        expect(mockedAiService.addEventsToGenerateTagsQueue).toHaveBeenCalledWith([event1])
    })

    it('should handle a simple duplicate group and sort by originality', async () => {
        const eventOriginal = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Duplicate Event',
            '2025-10-10T20:00:00.000Z',
            WEBSITES.RA
        ) // Original (RA is first)
        const eventDuplicate = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'Duplicate Event',
            '2025-10-10T20:00:00.000Z',
            WEBSITES.DICE
        ) // Duplicate
        const ids = [eventOriginal._id, eventDuplicate._id]
        const updates: any[] = []

        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'Duplicate Event', startDate: '2025-10-10T20:00:00.000Z' },
            events: [
                { _id: eventOriginal._id, websiteBaseUrl: eventOriginal.event.websiteBaseUrl },
                { _id: eventDuplicate._id, websiteBaseUrl: eventDuplicate.event.websiteBaseUrl }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: eventOriginal._id, duplicationStatus: eventOriginal.duplicationStatus },
            { _id: eventDuplicate._id, duplicationStatus: eventDuplicate.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        // Return in reverse originality order to test the sort
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([
            eventDuplicate,
            eventOriginal
        ])
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        expect(updates).toContainEqual({
            eventId: eventOriginal._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })
        expect(updates).toContainEqual({
            eventId: eventDuplicate._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
        })
    })

    it('should preserve an existing READY event as the original, ignoring originality order', async () => {
        const existingOriginal = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Permanent Original',
            '2025-10-11T20:00:00.000Z',
            WEBSITES.DICE
        ) // Low originality, but already READY
        existingOriginal.duplicationStatus = EVENT_DUPLICATION_STATUS.READY

        const newChallenger = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'Permanent Original',
            '2025-10-11T20:00:00.000Z',
            WEBSITES.TICKETMASTER
        ) // High originality, but new
        const ids = [newChallenger._id]
        const updates: any[] = []

        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'Permanent Original', startDate: '2025-10-11T20:00:00.000Z' },
            events: [
                { _id: newChallenger._id, websiteBaseUrl: newChallenger.event.websiteBaseUrl }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: newChallenger._id, duplicationStatus: newChallenger.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        // The service will find both the new event and the existing original
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([
            newChallenger,
            existingOriginal
        ])
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        // The new, more original event should be marked as the duplicate
        expect(updates).toContainEqual({
            eventId: newChallenger._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
        })

        // No other updates should have happened
        expect(updates.length).toBe(1)
    })

    it('should redefine original event if a more original one appears and the flag is on', async () => {
        Object.defineProperty(constants, 'ALLOW_ORIGINAL_EVENT_REDEFINITION', {
            value: true,
            writable: true
        })

        const existingOriginal = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Redefine Original',
            '2025-10-12T20:00:00.000Z',
            WEBSITES.DICE // Lower originality
        )
        existingOriginal.duplicationStatus = EVENT_DUPLICATION_STATUS.READY

        const newChallenger = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'Redefine Original',
            '2025-10-12T20:00:00.000Z',
            WEBSITES.RA // Higher originality
        )
        const ids = [newChallenger._id]
        const updates: any[] = []

        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'Redefine Original', startDate: '2025-10-12T20:00:00.000Z' },
            events: [
                { _id: newChallenger._id, websiteBaseUrl: newChallenger.event.websiteBaseUrl }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: newChallenger._id, duplicationStatus: newChallenger.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([
            existingOriginal,
            newChallenger
        ])
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        // The old original should be demoted
        expect(updates).toContainEqual({
            eventId: existingOriginal._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
        })

        // The new challenger should be promoted
        expect(updates).toContainEqual({
            eventId: newChallenger._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })

        // The new original should be sent to the AI queue
        expect(mockedAiService.addEventsToGenerateTagsQueue).toHaveBeenCalledWith([newChallenger])

        // Restore the original value
        Object.defineProperty(constants, 'ALLOW_ORIGINAL_EVENT_REDEFINITION', {
            value: false,
            writable: true
        })
    })

    it('should ignore events with null or empty titles/dates', async () => {
        // This test relies on the implementation detail that getIdsForCSCheck filters these out.
        // So if we call the service with only invalid events, it should do nothing.
        mockedEventsService.getIdsForCSCheck.mockResolvedValue([])

        await csDuplicationCheckService.runManualCheck()

        // The main aggregation should not even be called if there are no valid IDs to check
        expect(mockedEventsService.getCSDuplicateGroups).not.toHaveBeenCalled()
        expect(mockedEventsService.bulkUpdateDuplicationStatus).not.toHaveBeenCalled()
    })

    it('should treat titles with different casing as duplicates', async () => {
        const eventUpper = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Case Test',
            '2025-10-12T20:00:00.000Z',
            WEBSITES.RA
        )
        const eventLower = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'case test',
            '2025-10-12T20:00:00.000Z',
            WEBSITES.DICE
        )
        const ids = [eventUpper._id, eventLower._id]
        const updates: any[] = []

        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'case test', startDate: '2025-10-12T20:00:00.000Z' }, // Aggregation returns lowercase title
            events: [
                { _id: eventUpper._id, websiteBaseUrl: eventUpper.event.websiteBaseUrl },
                { _id: eventLower._id, websiteBaseUrl: eventLower.event.websiteBaseUrl }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: eventUpper._id, duplicationStatus: eventUpper.duplicationStatus },
            { _id: eventLower._id, duplicationStatus: eventLower.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([
            eventUpper,
            eventLower
        ])
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        // RA event should be original, DICE event should be duplicate
        expect(updates).toContainEqual({
            eventId: eventUpper._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })
        expect(updates).toContainEqual({
            eventId: eventLower._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
        })
    })

    it('should treat titles with different whitespace as duplicates', async () => {
        const eventSpaced = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            '  Whitespace Test  ',
            '2025-10-12T21:00:00.000Z',
            WEBSITES.RA
        )
        const eventTrimmed = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'Whitespace Test',
            '2025-10-12T21:00:00.000Z',
            WEBSITES.DICE
        )
        const ids = [eventSpaced._id, eventTrimmed._id]
        const updates: any[] = []

        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'whitespace test', startDate: '2025-10-12T21:00:00' }, // Aggregation returns trimmed, lowercase title
            events: [
                { _id: eventSpaced._id, websiteBaseUrl: eventSpaced.event.websiteBaseUrl },
                { _id: eventTrimmed._id, websiteBaseUrl: eventTrimmed.event.websiteBaseUrl }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: eventSpaced._id, duplicationStatus: eventSpaced.duplicationStatus },
            { _id: eventTrimmed._id, duplicationStatus: eventTrimmed.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([
            eventSpaced,
            eventTrimmed
        ])
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        // RA event should be original, DICE event should be duplicate
        expect(updates).toContainEqual({
            eventId: eventSpaced._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })
        expect(updates).toContainEqual({
            eventId: eventTrimmed._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
        })
    })

    it('should treat events with different milliseconds as duplicates', async () => {
        const event1 = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Millisecond Test',
            '2025-10-13T20:00:00.123Z',
            WEBSITES.RA
        )
        const event2 = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'Millisecond Test',
            '2025-10-13T20:00:00.999Z',
            WEBSITES.DICE
        )
        const ids = [event1._id, event2._id]
        const updates: any[] = []

        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'millisecond test', startDate: '2025-10-13T20:00:00' }, // Truncated date
            events: [
                { _id: event1._id, websiteBaseUrl: event1.event.websiteBaseUrl },
                { _id: event2._id, websiteBaseUrl: event2.event.websiteBaseUrl }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: event1._id, duplicationStatus: event1.duplicationStatus },
            { _id: event2._id, duplicationStatus: event2.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([event1, event2])
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        // RA event should be original, DICE event should be duplicate
        expect(updates).toContainEqual({
            eventId: event1._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })
        expect(updates).toContainEqual({
            eventId: event2._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
        })
    })

    it('should send PROCESSING events to AI queue, but not other statuses', async () => {
        const eventProcessing = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'AI Event',
            '2025-10-10T20:00:00.000Z',
            WEBSITES.RA,
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        const eventValidation = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'AI Event',
            '2025-10-10T20:00:00.000Z',
            WEBSITES.DICE,
            EVENT_STATUS.VALIDATION
        )

        const ids = [eventProcessing._id, eventValidation._id]
        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'AI Event', startDate: '2025-10-10T20:00:00.000Z' },
            events: [
                { _id: eventProcessing._id, websiteBaseUrl: eventProcessing.event.websiteBaseUrl },
                { _id: eventValidation._id, websiteBaseUrl: eventValidation.event.websiteBaseUrl }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            {
                _id: eventProcessing._id,
                duplicationStatus: eventProcessing.duplicationStatus
            },
            { _id: eventValidation._id, duplicationStatus: eventValidation.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([
            eventValidation,
            eventProcessing
        ])

        await csDuplicationCheckService.runManualCheck()

        // eventProcessing is original due to website order and should be sent to AI
        expect(mockedAiService.addEventsToGenerateTagsQueue).toHaveBeenCalledTimes(1)
        expect(mockedAiService.addEventsToGenerateTagsQueue).toHaveBeenCalledWith([eventProcessing])
    })

    it('should prioritize listed websites over unlisted ones', async () => {
        const knownWebsiteEvent = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Originality Test',
            '2025-10-14T20:00:00.000Z',
            WEBSITES.RA
        )
        const unknownWebsiteEvent = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'Originality Test',
            '2025-10-14T20:00:00.000Z',
            'unknown-website' as WEBSITES
        )
        const ids = [knownWebsiteEvent._id, unknownWebsiteEvent._id]
        const updates: any[] = []

        const duplicateGroup: ICSDuplicateGroup = {
            _id: { title: 'originality test', startDate: '2025-10-14T20:00:00' },
            events: [
                {
                    _id: knownWebsiteEvent._id,
                    websiteBaseUrl: knownWebsiteEvent.event.websiteBaseUrl
                },
                {
                    _id: unknownWebsiteEvent._id,
                    websiteBaseUrl: unknownWebsiteEvent.event.websiteBaseUrl
                }
            ],
            count: 2
        }

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            {
                _id: knownWebsiteEvent._id,
                duplicationStatus: knownWebsiteEvent.duplicationStatus
            },
            {
                _id: unknownWebsiteEvent._id,
                duplicationStatus: unknownWebsiteEvent.duplicationStatus
            }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([duplicateGroup])
        // Return the unknown one first to ensure sorting is effective
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValue([
            unknownWebsiteEvent,
            knownWebsiteEvent
        ])
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementation((upd) => {
            updates.push(...upd)
            return Promise.resolve(upd.length)
        })

        await csDuplicationCheckService.runManualCheck()

        // The known website (RA) should be the original
        expect(updates).toContainEqual({
            eventId: knownWebsiteEvent._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY
        })
        // The unknown website event should be the duplicate
        expect(updates).toContainEqual({
            eventId: unknownWebsiteEvent._id.toString(),
            duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION
        })
    })

    it('should be interruptible by the stop command', async () => {
        const event1 = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Event 0',
            '2025-10-10T20:00:00.000Z',
            WEBSITES.RA
        )
        const event2 = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a2',
            'Event 0',
            '2025-10-10T20:00:00.000Z',
            WEBSITES.DICE
        )

        const groups: ICSDuplicateGroup[] = Array.from({ length: 150 }, (_, i) => ({
            _id: { title: `Event ${i}`, startDate: '2025-10-10T20:00:00.000Z' },
            events: [],
            count: 2
        }))
        const ids = groups.map(() => new ObjectId())

        mockedEventsService.getIdsForCSCheck.mockResolvedValue(
            ids.map((_id) => ({
                _id,
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
            }))
        )
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue(groups)
        // Return a group with 2 candidates to ensure the update logic is triggered
        mockedEventsService.getDuplicateCandidatesForGroups.mockResolvedValueOnce([event1, event2])

        // When bulkUpdate is called for the first chunk, it triggers the stop command
        mockedEventsService.bulkUpdateDuplicationStatus.mockImplementationOnce(() => {
            csDuplicationCheckService.stop()
            return Promise.resolve(1)
        })

        await csDuplicationCheckService.runManualCheck()

        // It should have processed the first chunk, but not the second
        expect(mockedEventsService.getDuplicateCandidatesForGroups).toHaveBeenCalledTimes(1)
        // The final cleanup step should be skipped because the task was cancelled
        expect(mockedEventsService.bulkUpdateDuplicationStatus).toHaveBeenCalledTimes(1)
    })

    it('should not queue events for AI or Telegram when in test mode', async () => {
        const event1 = createMockEvent(
            '65a6a8a8a8a8a8a8a8a8a8a1',
            'Test Mode Event',
            '2025-10-15T20:00:00.000Z',
            WEBSITES.RA,
            EVENT_STATUS.AI_TAGS_GENERATION
        )
        const ids = [event1._id]

        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            { _id: event1._id, duplicationStatus: event1.duplicationStatus }
        ])
        mockedEventsService.getCSDuplicateGroups.mockResolvedValue([]) // No duplicate groups
        mockedEventsService.getEventsByIds.mockResolvedValue([event1]) // For the final cleanup step

        await csDuplicationCheckService.runTestModeCheck()

        // The event should be marked as READY
        expect(mockedEventsService.bulkUpdateDuplicationStatus).toHaveBeenCalledWith([
            { eventId: event1._id.toString(), duplicationStatus: EVENT_DUPLICATION_STATUS.READY }
        ])

        // But nothing should be queued
        expect(mockedAiService.addEventsToGenerateTagsQueue).not.toHaveBeenCalled()
        expect(mockedTelegramService.addMessagesToQueue).not.toHaveBeenCalled()
    })

    it('should not run if a check is already in progress', async () => {
        mockedEventsService.getIdsForCSCheck.mockResolvedValue([
            {
                _id: new ObjectId(),
                duplicationStatus: EVENT_DUPLICATION_STATUS.CS_DUPLICATION_CHECKING
            }
        ])
        // Make the first check hang by not resolving the promise
        mockedEventsService.getCSDuplicateGroups.mockReturnValue(new Promise(() => {}))

        // Start the first check (it will hang)
        csDuplicationCheckService.runManualCheck()
        // Try to start a second one immediately
        await csDuplicationCheckService.runManualCheck()

        // getIdsForCSCheck should only have been called once for the first run
        expect(mockedEventsService.getIdsForCSCheck).toHaveBeenCalledTimes(1)
    })

    describe('Scheduler Control', () => {
        beforeEach(() => {
            jest.useFakeTimers()
        })

        afterEach(() => {
            jest.useRealTimers()
        })

        it('should start the timer when init() is called', () => {
            const setIntervalSpy = jest.spyOn(global, 'setInterval')
            csDuplicationCheckService.init()
            expect(setIntervalSpy).toHaveBeenCalledTimes(1)
            expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 5 * 60 * 1000)
            csDuplicationCheckService.stop() // Clean up
        })

        it('should clear the timer when stop() is called', () => {
            const clearIntervalSpy = jest.spyOn(global, 'clearInterval')
            csDuplicationCheckService.init()
            csDuplicationCheckService.stop()
            expect(clearIntervalSpy).toHaveBeenCalledTimes(1)
        })

        it('should not start a new timer if init() is called when already active', () => {
            const setIntervalSpy = jest.spyOn(global, 'setInterval')
            csDuplicationCheckService.init() // First call
            csDuplicationCheckService.init() // Second call
            expect(setIntervalSpy).toHaveBeenCalledTimes(1) // Should only be called once
            csDuplicationCheckService.stop() // Clean up
        })
    })
})
