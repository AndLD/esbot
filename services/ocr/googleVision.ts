import { ImageAnnotatorClient } from '@google-cloud/vision'
import { GoogleAuth } from 'google-auth-library'
import path from 'path'
import fs from 'fs'
import { getLogger } from '../../utils/logger'
import { IOcrService } from './interface'
import { imageOcrService } from '../imageOcr'
import { Utils } from '../../utils/utils'
import { GCP_SA_KEY_JSON_NAME } from '../../utils/constants'

const logger = getLogger('services/ocr/googleVision')

const MAX_CONSECUTIVE_FAILURES = 3
let consecutiveFailures = 0

function initializeVisionClient(): ImageAnnotatorClient {
    const keyFilename = path.resolve(process.cwd(), GCP_SA_KEY_JSON_NAME)

    if (fs.existsSync(keyFilename)) {
        try {
            logger.info(`Initializing Google Vision client using key file: ${keyFilename}`)
            const keyFileContent = fs.readFileSync(keyFilename, 'utf-8')
            const credentials = JSON.parse(keyFileContent)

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
        return new ImageAnnotatorClient()
    }
}

const visionClient = initializeVisionClient()

async function recognize(imageUrl: string): Promise<string | null> {
    logger.info(`GoogleVision: Starting OCR for image via API`)

    const request: any = { image: {} }
    if (imageUrl.startsWith('data:image')) {
        const base64Data = imageUrl.split(',')[1]
        request.image.content = base64Data
    } else {
        request.image.source = { imageUri: imageUrl }
    }

    const ocrTask = async (): Promise<string | null> => {
        try {
            const [result] = await visionClient.textDetection(request)
            // On a successful API call that may find no text, reset the failure counter.
            consecutiveFailures = 0

            const detections = result.textAnnotations
            if (!detections || detections.length === 0 || !detections[0].description) {
                logger.info(`GoogleVision: No text found in image.`)
                return null
            }

            const fullText = detections[0].description
            return fullText.replace(/\n/g, ' ').trim()
        } catch (error: any) {
            // Specific handling for fatal billing/quota errors
            const msg = (error.message || '').toLowerCase()
            if (
                error.code === 403 &&
                (msg.includes('billing') || msg.includes('payment') || msg.includes('quota'))
            ) {
                logger.error(
                    'GoogleVision: Fatal billing/quota error received. Stopping OCR service.',
                    error
                )
                imageOcrService.stop()
            }
            // Re-throw the error to be handled by the retry utility
            throw error
        }
    }

    try {
        const result = await Utils.retry(ocrTask, {
            attempts: 3,
            logger,
            logPrefix: 'GoogleVision OCR',
            waitTime: [2000, 5000], // Wait between 2 and 5 seconds
            errorMatches: [
                'RESOURCE_EXHAUSTED', // Code 429
                'INTERNAL', // Code 500
                'UNAVAILABLE', // Code 503
                'DEADLINE_EXCEEDED' // Code 504
            ],
            errorIdentifier: undefined
        })

        if (result === null) {
            // This is a valid case where no text is found, not an error.
            logger.info(`GoogleVision: OCR finished, no text found.`)
            return null
        }

        if (result) {
            logger.info(`GoogleVision: OCR finished for image via API.`)
            return result
        }

        throw new Error('GoogleVision: OCR failed with unknown error.')
    } catch (error) {
        // This block now only catches actual retry failures.
        consecutiveFailures++
        if (consecutiveFailures > 1) {
            logger.error(
                `GoogleVision: All attempts failed. Consecutive failures: ${consecutiveFailures}`,
                error
            )
        }

        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            logger.error(
                `GoogleVision: Reached max consecutive failures (${MAX_CONSECUTIVE_FAILURES}). Stopping OCR service.`
            )
            imageOcrService.stop()
        }

        // Re-throw the error to ensure the caller knows the operation failed.
        throw error
    }
}

export const googleVisionService: IOcrService = {
    recognize
}
