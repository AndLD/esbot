export interface IApiResponse {
    events: IEvent[]
    meta: IMeta
}

export interface IEvent {
    access_method: null | string
    announce_date: string
    announcements: Record<string, unknown>
    conditional: boolean
    contingent: boolean
    created_at: string
    date_tbd: boolean
    datetime_local: string
    datetime_tbd: boolean
    datetime_utc: string
    description: string
    display_config: IDisplayConfig
    enddatetime_utc: string
    event_promotion: null | string
    game_number: number
    home_game_number: number
    id: number
    integrated: null | string
    is_open: boolean
    is_visible: boolean
    is_visible_override: string
    last_valid_datetime_local: string
    last_valid_datetime_utc: string
    links: any[]
    mobile_entry_enabled: boolean
    performers: IPerformer[]
    performer_order: IPerformerOrder[]
    playoffs: null | string
    popularity: number
    schedule_status: string
    score: number
    short_title: string
    stats: IStats
    status: string
    taxonomies: ITaxonomy[]
    tdc_pv_id: number
    tdc_pvo_id: number
    time_tbd: boolean
    title: string
    url: string
    venue: IVenue
    venue_config: IVenueConfig
    visible_at: string
    visible_until_utc: string
    open_domain_id: string
    open_id: string
    type: string
    general_admission: boolean
    relative_url: string
    is_hybrid: boolean
    show_static_map_images: boolean
    all_in_price_before_checkout: boolean
    all_in_price_on_event_page: boolean
    themes: any[]
    domain_information: any[]
}

interface IDisplayConfig {
    checkout_seat_numbers_required: boolean
    event_page_all_in_pricing_default: boolean
    global_all_in_pricing_default: boolean
    itemization_required: boolean
    listing_detail_all_in_pricing_default: boolean
    order_fee_required_in_aip: boolean
    primary_sale_taxes_required_in_aip: boolean
    secondary_sale_taxes_required_in_aip: boolean
    secondary_marketplace_banner_required: boolean
    above_face_value_banner_required: boolean
    secondary_marketplace_banner_emphasis_required: boolean
}

interface IPerformer {
    type: string
    name: string
    image: string
    id: number
    images: IPerformerImages
    divisions: null | string
    has_upcoming_events: boolean
    primary: boolean
    stats: IPerformerStats
    taxonomies: ITaxonomy[]
    image_attribution: string
    url: string
    score: number
    slug: string
    home_venue_id: null | number
    short_name: string
    num_upcoming_events: number
    colors: null | string
    image_license: string
    popularity: number
    location: null | string
    passes: any[]
    tracks: ITrack[]
    performer_header_style_type: string
    image_rights_message: string
    is_event: boolean
    relative_url: string
}

interface IPerformerImages {
    '1200x525': string
    '136x136': string
    banner: string
    block: string
    huge: string
    mongo: string
    square_mid: string
}

interface IPerformerStats {
    event_count: number
}

interface ITaxonomy {
    id: number
    name: string
    parent_id: null | number
    document_source?: IDocumentSource
    seo_event_type: string
    rank: number
}

interface IDocumentSource {
    source_type: string
    generation_type: string
}

interface ITrack {
    id: string
    performer_id: number
    artist: string
    name: string
    preview_url: string
    spotify_url: string
    album_art_url: string
}

interface IPerformerOrder {
    id: number
    ordinal: number
}

interface IStats {
    listing_count: number
    ticket_count: number
    average_price: number
    lowest_price_good_deals: null | number
    lowest_price: number
    highest_price: number
    visible_listing_count: number
    dq_bucket_counts: number[]
    median_price: number
    lowest_sg_base_price: number
    lowest_sg_base_price_good_deals: null | number
}

interface IVenue {
    id: number
    name: string
    name_v2: string
    postal_code: string
    timezone: string
    score: number
    popularity: number
    address: string
    country: string
    city: string
    state: string
    slug: string
    metro_code: number
    capacity: number
    links: any[]
    passes: IVenuePass[]
    extended_address: string
    access_method: null | string
    location: ILocation
    has_upcoming_events: boolean
    num_upcoming_events: number
    url: string
    sg_market_area: number
    display_location: string
    relative_url: string
}

interface IVenuePass {
    pass_type: string
    name: string
    url: string
    stats: IVenuePassStats
    image_rights_message: string
    relative_url: string
}

interface IVenuePassStats {
    event_count: number
}

interface ILocation {
    lat: number
    lon: number
}

interface IVenueConfig {
    map_config_id: null | number
    venue_id: number
    is_mapped: boolean
    data_path: null | string
    svg_key: null | string
    config_id: number
    event_type: string
    is_ga: boolean
    version: null | string
    map_config_key: null | string
    seat_selection_enabled: boolean
    document_source: IDocumentSource
    has_seatview: boolean
    is_zone_map: boolean
}

interface IMeta {
    total: number
    took: number
    page: number
    per_page: number
    geolocation: IGeolocation
}

interface IGeolocation {
    lat: number
    lon: number
    city: string
    state: string
    country: string
    postal_code: string
    display_name: string
    metro_code: string
    sg_market_area_id: string
    range: string
}
