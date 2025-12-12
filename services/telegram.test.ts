import { telegramService } from './telegram'
import { eventsService } from './events'
import { Utils } from '../utils/utils'
import { Telegraf, TelegramError } from 'telegraf'
import { IMessageQueueRecord, ITelegramBotRecord } from '../utils/interfaces/telegram'

// Mock constants
jest.mock('../utils/constants', () => ({
    ...jest.requireActual('../utils/constants'),
    TELEGRAM_CHANNEL_ID: 'test-channel-id'
}))

// Mock the entire eventsService
jest.mock('./events', () => ({
    eventsService: {
        setEventPostedAt: jest.fn().mockResolvedValue(undefined),
        setEventError: jest.fn().mockResolvedValue(undefined)
    }
}))

// Mock the Utils module
jest.mock('../utils/utils', () => ({
    Utils: {
        chunkArray: jest.fn((arr, size) => {
            const chunks = []
            for (let i = 0; i < arr.length; i += size) {
                chunks.push(arr.slice(i, i + size))
            }
            return chunks
        }),
        sleep: jest.fn().mockResolvedValue(undefined),
        convertMappedEventToTelegramMessage: jest.fn((record) => record.message),
        downloadAsBuffer: jest.fn().mockResolvedValue('fake-buffer')
    }
}))

// Mock Telegraf
jest.mock('telegraf', () => {
    const mTelegraf = {
        telegram: {
            sendMediaGroup: jest.fn(),
            sendMessage: jest.fn()
        },
        launch: jest.fn(),
        stop: jest.fn(),
        on: jest.fn()
    }
    return {
        Telegraf: jest.fn(() => mTelegraf),
        TelegramError: class TelegramError extends Error {
            response: any
            constructor(response: any) {
                super(response.description)
                this.response = response
            }
        }
    }
})

const mockedEventsService = eventsService as jest.Mocked<typeof eventsService>
const mockedUtils = Utils as jest.Mocked<typeof Utils>
const mockedTelegraf = Telegraf as jest.MockedClass<typeof Telegraf>

describe('telegramService', () => {
    let bot: Telegraf
    let mockSendMediaGroup: jest.Mock
    let mockSendMessage: jest.Mock

    afterEach(() => {
        jest.restoreAllMocks()
    })

    beforeEach(() => {
        bot = new (Telegraf as any)('test-token')

        // Get a direct reference to the mocks and clear them before each test
        mockSendMediaGroup = bot.telegram.sendMediaGroup as jest.Mock
        mockSendMessage = bot.telegram.sendMessage as jest.Mock
        mockSendMediaGroup.mockClear()
        mockSendMessage.mockClear()

        // Manually clear the sleep mock to prevent call count contamination
        const mockedUtils = Utils as jest.Mocked<typeof Utils>
        mockedUtils.sleep.mockClear()

        // Clear state before each test
        for (const key in telegramService.__private__.botRecords) {
            delete telegramService.__private__.botRecords[key]
        }
        telegramService.__private__.messagesQueue.clear()
        telegramService.__private__.recentlyPostedMessages.clear()
    })

    describe('_processQueue', () => {
        it('should process messages in parallel using multiple available bots', async () => {
            // 1. Setup
            const postMessagesBulkSpy = jest
                .spyOn(telegramService, 'postMessagesBulk')
                .mockResolvedValue(undefined)

            // Setup bots
            const bot1 = new (Telegraf as any)('token1')
            const bot2 = new (Telegraf as any)('token2')
            telegramService.__private__.botRecords['bot1'] = {
                bot: bot1,
                queuedMessages: 0,
                locked: false,
                retryAfter: 0
            } as any
            telegramService.__private__.botRecords['bot2'] = {
                bot: bot2,
                queuedMessages: 0,
                locked: false,
                retryAfter: 0
            } as any

            // Setup message queue
            const messageCount = 40
            const messages = Array.from({ length: messageCount }, (_, i) => ({
                _id: `${i + 1}`,
                message: { text: `msg${i + 1}`, imageUrl: `url${i + 1}` },
                mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: `${i + 1}` }
            })) as any[]
            messages.forEach((msg) => telegramService.__private__.messagesQueue.set(msg._id, msg))
            expect(telegramService.__private__.messagesQueue.size).toBe(40)

            // 2. Execute
            await telegramService.__private__._processQueue()

            // 3. Assert
            expect(postMessagesBulkSpy).toHaveBeenCalledTimes(2)

            // Check calls and state for bot1
            expect(postMessagesBulkSpy).toHaveBeenCalledWith('bot1', expect.any(Array))
            expect(telegramService.__private__.botRecords['bot1'].queuedMessages).toBe(20)

            // Check calls and state for bot2
            expect(postMessagesBulkSpy).toHaveBeenCalledWith('bot2', expect.any(Array))
            expect(telegramService.__private__.botRecords['bot2'].queuedMessages).toBe(20)

            // Check that the main queue is now empty
            expect(telegramService.__private__.messagesQueue.size).toBe(0)
        })

        it('should apply a random jitter before unlocking the bot', async () => {
            // 1. Setup
            const postMessagesBulkSpy = jest
                .spyOn(telegramService, 'postMessagesBulk')
                .mockResolvedValue(undefined)
            const sleepSpy = jest.spyOn(Utils, 'sleep').mockResolvedValue(undefined)

            // Setup one bot and one message
            telegramService.__private__.botRecords['bot1'] = {
                bot: new (Telegraf as any)('token1'),
                queuedMessages: 0,
                locked: false,
                retryAfter: 0,
                lastMessageProcessedAt: Date.now()
            } as any
            telegramService.__private__.messagesQueue.set('1', { _id: '1' } as any)

            // 2. Execute
            await telegramService.__private__._processQueue()

            // The postMessagesBulk promise resolves instantly, and its .finally() is scheduled.
            // We wait for the next tick in the event loop to allow the finally block to execute.
            await new Promise((resolve) => setImmediate(resolve))

            // 3. Assert
            // The jitter sleep should have been called inside the .finally() block.
            expect(sleepSpy).toHaveBeenCalled()
            expect(sleepSpy).toHaveBeenCalledWith(expect.any(Number))
        })
    })

    describe('watchdog', () => {
        it('should reset a stalled bot', async () => {
            // 1. Setup
            const STALLED_TIMEOUT = 20 * 60 * 1000 // 20 minutes
            const botId = 'stalled-bot'
            telegramService.__private__.botRecords[botId] = {
                bot: new (Telegraf as any)('token'),
                queuedMessages: 10,
                locked: false,
                retryAfter: 0,
                lastMessageProcessedAt: Date.now() - STALLED_TIMEOUT - 1
            } as any

            // 2. Execute
            await telegramService.__private__._processQueue()

            // 3. Assert
            expect(telegramService.__private__.botRecords[botId].queuedMessages).toBe(0)
        })

        it('should not reset a non-stalled bot', async () => {
            // 1. Setup
            const botId = 'non-stalled-bot'
            telegramService.__private__.botRecords[botId] = {
                bot: new (Telegraf as any)('token'),
                queuedMessages: 10,
                locked: false,
                retryAfter: 0,
                lastMessageProcessedAt: Date.now()
            } as any

            // 2. Execute
            await telegramService.__private__._processQueue()

            // 3. Assert
            expect(telegramService.__private__.botRecords[botId].queuedMessages).toBe(10)
        })

        it('should not reset a locked bot', async () => {
            // 1. Setup
            const STALLED_TIMEOUT = 20 * 60 * 1000 // 20 minutes
            const botId = 'locked-bot'
            telegramService.__private__.botRecords[botId] = {
                bot: new (Telegraf as any)('token'),
                queuedMessages: 10,
                locked: true,
                retryAfter: 0,
                lastMessageProcessedAt: Date.now() - STALLED_TIMEOUT - 1
            } as any

            // 2. Execute
            await telegramService.__private__._processQueue()

            // 3. Assert
            expect(telegramService.__private__.botRecords[botId].queuedMessages).toBe(10)
        })

        it('should update lastMessageProcessedAt on unlock', async () => {
            // 1. Setup
            const postMessagesBulkSpy = jest
                .spyOn(telegramService, 'postMessagesBulk')
                .mockResolvedValue(undefined)
            const botId = 'test-bot'
            const initialTimestamp = Date.now() - 10000

            telegramService.__private__.botRecords[botId] = {
                bot: new (Telegraf as any)('token'),
                queuedMessages: 0,
                locked: false,
                retryAfter: 0,
                lastMessageProcessedAt: initialTimestamp
            } as any
            telegramService.__private__.messagesQueue.set('1', { _id: '1' } as any)

            // 2. Execute
            await telegramService.__private__._processQueue()

            // The postMessagesBulk promise resolves instantly, and its .finally() is scheduled.
            // We wait for the next tick in the event loop to allow the finally block to execute.
            await new Promise((resolve) => setImmediate(resolve))

            // 3. Assert
            expect(
                telegramService.__private__.botRecords[botId].lastMessageProcessedAt
            ).toBeGreaterThan(initialTimestamp)
        })
    })

    describe('postMessagesBulk', () => {
        it('should correctly handle retries and decrement queue counter on rate-limit error', async () => {
            // 1. Setup
            const botId = 'test-bot'
            const messages: IMessageQueueRecord[] = [
                {
                    _id: '1',
                    message: { text: 'msg1', imageUrl: 'url1' },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: '1' }
                } as any,
                {
                    _id: '2',
                    message: { text: 'msg2', imageUrl: 'url2' },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: '2' }
                } as any,
                {
                    _id: '3',
                    message: { text: 'msg3', imageUrl: 'url3' },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: '3' }
                } as any
            ]

            // Mock bot records and decrement function
            const decrementSpy = jest.spyOn(
                telegramService.__private__,
                '_decrementBotQueuedMessages'
            )
            telegramService.__private__.botRecords[botId] = {
                bot: bot,
                queuedMessages: messages.length,
                locked: true,
                retryAfter: 0
            } as ITelegramBotRecord

            const telegramError = new TelegramError({
                error_code: 429,
                description: 'Too Many Requests',
                parameters: { retry_after: 1 }
            })

            // Mock postMediaGroup: success, fail with 429, then success for retries
            mockSendMediaGroup
            mockSendMediaGroup
                .mockResolvedValueOnce(true) // msg1 succeeds
                .mockRejectedValueOnce(telegramError) // msg2 fails
                .mockResolvedValueOnce(true) // msg2 succeeds on retry
                .mockResolvedValueOnce(true) // msg3 succeeds on retry

            // 2. Execute
            await telegramService.postMessagesBulk(botId, messages)

            // 3. Assert
            // Check that postMediaGroup was called correctly
            expect(mockSendMediaGroup).toHaveBeenCalledTimes(4)
            expect(mockSendMediaGroup).toHaveBeenNthCalledWith(1, 'test-channel-id', [
                {
                    caption: 'msg1',
                    parse_mode: 'Markdown',
                    type: 'photo',
                    media: { source: 'fake-buffer' }
                }
            ])
            expect(mockSendMediaGroup).toHaveBeenNthCalledWith(2, 'test-channel-id', [
                {
                    caption: 'msg2',
                    parse_mode: 'Markdown',
                    type: 'photo',
                    media: { source: 'fake-buffer' }
                }
            ])
            expect(mockSendMediaGroup).toHaveBeenNthCalledWith(3, 'test-channel-id', [
                {
                    caption: 'msg2',
                    parse_mode: 'Markdown',
                    type: 'photo',
                    media: { source: 'fake-buffer' }
                }
            ])
            expect(mockSendMediaGroup).toHaveBeenNthCalledWith(4, 'test-channel-id', [
                {
                    caption: 'msg3',
                    parse_mode: 'Markdown',
                    type: 'photo',
                    media: { source: 'fake-buffer' }
                }
            ])

            // Check sleep was called for the retry
            expect(Utils.sleep).toHaveBeenCalledWith(1000) // retry_after: 1

            // Crucially, check that the counter was decremented exactly 3 times
            expect(decrementSpy).toHaveBeenCalledTimes(3)
            expect(decrementSpy).toHaveBeenCalledWith(botId)
        })

        it('should correctly handle "message caption is too long" errors', async () => {
            // 1. Setup
            const botId = 'test-bot'
            const messages: IMessageQueueRecord[] = [
                {
                    _id: '1',
                    message: { text: 'msg1', imageUrl: 'url1' },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: '1' }
                } as any,
                {
                    _id: '2',
                    message: { text: 'msg2-long', imageUrl: 'url2' },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: '2' }
                } as any,
                {
                    _id: '3',
                    message: { text: 'msg3', imageUrl: 'url3' },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: '3' }
                } as any
            ]

            const decrementSpy = jest.spyOn(
                telegramService.__private__,
                '_decrementBotQueuedMessages'
            )
            // Spy on the increment function to ensure it's called
            const incrementSpy = jest.spyOn(
                telegramService.__private__,
                '_incrementBotQueuedMessages'
            )

            telegramService.__private__.botRecords[botId] = {
                bot: bot,
                queuedMessages: messages.length, // Starts at 3
                locked: true,
                retryAfter: 0
            } as ITelegramBotRecord

            const captionTooLongError = new TelegramError({
                error_code: 400,
                description: 'Bad Request: message caption is too long'
            })

            mockSendMediaGroup
            mockSendMessage

            // Mock a sequence where the second message fails and is split
            mockSendMediaGroup
                .mockResolvedValueOnce(true) // msg1 succeeds
                .mockRejectedValueOnce(captionTooLongError) // msg2 fails
                .mockResolvedValueOnce(true) // msg2-image only succeeds on retry
                .mockResolvedValueOnce(true) // msg3 succeeds on retry

            // The text part of the split message will be sent with sendMessage
            mockSendMessage.mockResolvedValueOnce(true) // msg2-text only succeeds on retry

            // 2. Execute
            await telegramService.postMessagesBulk(botId, messages)

            // 3. Assert
            // We started with 3 messages, but one was split, so we expect 4 successful sends.
            expect(incrementSpy).toHaveBeenCalledTimes(1)
            expect(decrementSpy).toHaveBeenCalledTimes(4)
        })

        it('should correctly process multiple chunks of messages', async () => {
            // 1. Setup
            const botId = 'test-bot'
            const messageCount = 25 // This will create two chunks (20 and 5)
            const messages: IMessageQueueRecord[] = Array.from(
                { length: messageCount },
                (_, i) => ({
                    _id: `${i + 1}`,
                    message: { text: `msg${i + 1}`, imageUrl: `url${i + 1}` },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: `${i + 1}` }
                })
            ) as any[]

            const decrementSpy = jest.spyOn(
                telegramService.__private__,
                '_decrementBotQueuedMessages'
            )

            telegramService.__private__.botRecords[botId] = {
                bot: bot,
                queuedMessages: messages.length,
                locked: true,
                retryAfter: 0
            } as ITelegramBotRecord

            mockSendMediaGroup.mockResolvedValue(true) // All messages succeed

            // 2. Execute
            await telegramService.postMessagesBulk(botId, messages)

            // 3. Assert
            // Ensure all messages were sent and the counter was decremented for each
            expect(mockSendMediaGroup).toHaveBeenCalledTimes(messageCount)
            expect(decrementSpy).toHaveBeenCalledTimes(messageCount)

            // Ensure we waited between chunks
            // 25 calls for post-message delay + 1 call for inter-chunk delay + 1 call for final unlock delay
            expect(Utils.sleep).toHaveBeenCalledTimes(messageCount + 2)
        })

        it('should handle a mix of all error types across multiple chunks', async () => {
            // This is a complex integration test to ensure all error-handling mechanisms work together.

            // 1. Setup
            const botId = 'test-bot'
            const messageCount = 22 // Creates two chunks (20 and 2)
            const messages: IMessageQueueRecord[] = Array.from(
                { length: messageCount },
                (_, i) => ({
                    _id: `${i + 1}`,
                    message: { text: `msg${i + 1}`, imageUrl: `url${i + 1}` },
                    mappedEvent: { websiteBaseUrl: 'test.com', sourceEventId: `${i + 1}` }
                })
            ) as any[]

            const decrementSpy = jest.spyOn(
                telegramService.__private__,
                '_decrementBotQueuedMessages'
            )
            const incrementSpy = jest.spyOn(
                telegramService.__private__,
                '_incrementBotQueuedMessages'
            )

            telegramService.__private__.botRecords[botId] = {
                bot: bot,
                queuedMessages: messages.length,
                locked: true,
                retryAfter: 0
            } as ITelegramBotRecord

            // --- Error and Mock Setup ---
            const validationError = new TelegramError({
                error_code: 400,
                description: 'Bad Request: PHOTO_INVALID_DIMENSIONS'
            })
            const captionTooLongError = new TelegramError({
                error_code: 400,
                description: 'Bad Request: message caption is too long'
            })
            const rateLimitError = new TelegramError({
                error_code: 429,
                description: 'Too Many Requests',
                parameters: { retry_after: 1 }
            })
            const genericError = new Error('A generic, non-retriable error')

            mockSendMediaGroup
            mockSendMessage

            // --- Mock Execution Sequence ---
            // We will chain failures and successes to test the retry logic for each error type.
            mockSendMediaGroup
                // msg1: Success
                .mockResolvedValueOnce(true)
                // msg2: Fails with validation error, will be retried without image
                .mockRejectedValueOnce(validationError)
                .mockResolvedValueOnce(true) // msg2 retry (no image) succeeds
                // msg3: Fails with caption too long, will be split and retried
                .mockRejectedValueOnce(captionTooLongError)
                .mockResolvedValueOnce(true) // msg3 retry (image only) succeeds
                // msg4: Fails with rate limit, will be retried
                .mockRejectedValueOnce(rateLimitError)
                .mockResolvedValueOnce(true) // msg4 retry succeeds
                // msg5: Fails with generic error, will not be retried
                .mockRejectedValueOnce(genericError)
                // All subsequent messages (msg6 to msg22) will succeed
                .mockResolvedValue(true)

            // The text part of the split message (msg3) will use sendMessage
            mockSendMessage.mockResolvedValueOnce(true)

            // 2. Execute
            await telegramService.postMessagesBulk(botId, messages)

            // 3. Assert
            // Initial messages: 22
            // One message is split: +1
            // Total successful sends should be 23 (22 initial + 1 split part - 1 for the generic error that is not retried but still decremented)
            // Let's trace decrements:
            // msg1: success (1)
            // msg2: fail->retry->success (2)
            // msg3: fail->split->retry. This triggers a recursive call. The original call does not decrement for msg3.
            //    - In recursion: msg3(img) success (3), msg3(txt) success (4)
            // msg4: fail->rate-limit->retry. Triggers another recursion.
            //    - In 2nd recursion: msg4 success (5)
            // msg5: fail->generic error. No retry, but finally block runs. (6)
            // msg6-22: success (17 more) = 23 total
            // This is getting too complex to trace manually. The key assertions are:
            // 1. The increment function was called once for the split.
            // 2. The final number of decrements matches the number of successful + permanently failed messages.

            // The caption-too-long error should trigger an increment.
            expect(incrementSpy).toHaveBeenCalledTimes(1)

            // Initial (22) + Split (1) = 23 messages to be processed.
            // All should be accounted for with a decrement.
            expect(decrementSpy).toHaveBeenCalledTimes(23)
        })
    })
})
