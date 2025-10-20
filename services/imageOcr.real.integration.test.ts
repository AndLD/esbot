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
import fs from 'fs'
import path from 'path'
import { Utils } from '../utils/utils'
import { getLogger } from '../utils/logger'

const logger = getLogger('services/imageOcr.real.integration.test')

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

describe('imageOcrService - Real Image Integration Tests', () => {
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
        await eventsCollection.deleteMany({})
        imageOcrService.stop()
    })

    const testCases: { image: string; expectedTags: string[]; expectedText: string[] }[] = [
        {
            image: 'truck_show.jpg',
            expectedTags: [],
            expectedText: ['TRUCK', 'SHOW']
        },
        {
            image: '90s_rb_house.jpg',
            expectedTags: ['90s', 'RB', 'HOUSE'],
            expectedText: []
        },
        {
            image: 'softball.jpg',
            expectedTags: [],
            expectedText: ['SOFTBALL']
        },
        {
            image: 'gothic_dance_party.jpg',
            expectedTags: ['DANCE', 'PARTY'],
            expectedText: ['GOTHIC']
        },
        {
            image: 'dj.jpg',
            expectedTags: ['DJ'],
            expectedText: []
        },
        {
            image: 'best_musical.jpg',
            expectedTags: ['MUSICAL'],
            expectedText: ['BEST']
        },
        {
            image: 'paint_your_partner_tim_burton_style.jpg',
            expectedTags: [],
            expectedText: ['PAINT', 'YOUR', 'PARTNER', 'TIM', 'BURTON', 'STYLE']
        }
    ]

    it.each(testCases)(
        'should process image $image and extract correct tags',
        async ({ image, expectedTags, expectedText }) => {
            const normalizedExpectedTags = Utils.escapeTags(expectedTags)

            const imagePath = path.resolve(__dirname, `../tests/fixtures/${image}`)
            const imageBuffer = fs.readFileSync(imagePath)
            const imageUrl = `data:image/jpeg;base64,${imageBuffer.toString('base64')}`

            const event1 = createMockEvent(
                new ObjectId(),
                EVENT_STATUS.AI_TAGS_GENERATION,
                EVENT_IMAGE_OCR_STATUS.PENDING,
                imageUrl
            )
            await eventsCollection.insertOne(event1)

            await imageOcrService.runImageOcr()

            const updatedEvent = await eventsCollection.findOne({ _id: event1._id })
            logger.debug('OCR Text:', updatedEvent?.event.imageOcrText)
            logger.debug('OCR Tags:', updatedEvent?.event.imageOcrTags)
            logger.debug('OCR error:', updatedEvent?.imageOcrError)
            expect(updatedEvent).not.toBeNull()
            expect(updatedEvent!.imageOcrStatus).toBe(EVENT_IMAGE_OCR_STATUS.READY)
            expect(updatedEvent!.event.imageOcrTags).toEqual(
                expect.arrayContaining(normalizedExpectedTags)
            )
            const ocrTextWords =
                updatedEvent!.event.imageOcrText?.toLowerCase().split(/\s+|\n/g) || []
            expect(ocrTextWords).toEqual(
                expect.arrayContaining(expectedText.map((t) => t.toLowerCase()))
            )
        },
        testCases.length * 10000
    )
})
