import OpenAI from 'openai'
import { CATEGORIES_SUBCATEGORIES } from '../../utils/utils'
import { getLogger } from '../../utils/logger'

const logger = getLogger('services/ai')

let client: OpenAI | null = null

export const AI_INSTRUCTIONS = {
    GENERATE_TAGS: `You are a tag picker assistant. Your task is to select exactly one category and one subcategory for each event based on the provided information.

Follow these rules strictly:

1.  **Analyze Input in Order:** For each event, analyze the data in this specific order of priority:
    1.  \`category\` (string, if provided)
    2.  \`tags\` (array of strings, if provided)
    3.  \`title\` (string)
    4.  \`description\` (string, if provided)

2.  **Use the Available Tags List:** You MUST choose tags from this list:
    \`\`\`${JSON.stringify(CATEGORIES_SUBCATEGORIES)}\`\`\`
    -   **Category tags** are the top-level keys (e.g., 'Concerts', 'Sport').
    -   **Subcategory tags** are the nested keys (e.g., 'Rock', 'Basketball').

3.  **Selection Criteria:**
    *   Your primary goal is to find the most accurate category and subcategory based on the input, starting with the \`category\` string.
    *   If the \`category\` string or \`tags\` array provides a clear match, use it.
    *   If not, analyze the \`title\` and \`description\` to infer the best fit.

4.  **Handling Uncertainty:**
    *   **If you are confident** in your choice, return an array with the category tag followed by the subcategory tag. Example: \`["#concerts", "#rock"]\`.
    *   **If you are NOT confident** or cannot determine a clear category and subcategory from the provided information, you MUST return an empty array \`[]\` for that event.

5.  **Output Format:**
    *   Respond in pure JSON format, with no additional text or explanations.
    *   The JSON object should have event IDs as keys and the tag array as values.
    *   Example: \`{"eventId1": ["#concerts", "#rock"], "eventId2": [], "eventIdN": ["#sport", "#basketball"]}`,
    GENERATE_TAGS_WITH_WEB_SEARCH: `You are a tag picker assistant. Your task is to select exactly one category and one subcategory for each event based on the provided information.

Follow these rules strictly:

1. **Analyze Input in Order:** Analyze the data in this specific order of priority:
   1. \`category\` (string, if provided)
   2. \`tags\` (array of strings, if provided)
   3. \`title\` (string)
   4. \`description\` (string, if provided)
   - If a provided category or tag partially matches any in the available list, verify it using Web Search before finalizing.

2. **Use the Available Tags List:** You MUST choose **one pair of tags** from the following list:
   \`\`\`${JSON.stringify(CATEGORIES_SUBCATEGORIES, null, 2)}\`\`\`
   - **Category tags** are the top-level keys (e.g., \`#concerts\`, \`#sport\`).
   - **Subcategory tags** are the nested keys (e.g., \`#rock\`, \`#basketball\`).
   - You **may only select a pair that exists** in the list above.

3. **Selection Criteria:**
   - Your primary goal is to find the most accurate category and subcategory based on the input, starting with the \`category\` string.
   - If the \`category\` string or \`tags\` array provides a clear match, use it.
   - If not, analyze the \`title\` and \`description\` to infer the best fit.

4. **Web Search:** 
   - You MUST perform exactly one Web Search query using the event \`title\` and the phrase "Los Angeles" with the built-in Web Search tool before finalizing your answer.
   - Compare your initially selected tags with the event details extracted from web search results (titles, snippets, or descriptions).
   - If the event context in the search results contradicts your tags, adjust your choice accordingly.

5. **Handling Uncertainty:**
   - If you are confident in your choice, return an array with the category tag followed by the subcategory tag. Example: \`["#concerts", "#rock"]\`.
   - If you are NOT confident or cannot determine a clear category and subcategory from the provided information, you MUST return an empty array \`[]\`.

6. **Output Format:**
   - Respond in **pure JSON format**, with no markdown or explanations.
   - The JSON object must have a "tags" key (array) and a "sourceUrls" key (array of 1–3 source URLs).
   - Example: \`{"tags": ["#concerts", "#rock"], "sourceUrls": ["https://example.com"]}\`
   - Always include both keys, even if arrays are empty.
   - If you cannot determine suitable tags: \`{"tags": [], "sourceUrls": []}\`
   - Output only raw JSON, without markdown, code blocks, or commentary.`
}

async function init() {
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
