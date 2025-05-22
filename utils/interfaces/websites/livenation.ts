export interface IApiResponse {
    data: {
        getEvents: IEvent[]
    }
}

export interface IEvent {
    created_on: string
    discovery_id: string
    event_date: string
    event_date_timestamp_utc: string | null
    event_end_date: string | null
    event_end_date_timestamp_utc: string | null
    event_end_time: string | null
    event_status_code: string
    event_time: string | null
    event_timezone: string
    images: IImage[]
    links: ILink[] | null
    artists: IArtist[] | null
    name: string
    presales: IPresale[]
    sales_start_date_time: string
    similar_event_count: number
    slug: string
    source: string
    tm_id: string
    type: string
    upsell: IUpsell[]
    url: string
    venue: IVenue
}

interface IImage {
    fallback: boolean
    image_url: string
}

interface ILink {
    link: string
    platform: string
}

interface IPresale {
    end_date_time: string
    is_ln_promoted: boolean
    name: string
    start_date_time: string
}

interface IUpsell {
    classification_id: string
    name: string
    type: string
    url: string
}

interface IVenue {
    is_livenation_owned: boolean
    location: ILocation
    name: string
    url?: string
    tm_id: string
}

interface ILocation {
    country: string
    city: string
    state: string
    address: string
}

export interface IFacetsApiResponse {
    schema: string
    meta: IMeta
    eventId: string
    facets: IFacet[]
    _links: ILinks
}

interface IMeta {
    type: string
    modified: string
    expires: string
}

interface IFacet {
    offers: string[]
    count: number
    totalPriceRange: IPriceRange[]
}

interface IPriceRange {
    currency: string
    min: number
    max: number
}

interface ILinks {
    self: IFacetsLink[]
    event: IFacetsLink[]
    offer: ITemplatedLink[]
}

interface IFacetsLink {
    href: string
}

interface ITemplatedLink extends IFacetsLink {
    templated: boolean
}

interface IArtist {
    name: string
    images: IImage[]
    tm_id: string
    slug: string
    ln_id: string
    genre: string
}
