import { IGenerateTagsQueueRecord } from '../utils/interfaces/ai'
import { IMappedEventRecord } from '../utils/interfaces/events'

async function addAiQueueRecordsToBatch(
    generateTagsQueueRecords: IGenerateTagsQueueRecord[]
): Promise<Record<string, IMappedEventRecord['aiTagsBatchId']>> {
    // Get current active batch. If it exist, check it's available space.
    // If generateTagsQueueRecords size is bigger, then split generateTagsQueueRecords into bulk taking into account available space to add of current active batch,
    // then create new batches for the rest for the rest
    // new created batches should get correct status: only one batch can be active at the moment, if batches are filled, they should get READY_TO_SEND status

    return {}
}

export const aiBatchesService = {
    addAiQueueRecordsToBatch
}
