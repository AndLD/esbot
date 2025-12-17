import OpenAI from 'openai'
import { getLogger, getTraceId } from '../../utils/logger'

const logger = getLogger('services/aiQueue')

let client: OpenAI | null = null

async function init() {
    const traceId = getTraceId()
    try {
        if (!client) {
            const apiKey = process.env.OPENAI_API_KEY

            if (!apiKey) {
                throw new Error('API key for ChatGPT is missing')
            }

            client = new OpenAI({
                apiKey
            })

            logger.info('ChatGPT service successfully initialized')
        }
    } catch (error) {
        logger.error(`Failed to initialize ChatGPT: ${(error as any).message}`)
        throw error
    }
}

function getClient() {
    return client
}

export const aiService = {
    init,
    getClient
}
