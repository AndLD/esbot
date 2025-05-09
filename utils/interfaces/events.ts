import { ObjectId } from 'mongodb'
import { WEBSITES } from '../constants'

export interface IMappedEventRecord {
    _id: ObjectId
    event: IMappedEvent
    createdAt: number
    postedAt?: number
    error?: string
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
    venue: {
        title: string | null
        venueUrl: string | null
        address: string | null
        id: string | null
    } | null
    minAge: number | null
    lineup: string | IMappedLineupItem[] | null
    artists: IMappedArtist[]
    summary?: string | null
    eventUrl: string | null
    cost: string | number | IMappedCost | null
    onsale?: boolean | null
    ticketsUrl: string | null
    imageUrl: string | null
    language?: string | null
    isPromoted?: boolean
}

export interface IMappedCost {
    currency: string
    fixed?: number | null
    min?: number | null
    max?: number | null
}

export interface IMappedLineupItem {
    name: string
    url?: string
}

export interface IMappedArtist {
    id: string | null
    name: string
    artistUrl: string | null
    urlSafeName: string | null
}
