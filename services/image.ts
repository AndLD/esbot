import { getLogger } from '../utils/logger'
import { Utils } from '../utils/utils'
import fs from 'fs'

// import { loadEsm } from 'load-esm'
import { STATIC_DIR } from '../utils/constants'
// let fileType: typeof import('file-type')
// ;(async () => {
//     fileType = await loadEsm<typeof import('file-type')>('file-type')
// })()
import fileType from 'file-type'

const logger = getLogger('services/image')

function init() {
    if (!fs.existsSync(STATIC_DIR + '/images')) {
        fs.mkdirSync(STATIC_DIR + '/images', { recursive: true })
        logger.info('Created images directory at:', STATIC_DIR + '/images')
    }
}

async function saveImage(eventId: string, imageUrl: string): Promise<string | null> {
    if (!imageUrl) {
        logger.warn(`No image URL provided for event ${eventId}`)
        return null
    }

    try {
        const buffer = await Utils.downloadAsBuffer(imageUrl)
        if (!buffer) {
            logger.warn(`Failed to download image for event ${eventId} from URL: ${imageUrl}`)
            return null
        }

        const type = await imageService.getExtensionFromBuffer(buffer)
        const fileExtension = type || 'bin'

        const fileName = `${eventId}.${fileExtension}`
        const filePath = `${STATIC_DIR}/images/${fileName}`

        await Utils.writeFile(filePath, buffer)
        logger.debug(`Image saved as ${fileName}`)

        return fileName
    } catch (error) {
        logger.error(`Error saving image for event ${eventId}:`, error)
        return null
    }
}

async function getImageFilename(eventId: string): Promise<string | null> {
    try {
        const files = fs.readdirSync(STATIC_DIR + '/images')
        const found = files.find((file) => file.startsWith(`${eventId}.`))
        if (found) {
            logger.debug(`Image for event ${eventId} already exists: ${found}`)
            return found
        } else {
            logger.debug(`Image for event ${eventId} does not exist in static directory`)
            return null
        }
    } catch (error) {
        logger.error(`Error checking image existence for event ${eventId}:`, error)
        return null
    }
}

async function deleteImage(filename: string): Promise<void> {
    try {
        if (filename) {
            const filePath = `${STATIC_DIR}/images/${filename}`
            fs.unlinkSync(filePath)
            logger.debug(`Image deleted: ${filename}`)
        }
    } catch (error) {
        logger.error(`Error deleting image ${filename}:`, error)
    }
}

async function getExtensionFromBuffer(buffer: Buffer): Promise<string | null> {
    try {
        const type = await fileType.fromBuffer(buffer)
        return type?.ext || null
    } catch (error) {
        logger.error('Error determining file type from buffer:', error)
        return null
    }
}

export const imageService = {
    init,
    saveImage,
    getImageFilename,
    getExtensionFromBuffer,
    deleteImage
}
