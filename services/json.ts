import fs from 'fs'
import {
    DATE_TYPE,
    DEFAULT_MAX_EVENTS_PER_SESSION,
    jsonFilePath,
    STATIC_DIR,
    WEBSITES,
    WEBSITES_API
} from '../utils/constants'
import { IJsonData, IWebsiteDetails } from '../utils/interfaces/json'
import { Utils } from '../utils/utils'

function getData() {
    return JSON.parse(fs.readFileSync(jsonFilePath).toString()) as IJsonData
}

function saveData(data: IJsonData) {
    fs.writeFileSync(jsonFilePath, JSON.stringify(data))
}

function _getInitialData() {
    const now = new Date()
    const initialAnnouncedDate = new Date(now)
    initialAnnouncedDate.setFullYear(initialAnnouncedDate.getFullYear() - 1)

    return {
        websites: Object.values(WEBSITES).reduce<Record<string, IWebsiteDetails>>((prev, curr) => {
            prev[curr] = {
                lastDatePicked:
                    WEBSITES_API[curr].dateType === DATE_TYPE.ANNOUNCED_DATE
                        ? initialAnnouncedDate.toISOString()
                        : now.toISOString(),
                enabled: false,
                maxEventsPerSession: WEBSITES_API[curr].defaultMaxEventsPerSession
            }
            return prev
        }, {})
    }
}

function _verifyIntegrityAndFix() {
    const data = jsonService.getData()
    if (!data.websites) {
        jsonService.init()
        return
    }

    const validateWebsiteDetails = (baseUrl: string, websiteDetails: IWebsiteDetails) => {
        return (
            Object.values(WEBSITES).includes(baseUrl as any) &&
            websiteDetails.lastDatePicked &&
            'enabled' in websiteDetails &&
            typeof websiteDetails.enabled === 'boolean' &&
            typeof websiteDetails.maxEventsPerSession === 'number'
        )
    }

    const correctWebsiteDetailsPresentedFor = Object.entries(data.websites)
        .filter((websiteEntry) => validateWebsiteDetails(...websiteEntry))
        .map((websiteEntry) => websiteEntry[0])

    if (correctWebsiteDetailsPresentedFor.length === Object.values(WEBSITES).length) {
        return
    }

    const now = new Date()
    const initialAnnouncedDate = new Date(now)
    initialAnnouncedDate.setFullYear(initialAnnouncedDate.getFullYear() - 3)

    for (const baseUrl of Object.values(WEBSITES)) {
        if (!correctWebsiteDetailsPresentedFor.includes(baseUrl)) {
            delete data.websites[baseUrl]
            data.websites[baseUrl] = {
                lastDatePicked:
                    WEBSITES_API[baseUrl].dateType === DATE_TYPE.ANNOUNCED_DATE
                        ? initialAnnouncedDate.toISOString()
                        : now.toISOString(),
                enabled: false,
                maxEventsPerSession: DEFAULT_MAX_EVENTS_PER_SESSION
            }
        }
    }

    saveData(data)
}

function init() {
    if (!fs.existsSync(jsonFilePath)) {
        saveData(_getInitialData())
    } else {
        _verifyIntegrityAndFix()
    }
}

function getWebsiteDetails(baseUrl: WEBSITES) {
    const data = jsonService.getData()
    return data.websites[baseUrl]
}

function setWebsiteDetails(baseUrl: WEBSITES, websiteDetails: Partial<IWebsiteDetails>) {
    const data = jsonService.getData()
    data.websites[baseUrl] = { ...data.websites[baseUrl], ...websiteDetails }
    saveData(data)
}

function setLastDatePickedForWebsite(baseUrl: WEBSITES, date: string) {
    const data = jsonService.getData()
    data.websites[baseUrl].lastDatePicked = date
    saveData(data)
}

function getMockedResponse(baseUrl: WEBSITES) {
    const path =
        STATIC_DIR + `/mock_${Utils.getEnumKeyByValue(WEBSITES, baseUrl)?.toLowerCase()}.json`

    return fs.existsSync(path) ? JSON.parse(fs.readFileSync(path).toString()) : []
}

function setWebsiteEnabled(baseUrl: WEBSITES, enabled: boolean) {
    jsonService.setWebsiteDetails(baseUrl, { enabled })
}

export const jsonService = {
    init,
    getData,
    saveData,
    getWebsiteDetails,
    setWebsiteDetails,
    setLastDatePickedForWebsite,
    getMockedResponse,
    setWebsiteEnabled
}
