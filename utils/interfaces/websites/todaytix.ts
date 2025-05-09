export interface IApiResponse {
    code: number
    data: IApiResponseData
}

interface IApiResponseData {
    contentModelType: string
    name: string
    title: string
    tabDisplayName: string
    description: string | null
    linkUrl: string
    image: string | null
    shows: unknown[]
    products: unknown[] // Define if needed
    showOnlyRushLotteryPrice: boolean
    hideSort: boolean
    minPrice: number | null
    maxPrice: number | null
    minDiscountPercentage: number | null
    maxDiscountPercentage: number | null
    dateAvailability: string | null
    additionalFilters: any | null // Define if needed
    location: ILocation
    sortBy: string
    results: IResults
    updatedAt: string
    featuredMode: boolean
    backgroundMode: boolean
    algoliaQuery: any | null // Define if needed
    productsFilterOption: any | null // Define if needed
    useBackgroundImage: boolean
    additionalLinks: any | null // Define if needed
    categories: string[]
    subcategories: any | null // Define if needed
    entryId: string
    paidProducts: any | null // Define if needed
    areAccessProgramsActive: any | null // Define if needed
    hasPromotion: any | null // Define if needed
    promotionNames: any | null // Define if needed
    allowEitherPromotionOrDiscountFilters: any | null // Define if needed
    hideFromHeroList: any | null // Define if needed
    venues: any | null // Define if needed
}

interface ILocation {
    name: string
    cityLandingTitle: string
    discoverTitle: string
    insiderTitle: string
    insiderBlurb: string
    insiderButtonText: string
    venuesTitle: string
    venuesBlurb: string
    venuesButtonText: string
    id: number
    headerImage: IImage
    tileImage: IImage
    todayTixHomePage: any | null // Define if needed
    todayTixAppHome: any | null // Define if needed
    searchPage: any | null // Define if needed
    allShowsPage: any | null // Define if needed
    allShowsCategory: any | null // Define if needed
    whiteLabelHomePage: any | null // Define if needed
    wlNavBarLinks: any | null // Define if needed
    ttNavBarLinks: any | null // Define if needed
    contentModelType: string
    entryId: string
    updatedAt: string
}

interface IImage {
    title: string
    file: IFile
}

interface IFile {
    url: string
    details: IFileDetails
    fileName: string
    contentType: string
}

interface IFileDetails {
    size: number
    image: IImageDimensions
}

interface IImageDimensions {
    width: number
    height: number
}

interface IResults {
    shows: IEvent[]
    pagination: IPagination
    metadata: IMetadata | null
}

export interface IEvent {
    admissionType: string
    areLotteryTicketsAvailable: boolean
    areRegularTicketsAvailable: boolean
    areRushTicketsAvailable: boolean
    avgRating: number | null
    bookingEndDate: string
    bookingStartDate: string
    carouselMedia: any[] // Define if needed
    category: ICategory
    description: string
    displayName: string
    deliveryMethod: IDeliveryMethod
    endDate: string
    hasPromotion: boolean
    heroImageUrl: string
    heroSubtitle: string | null
    hideFromGoogle: boolean
    hideFromHeroList: boolean
    id: number
    instigator: string
    images: IImages
    isLotteryActive: boolean
    isRushActive: boolean
    isGa: boolean
    isPyos: boolean
    locationId: number
    locationSeoName: string
    lotteryBannerText: string | null
    lowPriceFaceValue: IPrice
    lowPriceForLotteryTickets: IPrice | null
    lowPriceForRegularTickets: IPrice | null
    lowPriceForRushTickets: IPrice | null
    marketableLocationIds: number[]
    maxDiscountPercentage: number
    maxTickets: number
    minTickets: number
    name: string
    onSaleDate: string
    netRevExcludingMediaSortPosition: number
    posterImageUrl: string
    productExperiment: any | null // Define if needed
    productType: string
    promotion: IPromotion | null
    ratingCount: number | null
    recentPdpViewsCount: number
    relatedShows: any[] // Define if needed
    retailerPubId: string
    rewards: any | null // Define if needed
    rushBannerText: string | null
    savingsMessage: string | null
    salesMessage: string
    shouldShowPromotionsOnCards: boolean
    showId: number
    showName: string
    filteredShowtimeMaps: IShowtime[]
    seatingChartUrl: string | null
    slug: string
    startDate: string
    subcategories: ICategory[]
    venue: string
    venueId: number | null
    venueEntryId: string
    venueUrl: string | null
    venueChartKey: string
    reviewSummary: any | null // Define if needed
}

interface ICategory {
    _type: string
    name: string
    id: number
    idx: number | null
    slug: string
}

interface IDeliveryMethod {
    _type: string
    name: string
    deliveryMethodEnum: string
    descriptionText: string | null
    id: number
    headlineText: string
}

interface IImages {
    productMedia: IProductMedia
    posterImageLandscape: any | null // Define if needed
    heroImage: IImage
    imagesAndVideos: IImageAndVideo[] | null
    posterImage: IImage
    posterImageSquare: IImage
}

interface IProductMedia {
    posterImageLandscape: any | null // Define if needed
    headerImage: IImage
    imagesAndVideos: IImageAndVideo[] | null
    posterImage: IImage
    posterImageSquare: IImage
    appHeroImage: IImage
    contentModelType: string
    entryId: string
    updatedAt: string
}

interface IImageAndVideo {
    altText: string
    media: IImage
    entryTitle: string
    contentModelType: string
    entryId: string
    updatedAt: string
}

interface IPrice {
    display: string
    currency: string
    displayRounded: string
    value: number
}

interface IPromotion {
    _type: string
    description: string
    voucherRestrictionsMessage: string | null
    id: number
    label: string
    title: string
    voucherCode: string | null
    platforms: string[]
}

interface IShowtime {
    endLocalDate: string | null
    lotteryTickets: any | null // Define if needed
    _type: string
    specialPerformanceInfo: any[] // Define if needed
    providerShowtimeId: string | null
    partTwoDatetime: string | null
    isTicketProtectionAvailable: boolean
    regularTickets: IRegularTickets
    numDaysOut: number
    localTime: string
    datetime: string
    rushTickets: any | null // Define if needed
    dayOfWeek: string
    datetimeEpoch: number
    endLocalTime: string | null
    id: number
    localDate: string
    partTwoDatetimeEpoch: number | null
    endDatetimeEpoch: number | null
    daypart: string
    endDatetime: string | null
    admissionType: string
}

interface IRegularTickets {
    minTickets: number
    discountForPDP: number
    pricePoints: number[]
    showtimeFeeText: string | null
    _type: string
    discount: number
    numAssignedSeatsAvailable: number
    availableUntilEpoch: number
    promotionId: number | null
    availableUntil: string
    promotionLabel: string | null
    discountAmountForPDP: number
    lowPriceFaceValue: IPrice
    availabilityLevel: string | null
    lowPrice: IPrice
    maxContiguousSeats: number
    hasPromotion: boolean
    savingsMessage: string | null
    lowPriceForShowtimeSelection: IPrice
    hasNoBookingFee: boolean
    maxTickets: number
    promotionPlatforms: string[] | null
    rewards: any | null // Define if needed
}

interface IPagination {
    limit: number
    offset: number
    total: number
}

interface IMetadata {
    aggregates: any | null // Define if needed
}
