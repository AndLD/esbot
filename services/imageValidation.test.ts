import { imageValidationService } from './imageValidation'
import { dbService } from './db'
import { websiteServiceUtils } from './websites/utils'
import { Utils } from '../utils/utils'
import { imageSize } from 'image-size'
import { imageService } from './image'
import {
    EVENT_IMAGE_OCR_STATUS,
    EVENT_IMAGE_VALIDATION_STATUS,
    VALIDATION_REASON
} from '../utils/interfaces/events'
import { ObjectId } from 'mongodb'
import { eventServiceUtils } from './events/utils'

jest.mock('./db')
jest.mock('./websites/utils')
jest.mock('./events/utils')
jest.mock('../utils/utils')
jest.mock('image-size')
jest.mock('./image')

const mockedDbService = dbService as jest.Mocked<typeof dbService> & {
    bulkWrite: jest.Mock
    getDocsByFilter: jest.Mock
}
const mockedWebsiteServiceUtils = websiteServiceUtils as jest.Mocked<typeof websiteServiceUtils>
const mockedEventServiceUtils = eventServiceUtils as jest.Mocked<typeof eventServiceUtils>
const mockedUtils = Utils as jest.Mocked<typeof Utils>
const mockedImageSize = imageSize as jest.MockedFunction<typeof imageSize>
const mockedImageService = imageService as jest.Mocked<typeof imageService>

describe('imageValidationService', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockedUtils.sleep.mockResolvedValue(undefined)
        mockedDbService.bulkWrite = jest.fn()
        mockedDbService.getDocsByFilter = jest.fn()
    })

    it('should validate a valid image', async () => {
        const event = {
            _id: new ObjectId('68e9f1cc0e800a58ac87182b'),
            event: { imageUrl: 'http://valid.com/image.jpg' },
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }
        const imageBuffer = Buffer.alloc(11 * 1024)

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])
        mockedUtils.downloadAsBuffer.mockResolvedValue(imageBuffer)
        mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')
        mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))

        await (imageValidationService as any).validateImages()

        expect(mockedDbService.bulkWrite).toHaveBeenCalledWith('events', expect.any(Array))
        const bulkOps = mockedDbService.bulkWrite.mock.calls[0][1]
        expect(bulkOps[0].updateOne.filter._id.toString()).toEqual(event._id.toString())
        expect(bulkOps[0].updateOne.update).toEqual({
            $set: { imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY },
            $addToSet: { validationReasons: { $each: [] } }
        })
        expect(mockedEventServiceUtils.addEventsToAllQueues).toHaveBeenCalledWith([
            {
                ...event,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY,
                validationReasons: []
            }
        ])
    })

    it('should invalidate an event without an image URL', async () => {
        const event = {
            _id: new ObjectId('68e9f1cc0e800a58ac87182c'),
            event: { imageUrl: null },
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])

        await (imageValidationService as any).validateImages()

        expect(mockedDbService.bulkWrite).toHaveBeenCalledWith('events', expect.any(Array))
        const bulkOps = mockedDbService.bulkWrite.mock.calls[0][1]
        expect(bulkOps[0].updateOne.filter._id.toString()).toEqual(event._id.toString())
        expect(bulkOps[0].updateOne.update.$set.imageValidationStatus).toEqual(
            EVENT_IMAGE_VALIDATION_STATUS.INVALID
        )
        expect(bulkOps[0].updateOne.update.$addToSet.validationReasons.$each).toEqual([
            VALIDATION_REASON.EVENT_WITHOUT_IMAGE_URL
        ])
        expect(mockedEventServiceUtils.addEventsToAllQueues).toHaveBeenCalledWith([
            {
                ...event,
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED,
                validationReasons: [VALIDATION_REASON.EVENT_WITHOUT_IMAGE_URL]
            }
        ])
    })

    it('should invalidate an image that fails to download', async () => {
        const event = {
            _id: new ObjectId('68e9f1cc0e800a58ac87182d'),
            event: { imageUrl: 'http://invalid.com/image.jpg' },
            imageOcrStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])
        mockedUtils.downloadAsBuffer.mockResolvedValue(null)

        await (imageValidationService as any).validateImages()

        expect(mockedDbService.bulkWrite).toHaveBeenCalledWith('events', expect.any(Array))
        const bulkOps = mockedDbService.bulkWrite.mock.calls[0][1]
        expect(bulkOps[0].updateOne.filter._id.toString()).toEqual(event._id.toString())
        expect(bulkOps[0].updateOne.update.$set.imageValidationStatus).toEqual(
            EVENT_IMAGE_VALIDATION_STATUS.INVALID
        )
        expect(bulkOps[0].updateOne.update.$addToSet.validationReasons.$each).toEqual([
            VALIDATION_REASON.IMAGE_FAILED_TO_DOWNLOAD
        ])
    })

    it('should invalidate an image that is too large', async () => {
        const event = {
            _id: new ObjectId('68e9f1cc0e800a58ac87182e'),
            event: { imageUrl: 'http://valid.com/image.jpg' },
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }
        const imageBuffer = Buffer.from('large image'.repeat(1024 * 1024))

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])
        mockedUtils.downloadAsBuffer.mockResolvedValue(imageBuffer)
        mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')
        mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))

        await (imageValidationService as any).validateImages()

        expect(mockedDbService.bulkWrite).toHaveBeenCalledWith('events', expect.any(Array))
        const bulkOps = mockedDbService.bulkWrite.mock.calls[0][1]
        expect(bulkOps[0].updateOne.filter._id.toString()).toEqual(event._id.toString())
        expect(bulkOps[0].updateOne.update.$set.imageValidationStatus).toEqual(
            EVENT_IMAGE_VALIDATION_STATUS.INVALID
        )
        expect(bulkOps[0].updateOne.update.$addToSet.validationReasons.$each).toEqual([
            VALIDATION_REASON.IMAGE_SIZE_TOO_BIG
        ])
    })
})
