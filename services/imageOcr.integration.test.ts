import { imageOcrService } from './imageOcr'
import {
    EVENT_STATUS,
    EVENT_IMAGE_OCR_STATUS,
    IMappedEventRecord,
    EVENT_DUPLICATION_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS
} from '../utils/interfaces/events'
import { ObjectId, MongoClient, Db, Collection } from 'mongodb'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { Worker } from 'worker_threads'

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

jest.mock('../utils/constants', () => ({
    ...jest.requireActual('../utils/constants'),
    USE_OCR_WORKER: true
}))

jest.mock('worker_threads', () => ({
    ...jest.requireActual('worker_threads'),
    Worker: jest.fn()
}))

describe('imageOcrService - Integration Tests', () => {
    let eventsCollection: Collection<IMappedEventRecord>
    let mongod: MongoMemoryServer
    let client: MongoClient
    let memDb: Db
    const mockWorker = {
        on: jest.fn(),
        postMessage: jest.fn(),
        terminate: jest.fn()
    }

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
        await eventsCollection.deleteMany({})
        imageOcrService.stop()
        ;(Worker as unknown as jest.Mock).mockClear()
        mockWorker.on.mockClear()
    })

    it('should process events with PENDING ocr status', async () => {
        const event1 = createMockEvent(
            new ObjectId(),
            EVENT_STATUS.AI_TAGS_GENERATION,
            EVENT_IMAGE_OCR_STATUS.PENDING,
            'http://image.com/1.jpg'
        )
        await eventsCollection.insertOne(event1)
        ;(Worker as unknown as jest.Mock).mockImplementation(() => mockWorker)

        const ocrText = 'rock house unrecognized1 unrecognized2'
        mockWorker.on.mockImplementation((event, callback) => {
            if (event === 'message') {
                callback({ text: ocrText })
            }
            if (event === 'exit') {
                callback(0)
            }
        })

        await imageOcrService.runImageOcr()

        const updatedEvent = await eventsCollection.findOne({ _id: event1._id })
        expect(updatedEvent).not.toBeNull()
        expect(updatedEvent!.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.READY)
        expect(updatedEvent!.event.imageOcrText).toBe(ocrText)
        expect(updatedEvent!.event.imageOcrTags).toEqual(['#rock', '#house'])
    })

    it('should handle OCR worker error', async () => {
        const event1 = createMockEvent(
            new ObjectId(),
            EVENT_STATUS.AI_TAGS_GENERATION,
            EVENT_IMAGE_OCR_STATUS.PENDING,
            'http://image.com/1.jpg'
        )
        await eventsCollection.insertOne(event1)
        ;(Worker as unknown as jest.Mock).mockImplementation(() => mockWorker)

        const error = 'ocr error'
        mockWorker.on.mockImplementation((event, callback) => {
            if (event === 'error') {
                callback(new Error(error))
            }
        })

        await imageOcrService.runImageOcr()

        const updatedEvent = await eventsCollection.findOne({ _id: event1._id })
        expect(updatedEvent).not.toBeNull()
        expect(updatedEvent!.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.ERROR)
        expect(updatedEvent!.imageOcrError).toBe(error)
    })

    it('should handle missing image url', async () => {
        const event1 = createMockEvent(
            new ObjectId(),
            EVENT_STATUS.AI_TAGS_GENERATION,
            EVENT_IMAGE_OCR_STATUS.PENDING,
            null
        )
        await eventsCollection.insertOne(event1)

        await imageOcrService.runImageOcr()

        const updatedEvent = await eventsCollection.findOne({ _id: event1._id })
        expect(updatedEvent).not.toBeNull()
        expect(updatedEvent!.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.ERROR)
        expect(updatedEvent!.imageOcrError).toBe('Image URL is missing')
    })
})
