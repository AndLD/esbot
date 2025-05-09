export interface IApiResponse {
    page: number
    total: number
    numberOfPages: number
    items: IEvent[]
    i18n: I18n
}

export interface IEvent {
    id: number
    localDate: string
    utcDate: string
    name: string
    venue: IVenue
    minPrice: number
    maxPrice: number
    avgPrice: number
    medianPrice: number
    minAipPrice: number
    maxAipPrice: number
    showAip: boolean
    listingCount: number
    ticketCount: number
    categoryId: number
    subCategoryId: number
    dateTbd: boolean
    timeTbd: boolean
    ifNecessary: boolean
    organicUrl: string
    webPath: string
    onsaleDate: string
    presale1Date?: string
    distance: number
    hidden: boolean
    exclusiveWsUserId: number
    primaryIntegrated: boolean
    similarProductionCount: number
    staticMapUrl: string
    performers: IPerformer[]
    localPrices: ILocalPrice | null // Adjust type if more details are available
}

interface ILocalPrice {
    minPrice: number
    maxPrice: number
    avgPrice: number
    medianPrice: number
}

interface IVenue {
    id: number
    name: string
    address1: string
    address2: string
    city: string
    state: string
    postalCode: string
    phone: string
    countryCode: string
    regionId: number
    parkingVenueId: number
    capacity: number
    timezone: string
    latitude: number
    longitude: number
    productionCount: number
    webPath: string
    exclusiveWsUserId: number
    revenueRank: number
}

interface IPerformer {
    id: number
    name: string
    category: ICategory
    master: boolean
    organicUrl: string
    parkingId: number
    webPath: string
    revenueRank: number
    allTimeRevenueRank: number
    exclusiveWsUserId: number
    priority: number
    urlName: string
    productionCount: number
    nickname?: string
}

interface ICategory {
    id: number
    name: string
    organicUrl: string
    subCategories: ISubCategory[]
}

interface ISubCategory {
    id: number
    name: string
    organicUrl: string
}

interface I18n {
    from: string
    to: string
    rate: number
    applyCurrencyConversion: boolean
}

export interface IPerformerResourcesApiResponse {
    page: number
    total: number
    numberOfPages: number
    items: IPerformerResources[]
}

interface IPerformerResources {
    id: number
    type: string
    images: IImage[]
    relatedResources: IRelatedResource[]
}

interface IImage {
    dataModelName: string
    path: string
    size?: string
}

interface IRelatedResource {
    id: number
    type: string
    images: IImage[]
}
