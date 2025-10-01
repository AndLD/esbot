import axios from 'axios'
import { getLogger } from '../../utils/logger'
import { IOcrService } from './interface'

const logger = getLogger('services/ocr/paddleocr')

const PADDLE_OCR_API_URL = 'http://127.0.0.1:8000/ocr'

async function recognize(imageUrl: string): Promise<string | null> {
    logger.info(`PaddleOCR: Starting OCR for image via API`)

    try {
        const response = await axios.post(PADDLE_OCR_API_URL, {
            image_url: imageUrl
        })

        const lines: string[] = response.data

        if (!lines || lines.length === 0) {
            return null
        }

        const text = lines.join('\n')

        logger.info(`PaddleOCR: OCR finished for image via API`)
        return text
    } catch (error) {
        logger.error('Error calling PaddleOCR API:', error)
        throw new Error('Failed to process image with PaddleOCR API')
    }
}

export const paddleocrService: IOcrService = {
    recognize
}
