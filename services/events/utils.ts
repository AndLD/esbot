import { aiQueueService } from '../ai/aiQueue'
import { telegramService } from '../telegram'
import { IMappedEventRecord, IMappedEventRecordBody } from '../../utils/interfaces/events'

function addEventsToAllQueues(eventRecords: (IMappedEventRecord | IMappedEventRecordBody)[]) {
    aiQueueService.addEventsToGenerateTagsQueue(eventRecords)
    telegramService.addEventsToQueue(eventRecords)
}

export const eventServiceUtils = {
    addEventsToAllQueues
}
