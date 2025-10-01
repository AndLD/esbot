import { ImageAnnotatorClient } from '@google-cloud/vision'
import { GoogleAuth } from 'google-auth-library'
import path from 'path'
import fs from 'fs'
import { getLogger } from '../../utils/logger'
import { IOcrService } from './interface'

const logger = getLogger('services/ocr/googleVision')

/**
 * Google Cloud Vision API Service for OCR.
 *
 * This service authenticates with Google Cloud using a service account key file.
 *
 * 1. (Recommended) Place `service-account.json` in the project root directory.
 *    The service will automatically load the credentials from this file.
 *
 * 2. (Fallback) If `service-account.json` is not found, the service will fall back
 *    to using Application Default Credentials (ADC), which typically relies on the
 *    `GOOGLE_APPLICATION_CREDENTIALS` environment variable.
 */

function initializeVisionClient(): ImageAnnotatorClient {
    const keyFilename = path.resolve(process.cwd(), 'service-account.json')

    if (fs.existsSync(keyFilename)) {
        try {
            logger.info(`Initializing Google Vision client using key file: ${keyFilename}`)
            // Manually read and parse the key file to avoid deprecated internal methods.
            const keyFileContent = fs.readFileSync(keyFilename, 'utf-8')
            const credentials = JSON.parse(keyFileContent)

            // Initialize GoogleAuth with the parsed credentials. This is the correct,
            // non-deprecated way that provides the right object type.
            const auth = new GoogleAuth({
                credentials,
                scopes: ['https://www.googleapis.com/auth/cloud-vision']
            })

            return new ImageAnnotatorClient({ auth })
        } catch (error: any) {
            logger.error(`Failed to initialize GoogleAuth from key file at ${keyFilename}.`, error)
            throw new Error(`Failed to initialize Google Vision client from file: ${error.message}`)
        }
    } else {
        logger.warn(
            `Key file not found at ${keyFilename}. Falling back to Application Default Credentials.`
        )
        // This will use the GOOGLE_APPLICATION_CREDENTIALS env var if set.
        return new ImageAnnotatorClient()
    }
}

const visionClient = initializeVisionClient()

async function recognize(imageUrl: string): Promise<string> {
    logger.info(`GoogleVision: Starting OCR for image via API`)

    try {
        const request: any = { image: {} }

        if (imageUrl.startsWith('data:image')) {
            // Handle base64 encoded data URLs
            const base64Data = imageUrl.split(',')[1]
            request.image.content = base64Data
        } else {
            // Handle remote image URLs
            request.image.source = { imageUri: imageUrl }
        }

        const [result] = await visionClient.textDetection(request)
        const detections = result.textAnnotations

        if (!detections || detections.length === 0 || !detections[0].description) {
            logger.info(`GoogleVision: No text found in image.`)
            return ''
        }

        // The first annotation is the full detected text block.
        const fullText = detections[0].description
        const text = fullText.replace(/\n/g, ' ').trim()

        logger.info(`GoogleVision: OCR finished for image via API.`)
        return text
    } catch (error) {
        logger.error('Error calling Google Cloud Vision API:', error)
        throw new Error('Failed to process image with Google Cloud Vision API')
    }
}

export const googleVisionService: IOcrService = {
    recognize
}
