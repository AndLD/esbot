import { imageOcrService } from './imageOcr'
import { eventsService } from './events'
import {
    EVENT_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    IMappedEventRecord,
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS
} from '../utils/interfaces/events'
import { ObjectId } from 'mongodb'

import { websiteServiceUtils } from './websites/utils'
import { eventServiceUtils } from './events/utils'

jest.mock('./events')
jest.mock('./websites/utils')
jest.mock('./events/utils')
jest.mock('./ocr/googleVision', () => ({
    googleVisionService: {
        recognize: jest.fn()
    }
}))

jest.mock('worker_threads', () => ({
    ...jest.requireActual('worker_threads'),
    Worker: jest.fn()
}))

const createMockEvent = (
    id: ObjectId,
    status: EVENT_STATUS,
    ocrStatus: EVENT_IMAGE_OCR_STATUS,
    imageUrl: string | null
): IMappedEventRecord => ({
    _id: id,
    event: {
        title: 'Test Event',
        startDate: '2025-11-01T20:00:00.000Z',
        websiteBaseUrl: 'test.com' as any,
        sourceEventId: id.toHexString(),
        imageUrl,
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
        ticketsUrl: null
    },
    createdAt: Date.now(),
    status,
    duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
    imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY,
    imageOcrStatus: ocrStatus,
    rating: 0
})

describe('imageOcrService - Unit Tests', () => {
    jest.useFakeTimers()
    const mockedEventsService = eventsService as jest.Mocked<typeof eventsService>
    const mockedWebsiteServiceUtils = websiteServiceUtils as jest.Mocked<typeof websiteServiceUtils>
    const mockedEventServiceUtils = eventServiceUtils as jest.Mocked<typeof eventServiceUtils>

    afterEach(() => {
        jest.restoreAllMocks()
    })

    it('should start and stop the scheduler', () => {
        expect(imageOcrService.isActive()).toBe(false)
        imageOcrService.init()
        expect(imageOcrService.isActive()).toBe(true)
        imageOcrService.stop()
        expect(imageOcrService.isActive()).toBe(false)
    })

    it('should not run if already running', async () => {
        mockedEventsService.getEventsForOcr.mockResolvedValueOnce([
            createMockEvent(
                new ObjectId(),
                EVENT_STATUS.AI_TAGS_GENERATION,
                EVENT_IMAGE_OCR_STATUS.PENDING,
                'url'
            )
        ])
        jest.spyOn(require('worker_threads'), 'Worker').mockImplementation(() => {
            return {
                on: (event: string, callback: (code: number) => void) => {
                    if (event === 'exit') {
                        setTimeout(() => callback(0), 100)
                    }
                },
                postMessage: () => {},
                terminate: () => {}
            } as any
        })

        const promise = imageOcrService.runImageOcr()
        await imageOcrService.runImageOcr()

        expect(mockedEventsService.getEventsForOcr).toHaveBeenCalledTimes(1)

        await jest.runOnlyPendingTimersAsync()

        await promise
    })

    // TODO: Remove
    it.skip('should process events in batches', async () => {
        const events = Array.from({ length: 15 }, () =>
            createMockEvent(
                new ObjectId(),
                EVENT_STATUS.AI_TAGS_GENERATION,
                EVENT_IMAGE_OCR_STATUS.PENDING,
                'url'
            )
        )
        mockedEventsService.getEventsForOcr.mockResolvedValue(events)
        mockedEventServiceUtils.addEventsToAllQueues.mockImplementation(() => {})
        jest.spyOn(require('worker_threads'), 'Worker').mockImplementation(() => {
            return {
                on: (event: string, callback: (result: { text: string }) => void) => {
                    if (event === 'message') {
                        callback({ text: 'test' })
                    }
                },
                postMessage: () => {},
                terminate: () => {}
            } as any
        })

        const promise = imageOcrService.runImageOcr()
        await imageOcrService.runImageOcr()

        expect(mockedEventsService.bulkUpdateEvents).toHaveBeenCalledTimes(2)

        await jest.runOnlyPendingTimersAsync()

        await promise
    }, 10000)
})
