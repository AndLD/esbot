interface ILocalizedText {
    'en-AU': string | null
    'en-NZ': string | null
    'en-US': string | null
    'en-GB': string | null
    'sv-SE': string | null
    'ja-JP': string | null
    'fr-FR': string | null
    'de-DE': string | null
}

interface IExternalPartner {
    externalPartnerId: number
    externalTicketingId: string
    label: string | null
}

interface IRelatedMedia {
    mediaTypeId: number
    mediaId: number
    width: number
    height: number
    fileName: string
}

interface IAddress {
    country: string
    countryCode: string
    stateProvince: string
    city: string
    street: string
    street2: string | null
    street3: string | null
    postalCode: string
}

interface IGeo {
    latitude: number
    longitude: number
}

interface IVenue {
    venueId: number
    venueTitle: string
    venueTitleLocalized: ILocalizedText
    venueUrl: string
    venueSlug: string
    address: IAddress
    geo: IGeo
    numValidEvents: number
    media: IRelatedMedia[]
    keywords: string[]
    keywordsLocalized: ILocalizedText
    timeZone: string
    waitingRoomTime: number
    safetyIcons: string[]
    safetyIconUrl: string | null
    safetyModalEnabled: boolean
    veritixVenueMappings: string[]
    publishStatus: string
    siteIds: number[]
    displaySiteIds: number[]
    venueType: string | null
    createdOn: string | null
    modifiedOn: string | null
}

export interface IPerformer {
    performerId: number
    performerTitle: string
    performerTitleLocalized: ILocalizedText
    performerSlug: string
    performerURL: string
    keywords: string[]
    keywordsLocalized: ILocalizedText
    performerTier: string | null
    genres: string | null
    numValidEvents: number
    externalPartners: IExternalPartner[]
    categories: {
        categoryType: string
        categoryId: number
        categoryName: string
    }[]
    categoriesFull: {
        majorCategoryId: number
        majorCategoryName: string
        minorCategoryId: number
        minorCategoryName: string
    }[]
    media: IRelatedMedia[]
    bioLocalized: ILocalizedText
    featured: boolean
    portalListIds: string[]
    country: string | null
    modifiedOn: string
    publishStatus: string
}

export interface IEvent {
    id: string
    eventId: number
    queueItId: string | null
    publishStatus: number
    edpStatusPrivate: boolean
    announceDatetimeUtc: string
    announceDateTimeLocal: string
    announceDateTimeZone: string
    eventDatetimeTbd: boolean
    eventDatetimeUtc: string
    eventDatetimeLocal: string
    eventDatetimeDateOnly: string | null
    eventStartDatetimeUtc: string
    eventEndDatetimeLocal: string | null
    eventEndDatetimeUtc: string | null
    eventExpirationDatetimeUtc: string | null
    eventExpirationDatetimeLocal: string | null
    presaleDateTimeUTC: string | null
    onsaleDateTimeUtc: string
    onsaleDateTimeLocal: string
    onsaleDateTimeZone: string
    createdDateTimeUTC: string
    modifiedDateTimeUTC: string
    eventTimezone: string
    eventTimezoneAbbr: string
    eventDateOnly: string | null
    eventTitle: string
    eventTitleLocalized: ILocalizedText
    eventTitleRaw: string
    tourName: string | null
    tourNameLocalized: string | null
    tourNameRaw: string | null
    headlinersText: string
    headlinersTextLocalized: ILocalizedText
    supportingText: string | null
    supportingTextLocalized: ILocalizedText
    tourTitle: string | null
    tourTitleLocalized: string | null
    eventSlug: string
    eventURL: string
    eventGenre: string
    minorCategories: number[]
    siteIds: number[]
    eventTier: string | null
    performerTier: string | null
    venueTier: string | null
    majorCategory: string
    axsTicketed: boolean
    axsMarketplaceEvent: boolean
    hasAmexOffer: boolean
    keywords: string[]
    keywordsLocalized: ILocalizedText
    externalPartners: IExternalPartner[]
    externalPartnerTicketing: Record<string, string[]>
    ticketingStatusId: number
    ticketingStatusText: string
    livestreamEnabled: boolean
    description: string | null
    relatedMedia: IRelatedMedia[]
    venue: IVenue
    performers: IPerformer[]
    performerIds: string[]
    headliners: IPerformer[]
    supportingActs: IPerformer[]
    veritix: string[]
    hideEventTime: string | null
    seriesIds: string[]
    sponsoredSeriesIds: string[]
    featuredSeriesIds: string[]
    featured: boolean
    portalListIds: string[]
    urlSlug: string
    additionalDates: string[]
    doorDatetimeUtc: string | null
    doorDatetime: string | null
    doorDatetimeZone: string | null
    amexPromotions: string[]
}

export interface IApiResponse {
    events: {
        matches?: IEvent[]
        additionalMatches: string | null
        total: number
        additionalTotal: number
    }
}
