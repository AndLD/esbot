import { db, dbService } from '../services/db'
import { getLogger } from '../utils/logger'
import dotenv from 'dotenv'

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}` })

const logger = getLogger('scripts/analyzeTimeDiscrepancies')

interface IDiscrepancyGroup {
    _id: {
        title: string
        date: string
    }
    uniqueStartDates: string[]
    count: number
}

async function runAnalysis() {
    logger.info('Connecting to database...')
    await dbService.init()

    logger.info('Starting analysis of startDate time discrepancies...')

    const pipeline = [
        // Filter for valid documents to avoid errors
        {
            $match: {
                'event.title': { $nin: [null, ''] },
                'event.startDate': { $nin: [null, ''] }
            }
        },
        // Group by normalized title and the DATE part of startDate
        {
            $group: {
                _id: {
                    title: { $toLower: '$event.title' },
                    date: { $substrCP: ['$event.startDate', 0, 10] }
                },
                // Collect all unique full startDate strings for each group
                uniqueStartDates: { $addToSet: '$event.startDate' },
                // Count the total events in each group
                count: { $sum: 1 }
            }
        },
        // Filter for groups that have more than one unique startDate, which indicates a time discrepancy
        {
            $match: {
                $expr: { $gt: [{ $size: '$uniqueStartDates' }, 1] }
            }
        },
        {
            $sort: {
                count: -1
            }
        }
    ]

    const results: IDiscrepancyGroup[] = await db
        .collection('events')
        .aggregate<IDiscrepancyGroup>(pipeline)
        .toArray()

    if (!results.length) {
        logger.info(
            'SUCCESS: No events found with the same title and date but different start times.'
        )
    } else {
        logger.warn(`Found ${results.length} groups of events with potential time discrepancies.`)
        logger.info('--------------------------------------------------')
        for (const group of results) {
            logger.info(`Title: ${group._id.title}`)
            logger.info(`Date: ${group._id.date}`)
            logger.info(`Event Count: ${group.count}`)
            logger.info(`Varying Start Times Found: [${group.uniqueStartDates.join(', ')}]`)
            logger.info('---')
        }
    }

    await dbService.close()
}

runAnalysis().catch((err) => {
    logger.error('An error occurred during the analysis:', err)
    process.exit(1)
})
