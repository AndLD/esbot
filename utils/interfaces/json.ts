import { WEBSITES } from '../constants'

export interface IJsonData {
    websites: Record<WEBSITES, IWebsiteDetails>
}

export interface IWebsiteDetails {
    lastDatePicked: string
    enabled: boolean
    maxEventsPerSession: number
    cookies?: string
    headers?: Record<string, string>
}
