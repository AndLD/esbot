import { MongoClient, Db, Collection, ObjectId } from 'mongodb'
import { imageValidationService } from './imageValidation'
import {
    EVENT_DUPLICATION_STATUS,
    EVENT_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    IMappedEventRecord,
    VALIDATION_REASON,
    EVENT_IMAGE_OCR_STATUS
} from '../utils/interfaces/events'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { Utils } from '../utils/utils'
import { imageSize } from 'image-size'
import { imageService } from './image'

jest.mock('../utils/utils')
jest.mock('image-size')
jest.mock('./image')
const mockedUtils = Utils as jest.Mocked<typeof Utils>
const mockedImageSize = imageSize as jest.MockedFunction<typeof imageSize>
const mockedImageService = imageService as jest.Mocked<typeof imageService>

describe('imageValidationService integration', () => {
    let mongod: MongoMemoryServer
    let client: MongoClient
    let db: Db
    let eventsCollection: Collection<IMappedEventRecord>

    beforeAll(async () => {
        mongod = await MongoMemoryServer.create()
        const uri = mongod.getUri()
        client = new MongoClient(uri)
        await client.connect()
        db = client.db('test')
        eventsCollection = db.collection<IMappedEventRecord>('events')
        Object.assign(require('./db'), { db: db })
    })

    afterAll(async () => {
        await client.close()
        await mongod.stop()
    })

    beforeEach(async () => {
        await eventsCollection.deleteMany({})
        jest.clearAllMocks()
        mockedUtils.sleep.mockResolvedValue(undefined)
    })

    it('should only process events with PENDING status', async () => {
        const events: Partial<IMappedEventRecord>[] = [
            {
                _id: new ObjectId(),
                createdAt: Date.now(),
                status: EVENT_STATUS.READY,
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
                rating: 0,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
                event: { imageUrl: 'http://example.com/a.jpg' } as any
            },
            {
                _id: new ObjectId(),
                createdAt: Date.now(),
                status: EVENT_STATUS.READY,
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
                rating: 0,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
                event: { imageUrl: 'http://example.com/b.jpg' } as any
            },
            {
                _id: new ObjectId(),
                createdAt: Date.now(),
                status: EVENT_STATUS.READY,
                duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
                rating: 0,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
                event: { imageUrl: 'http://example.com/c.jpg' } as any
            }
        ]
        await eventsCollection.insertMany(events as IMappedEventRecord[])
        mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(11 * 1024))
        mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))
        mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')

        await imageValidationService.validateImages()

        const processedEvent = await eventsCollection.findOne({
            'event.imageUrl': 'http://example.com/a.jpg'
        })
        expect(processedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.READY)

        const readyEvent = await eventsCollection.findOne({
            'event.imageUrl': 'http://example.com/b.jpg'
        })
        expect(readyEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.READY)

        const invalidEvent = await eventsCollection.findOne({
            'event.imageUrl': 'http://example.com/c.jpg'
        })
        expect(invalidEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
    })

    it('should set status to READY for valid image', async () => {
        const event = {
            _id: new ObjectId(),
            createdAt: Date.now(),
            status: EVENT_STATUS.READY,
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
            rating: 0,
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
            event: { imageUrl: 'https://via.placeholder.com/150' } as any,
            validationReasons: []
        }
        await eventsCollection.insertOne(event as IMappedEventRecord)
        mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(11 * 1024))
        mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))
        mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')

        await imageValidationService.validateImages()

        const updatedEvent = await eventsCollection.findOne({ _id: event._id })
        expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.READY)
        expect(updatedEvent!.validationReasons).toEqual([])
    })

    it('should set status to INVALID for event without imageUrl', async () => {
        const event = {
            _id: new ObjectId(),
            createdAt: Date.now(),
            status: EVENT_STATUS.READY,
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
            rating: 0,
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
            event: { imageUrl: null } as any,
            validationReasons: []
        }
        await eventsCollection.insertOne(event as IMappedEventRecord)

        await imageValidationService.validateImages()

        const updatedEvent = await eventsCollection.findOne({ _id: event._id })
        expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
        expect(updatedEvent!.validationReasons).toContain(VALIDATION_REASON.EVENT_WITHOUT_IMAGE_URL)
    })

    it('should handle real downloadAsBuffer', async () => {
        const event = {
            _id: new ObjectId(),
            createdAt: Date.now(),
            status: EVENT_STATUS.READY,
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
            rating: 0,
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
            event: {
                imageUrl:
                    'https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png'
            } as any,
            validationReasons: []
        }
        await eventsCollection.insertOne(event as IMappedEventRecord)
        const originalUtils = jest.requireActual('../utils/utils')
        const originalImageSize = jest.requireActual('image-size')
        const originalImageService = jest.requireActual('./image')
        mockedUtils.downloadAsBuffer.mockImplementation(originalUtils.Utils.downloadAsBuffer)
        mockedImageSize.mockImplementation(originalImageSize)
        mockedImageService.getExtensionFromBuffer.mockImplementation(
            originalImageService.imageService.getExtensionFromBuffer
        )

        await imageValidationService.validateImages()

        const updatedEvent = await eventsCollection.findOne({ _id: event._id })
        expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.READY)
        expect(updatedEvent!.validationReasons).toEqual([])
    })

    describe('edge cases', () => {
        const createTestEvent = (imageUrl: string | null) => ({
            _id: new ObjectId(),
            createdAt: Date.now(),
            status: EVENT_STATUS.READY,
            duplicationStatus: EVENT_DUPLICATION_STATUS.READY,
            rating: 0,
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING,
            imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
            event: { imageUrl } as any,
            validationReasons: []
        })

        it('should set status to INVALID for image with size larger than IMAGE_MAX_SIZE', async () => {
            const event = createTestEvent('http://example.com/large.jpg')
            await eventsCollection.insertOne(event as IMappedEventRecord)
            mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(10 * 1024 * 1024 + 1))
            mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))
            mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')

            await imageValidationService.validateImages()

            const updatedEvent = await eventsCollection.findOne({ _id: event._id })
            expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
            expect(updatedEvent!.validationReasons).toContain(VALIDATION_REASON.IMAGE_SIZE_TOO_BIG)
        })

        it.skip('should set status to INVALID for image with size smaller than IMAGE_MIN_SIZE', async () => {
            const event = createTestEvent('http://example.com/small.jpg')
            await eventsCollection.insertOne(event as IMappedEventRecord)
            mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(10 * 1024 - 1))
            mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))
            mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')

            await imageValidationService.validateImages()

            const updatedEvent = await eventsCollection.findOne({ _id: event._id })
            expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
            expect(updatedEvent!.validationReasons).toContain(
                VALIDATION_REASON.IMAGE_SIZE_TOO_SMALL
            )
        })

        it('should set status to INVALID for image with dimensions sum larger than IMAGE_MAX_DIMENSION_SUM', async () => {
            const event = createTestEvent('http://example.com/dimensions.jpg')
            await eventsCollection.insertOne(event as IMappedEventRecord)
            mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(11 * 1024))
            mockedImageSize.mockImplementation(() => ({ width: 5000, height: 5001, type: 'jpg' }))
            mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')

            await imageValidationService.validateImages()

            const updatedEvent = await eventsCollection.findOne({ _id: event._id })
            expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
            expect(updatedEvent!.validationReasons).toContain(
                VALIDATION_REASON.IMAGE_ASPECT_RATIO_INVALID
            )
        })

        it('should set status to INVALID for image with aspect ratio larger than IMAGE_ASPECT_RATIO_MAX', async () => {
            const event = createTestEvent('http://example.com/aspect.jpg')
            await eventsCollection.insertOne(event as IMappedEventRecord)
            mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(11 * 1024))
            mockedImageSize.mockImplementation(() => ({ width: 2001, height: 100, type: 'jpg' }))
            mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')

            await imageValidationService.validateImages()

            const updatedEvent = await eventsCollection.findOne({ _id: event._id })
            expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
            expect(updatedEvent!.validationReasons).toContain(
                VALIDATION_REASON.IMAGE_ASPECT_RATIO_INVALID
            )
        })

        it('should set status to INVALID for image with invalid extension', async () => {
            const event = createTestEvent('http://example.com/invalid.gif')
            await eventsCollection.insertOne(event as IMappedEventRecord)
            mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(11 * 1024))
            mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'gif' }))
            mockedImageService.getExtensionFromBuffer.mockResolvedValue('gif')

            await imageValidationService.validateImages()

            const updatedEvent = await eventsCollection.findOne({ _id: event._id })
            expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.INVALID)
            expect(updatedEvent!.validationReasons).toContain(VALIDATION_REASON.IMAGE_EXT_INVALID)
        })

        it('should not crash and handle error when imageSize throws an error', async () => {
            const event = createTestEvent('http://example.com/corrupted.jpg')
            await eventsCollection.insertOne(event as IMappedEventRecord)
            mockedUtils.downloadAsBuffer.mockResolvedValue(Buffer.alloc(11 * 1024))
            mockedImageSize.mockImplementation(() => {
                throw new Error('Corrupted image')
            })
            mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')

            await imageValidationService.validateImages()

            const updatedEvent = await eventsCollection.findOne({ _id: event._id })
            expect(updatedEvent!.imageValidationStatus).toBe(EVENT_IMAGE_VALIDATION_STATUS.READY)
        })
    })
})
