export interface IEventListing {
    id: string
    listingDate: string
    event: IEvent
    __typename: string
}

export interface IEvent {
    id: string
    dateCreated: string
    datePosted: string
    dateUpdated: string
    date: string
    startTime: string
    endTime: string
    title: string
    genres: IGenre[]
    lineup: string
    minimumAge: number
    contentUrl: string
    flyerFront: string
    cost: string
    isTicketed: boolean
    interestedCount: number
    isSaved: boolean
    isInterested: boolean
    queueItEnabled: boolean
    newEventForm: boolean
    images: IImage[]
    pick: IPick
    venue: IVenue
    promoters: IPromoter[]
    artists: IArtist[]
    tickets: ITicket[]
    __typename: string
}

interface IGenre {
    name: string
}

export interface IImage {
    id: string
    filename: string
    alt: string
    type: string
    crop: string
    __typename: string
}

export interface IPick {
    id: string
    blurb: string
    __typename: string
}

export interface IVenue {
    id: string
    name: string
    contentUrl: string | null
    address: string | null
    live: boolean
    __typename: string
}

export interface IPromoter {
    id: string
    __typename: string
}

export interface IArtist {
    id: string
    name: string
    urlSafeName: string
    __typename: string
}

export interface ITicket {
    visible: boolean
    currency: {
        symbol: string
    }
    priceRetail: number
    validType: string
    onSaleFrom: string
    onSaleUntil: string
    __typename: string
}
