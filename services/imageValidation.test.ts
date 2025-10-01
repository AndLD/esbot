import { imageValidationService } from './imageValidation'
import { dbService } from './db'
import { eventsService } from './events'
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
import { imageOcrService } from './imageOcr'

jest.mock('./db', () => ({
    dbService: {
        getDocsByFilter: jest.fn()
    }
}))
jest.mock('./events')
jest.mock('./websites/utils')
jest.mock('../utils/utils')
jest.mock('image-size')
jest.mock('./image')

const mockedDbService = dbService as jest.Mocked<typeof dbService>
const mockedEventsService = eventsService as jest.Mocked<typeof eventsService>
const mockedWebsiteServiceUtils = websiteServiceUtils as jest.Mocked<typeof websiteServiceUtils>
const mockedUtils = Utils as jest.Mocked<typeof Utils>
const mockedImageSize = imageSize as jest.MockedFunction<typeof imageSize>
const mockedImageService = imageService as jest.Mocked<typeof imageService>

describe('imageValidationService', () => {
    beforeEach(() => {
        jest.clearAllMocks()
        mockedUtils.sleep.mockResolvedValue(undefined)
    })

    it('should validate a valid image', async () => {
        const event = {
            _id: new ObjectId(),
            event: { imageUrl: 'http://valid.com/image.jpg' },
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }
        const imageBuffer = Buffer.alloc(11 * 1024)

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])
        mockedUtils.downloadAsBuffer.mockResolvedValue(imageBuffer)
        mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')
        mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))

        await (imageValidationService as any).validateImages()

        expect(mockedEventsService.updateEventById).toHaveBeenCalledWith(event._id, {
            $set: { imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.READY },
            $addToSet: { validationReasons: { $each: [] } }
        })
        expect(mockedWebsiteServiceUtils.addEventsToAllQueues).toHaveBeenCalledWith([event])
    })

    it('should invalidate an event without an image URL', async () => {
        const event = {
            _id: new ObjectId(),
            event: { imageUrl: null },
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])

        await (imageValidationService as any).validateImages()

        expect(mockedEventsService.updateEventById).toHaveBeenCalledWith(event._id, {
            $set: {
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED
            },
            $addToSet: {
                validationReasons: {
                    $each: [VALIDATION_REASON.EVENT_WITHOUT_IMAGE_URL]
                }
            }
        })
        expect(mockedWebsiteServiceUtils.addEventsToAllQueues).toHaveBeenCalledWith([event])
    })

    it('should invalidate an image that fails to download', async () => {
        const event = {
            _id: new ObjectId(),
            event: { imageUrl: 'http://invalid.com/image.jpg' },
            imageOcrStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])
        mockedUtils.downloadAsBuffer.mockResolvedValue(null)

        await (imageValidationService as any).validateImages()

        expect(mockedEventsService.updateEventById).toHaveBeenCalledWith(event._id, {
            $set: {
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED
            },
            $addToSet: {
                validationReasons: {
                    $each: [VALIDATION_REASON.IMAGE_FAILED_TO_DOWNLOAD]
                }
            }
        })
    })

    it('should invalidate an image that is too large', async () => {
        const event = {
            _id: new ObjectId(),
            event: { imageUrl: 'http://valid.com/image.jpg' },
            imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.PENDING
        }
        const imageBuffer = Buffer.from('large image'.repeat(1024 * 1024))

        mockedDbService.getDocsByFilter.mockResolvedValueOnce([event])
        mockedUtils.downloadAsBuffer.mockResolvedValue(imageBuffer)
        mockedImageService.getExtensionFromBuffer.mockResolvedValue('jpg')
        mockedImageSize.mockImplementation(() => ({ width: 500, height: 500, type: 'jpg' }))

        await (imageValidationService as any).validateImages()

        expect(mockedEventsService.updateEventById).toHaveBeenCalledWith(event._id, {
            $set: {
                imageValidationStatus: EVENT_IMAGE_VALIDATION_STATUS.INVALID,
                imageOcrStatus: EVENT_IMAGE_OCR_STATUS.SKIPPED
            },
            $addToSet: {
                validationReasons: {
                    $each: [VALIDATION_REASON.IMAGE_SIZE_TOO_BIG]
                }
            }
        })
    })
})
