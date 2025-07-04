import { ObjectId } from 'mongodb'
import { MESSAGE_FORMAT, WEBSITES } from '../constants'

export enum EVENT_STATUS {
    PROCESSING = 'PROCESSING',
    READY = 'READY',
    ERROR = 'ERROR',
    DISABLED = 'DISABLED',
    BUILD = 'BUILD'
}

export interface IMappedEventRecord {
    _id: ObjectId
    event: IMappedEvent
    createdAt: number
    postedAt?: number
    error?: string
    status: EVENT_STATUS
    rating: number
}

export interface IMappedEvent {
    websiteBaseUrl: WEBSITES
    sourceEventId: string
    datePosted: string | null
    title: string
    startDate: string
    localStartDate?: string | null
    endDate: string | null
    category: string | string[] | null
    tags: string[] | null
    isTagsFromAi?: boolean
    venue: {
        title: string | null
        venueUrl: string | null
        city: string
        country: string
        address: string | null
        id: string | null
    } | null
    minAge: number | null
    lineup: string | IMappedLineupItem[] | null
    artists: IMappedArtist[]
    summary?: string | null
    description?: string | null
    eventUrl: string | null
    cost: string | number | IMappedCost | null
    onsale?: boolean | null
    ticketsUrl: string | null
    imageUrl: string | null
    language?: string | null
    isPromoted?: boolean

    messageBuild?: Record<MESSAGE_FORMAT, string>
}

export interface IMappedCost {
    currency: string
    fixed?: number | null
    min?: number | null
    max?: number | null
}

export interface IMappedLineupItem {
    name: string
    categories?: string[]
    url?: string
}

export interface IMappedArtist {
    id: string | null
    name: string
    artistUrl: string | null
    urlSafeName: string | null
    categories?: string[]
}
