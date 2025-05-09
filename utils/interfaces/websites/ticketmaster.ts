export interface IApiResponse {
    _embedded?: {
        events: IEvent[]
    }
    _links: {
        first: ILink
        self: ILink
        next: ILink
        last: ILink
    }
    page: {
        size: number
        totalElements: number
        totalPages: number
        number: number
    }
}

export interface IEvent {
    name: string
    type: string
    id: string
    test: boolean
    url?: string
    locale: string
    images: IImage[]
    sales: {
        public: {
            startDateTime: string
            startTBD: boolean
            startTBA: boolean
            endDateTime: string
        }
    }
    dates: {
        start: IDateItem
        end?: IDateItem
        timezone: string
        status: {
            code: 'onsale' | 'offsale'
        }
        spanMultipleDays: boolean
    }
    classifications?: IClassification[]
    promoter: IPromoter
    promoters: IPromoter[]
    priceRanges: IPriceRange[]
    products: IProduct[]
    seatmap: {
        staticUrl: string
        id: string
    }
    accessibility: {
        ticketLimit: number
        id: string
    }
    ticketLimit: {
        info: string
        id: string
    }
    ageRestrictions: {
        legalAgeEnforced: boolean
        id: string
    }
    ticketing: {
        safeTix: {
            enabled: boolean
        }
        allInclusivePricing: {
            enabled: boolean
        }
        id: string
    }
    _links: {
        self: ILink
        attractions: ILink[]
        venues: ILink[]
    }
    _embedded: {
        venues?: IVenue[]
        attractions: IAttraction[]
    }
}

interface IDateItem {
    localDate: string
    localTime: string
    dateTime: string
    dateTBD: boolean
    dateTBA: boolean
    timeTBA: boolean
    noSpecificTime: boolean
}

interface IImage {
    ratio: string
    url: string
    width: number
    height: number
    fallback: boolean
}

interface IClassification {
    primary: boolean
    segment: ILevel
    genre: ILevel
    subGenre: ILevel
    type: ILevel
    subType: ILevel
    family: boolean
}

interface ILevel {
    id: string
    name: string
    levelType: string
}

interface IPromoter {
    id: string
    name: string
    description: string
}

interface IPriceRange {
    type: string
    currency: string
    min?: number
    max?: number
}

interface IProduct {
    name: string
    id: string
    url: string
    type: string
    classifications: IClassification[]
}

interface IVenue {
    name: string
    type: string
    id: string
    test: boolean
    url: string
    locale: string
    images: IImage[]
    postalCode: string
    timezone: string
    city: {
        name: string
    }
    state: {
        name: string
        stateCode: string
    }
    country: {
        name: string
        countryCode: string
    }
    address: {
        line1: string
    }
    location: {
        longitude: string
        latitude: string
    }
    markets: {
        name: string
        id: string
    }[]
    dmas: {
        id: number
    }[]
    boxOfficeInfo: {
        phoneNumberDetail: string
        openHoursDetail: string
        acceptedPaymentDetail: string
        willCallDetail: string
    }
    parkingDetail: string
    accessibleSeatingDetail: string
    generalInfo: {
        generalRule: string
        childRule: string
    }
    upcomingEvents: {
        archtics: number
        ticketmaster: number
        _total: number
        _filtered: number
    }
    _links: {
        self: ILink
    }
}

interface IAttraction {
    name: string
    type: string
    id: string
    test: boolean
    url: string
    locale: string
    externalLinks: {
        twitter: IExternalLink[]
        facebook: IExternalLink[]
        wiki: IExternalLink[]
        instagram: IExternalLink[]
        homepage: IExternalLink[]
    }
    images: IImage[]
    classifications: IClassification[]
    upcomingEvents: {
        tmr: number
        ticketmaster: number
        _total: number
        _filtered: number
    }
    _links: {
        self: ILink
    }
    aliases?: string[]
}

interface IExternalLink {
    url: string
}

interface ILink {
    href: string
}

interface IOfferCharge {
    reason: string
    type: string
    amount: number
}

interface IAlternateId {
    provider: string
    id: string
}

interface IDeliveryCost {
    currencyCode: string | null
    amount: number | null
}

interface IDelivery {
    methodId: string
    type: string
    expectedDeliveryDate: string
    expectedShipByDate: string
    deliveryCost: IDeliveryCost
    default: boolean | null
}

interface IOfferLinks {
    self: { href: string }[]
    event: { href: string }[]
}

interface IOfferMeta {
    type: string
    modified: string
    expires: string
}

interface IOfferItem {
    schema: string
    meta: IOfferMeta
    offerId: string
    rank: number
    online: boolean
    protected: boolean
    rollup: boolean
    inventoryType: string
    offerType: string
    listingId: string
    listingVersionId: string
    currency: string
    listPrice: number
    faceValue: number
    totalPrice: number
    noChargesPrice: number
    charges: IOfferCharge[]
    sellableQuantities: number[]
    section: string
    row: string
    seatFrom: string
    seatTo: string
    alternateIds: IAlternateId[]
    sellerNotes: string
    ticketTypeId: string
    inHandDate: string
    deliveries: IDelivery[]
    inHand: boolean
    _links: IOfferLinks
}

interface IOfferEmbedded {
    item: IOfferItem[]
}

interface IOfferResponseLinks {
    self: { href: string }[]
    event: { href: string }[]
}

interface IOfferResponseMeta {
    modified: string
    expires: string
}

export interface IOfferResponse {
    schema: string
    meta: IOfferResponseMeta
    _links: IOfferResponseLinks
    _embedded: IOfferEmbedded
}
