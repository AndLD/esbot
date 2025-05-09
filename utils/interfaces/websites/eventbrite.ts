export interface IApiResponse {
    articles: Record<string, unknown>
    current_user_id: string | null
    profile_search: Record<string, unknown>
    article_search: Record<string, unknown>
    profiles: Record<string, unknown>
    events: IEvents
    is_staff: boolean
    suggested_categories: ISuggestedCategory[]
    search_id: string
    es: unknown[]
    event_search: IEventSearch
}

interface IEvents {
    pagination: IPagination
    results: IEvent[]
    aggs: Record<string, unknown>
    promoted_results: unknown[]
}

interface IPagination {
    object_count: number
    page_count: number
    page_number: number
    page_size: number
    continuation: string
}

export interface IEvent {
    image?: IImage
    image_large?: IImage
    saves: ISaves
    event_sales_status: IEventSalesStatus
    timezone: string
    id: string
    tickets_url: string
    urgency_signals: IUrgencySignals
    tickets_by: string
    primary_organizer_id: string
    dedup: IDedup
    num_children: number
    debug_info: Record<string, unknown>
    parent_url: string | null
    hide_end_date: boolean
    start_date: string
    end_time: string
    _type: string
    public_collections: IPublicCollections
    ticket_availability: ITicketAvailability
    end_date: string
    tags: ITag[]
    eventbrite_event_id: string
    start_time: string
    primary_venue: IPrimaryVenue
    primary_organizer: IPrimaryOrganizer
    full_description: string | null
    image_id: string
    is_protected_event: boolean
    is_cancelled: boolean | null
    primary_venue_id: string
    checkout_flow: string
    series_id: string | null
    name: string
    language: string
    url: string
    hide_start_date: boolean
    summary: string
    is_online_event: boolean
    eid: string
    promoted_listing_metadata?: IPromotedListingMetadata
    published: string
    is_series?: boolean
}

interface IPromotedListingMetadata {
    ad_id: string
    is_promoted_event: boolean
    placement_id: string
    campaign_id: string
    experiments: unknown[]
    index_in_results: number
}

interface IImage {
    edge_color_set: boolean
    edge_color: string
    url: string
    id: string
    crop_mask: unknown | null
    aspect_ratio: string
    focal_point: IFocalPoint | null
    original: IOriginalImage
}

interface IFocalPoint {
    x: number
    y: number
}

export interface IOriginalImage {
    url: string
    width: number
    height: number
}

interface ISaves {
    saved_by_you: boolean
}

interface IEventSalesStatus {
    start_sales_date: IDateTime
    end_sales_date: IDateTime
    default_message: string | null
    sales_status: string
    currency: string
    message_code: string | null
    message: string | null
    message_type: string | null
}

interface IDateTime {
    timezone: string
    local: string
    utc: string
}

interface IUrgencySignals {
    messages: string[]
    categories: unknown[]
}

interface IDedup {
    count: number
    hash: string
}

interface IPublicCollections {
    creator_collections: ICreatorCollections
}

interface ICreatorCollections {
    object_count: number
    collections: unknown[]
}

interface ITicketAvailability {
    maximum_ticket_price: IPrice
    minimum_ticket_price: IPrice
    is_free: boolean
    has_bogo_tickets: boolean
    has_available_tickets: boolean
    is_sold_out: boolean
}

interface IPrice {
    currency: string
    major_value: string
    value: number
    display: string
}

interface ITag {
    prefix: string
    tag: string
    display_name: string
    localized?: {
        display_name: string
    }
    _type?: string
}

interface IPrimaryVenue {
    _type: string
    name: string
    venue_profile_id: string | null
    address: IAddress
    venue_profile_url: string
    id: string
}

interface IAddress {
    city: string
    country: string
    region: string
    longitude: string
    localized_address_display: string
    postal_code: string
    address_1: string
    address_2: string
    latitude: string
    localized_multi_line_address_display: string[]
    localized_area_display: string
}

interface IPrimaryOrganizer {
    _type: string
    num_upcoming_events: number | null
    name: string
    profile_type: string
    num_followers: number
    url: string
    twitter: string
    summary: string
    num_saves: number | null
    image_id: string
    followed_by_you: boolean
    facebook: string
    num_collections: number | null
    id: string
    website_url: string
    num_following: number | null
}

interface ISuggestedCategory {
    type: string
    name: string
    id: string
}

interface IEventSearch {
    dates: string
    currencies: string[]
    places: string[]
    dedup: boolean
    page_size: number
    date_range: IDateRange
    online_events_only: boolean
    page: number
}

interface IDateRange {
    to: string
    from: string
}
