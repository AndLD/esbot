import { parentPort, workerData } from 'worker_threads'
import { getLogger } from '../utils/logger'
import { IOcrService } from './ocr/interface'
import { googleVisionService } from './ocr/googleVision'

const logger = getLogger('services/imageOcr.worker')

async function runOcr(imageUrl: string, ocrService: IOcrService) {
    try {
        const text = await ocrService.recognize(imageUrl)
        parentPort?.postMessage({ text })
    } catch (error) {
        logger.error(`Worker: OCR failed for image ${imageUrl.slice(0, 100)}:`, error)
        if (error instanceof Error) {
            parentPort?.postMessage({ error: error.message })
        } else {
            parentPort?.postMessage({ error: 'An unknown error occurred' })
        }
    }
}

// Use Tesseract service
runOcr(workerData.imageUrl, googleVisionService)
