export interface IApiResponse {
    events: IEvent[]
    sortType: number
    page: number
    remaining: number
    total: number
    venues: IVenue[]
}

export interface IEvent {
    categoryId: number
    imageUrl: string
    priceClass: number
    eventId: number
    name: string
    url: string
    dayOfWeek: string
    formattedTime: string
    formattedDateWithoutYear: string
    isTbd: boolean
    isDateConfirmed: boolean
    isTimeConfirmed: boolean
    eventState: number
    venueId: number
    venueName: string
    formattedVenueLocation: string
    hasActiveListings: boolean
    isFavorite: boolean
    aggregateFavorites: number
    isParkingEvent: boolean
    isRefetchedGlobalEvent: boolean
    isUnderHundred: boolean
}

interface IVenue {
    // Add properties here if venue details are provided in the response
}
