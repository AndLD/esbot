export interface IRequestParams {
    count: number
    cursor?: string
    lat: number
    lng: number
    dates: {
        from: string
        to: string
        tz: string
    }
}

export interface IImage {
    url: string | null
}

export interface IArtist {
    about: string | null
    artist_id: string
    image: IImage
    is_headliner: boolean
    name: string
}

export interface ISummaryLineup {
    top_artists: IArtist[]
    total_artists: number
    total_free_texts: number
}

export interface IBillingPromoter {
    id: string
    image: IImage
    name: string
    perm_name: string
    profile_active: boolean
}

export interface IDates {
    announcement_date: string
    event_end_date: string
    event_start_date: string
    is_multi_days_event: boolean
    pre_sale_start_date: string | null
    sale_end_date: string
    sale_start_date: string
    timezone: string
}

export interface ITagType {
    name: string
    title: string
    value: string
}

export interface IImages {
    landscape: string
    portrait: string
    square: string
}

export interface ISocialLinks {
    event_share: string
    post_competition_referral: string
    post_purchase_extras_available_referral: string
    post_purchase_referral: string
    post_reminder_referral: string
    post_waitinglist_referral: string
}

export interface IPreview {
    preview_url: string
    redirect_url: string
    title: string
    type: string
}

export interface IPrice {
    amount: number | null
    amount_from: number | null
    currency: string
    mbway_enabled: boolean
    sales_tax: number | null
}

export interface ILocation {
    accuracy: number
    lat: number
    lng: number
    place: string
}

export interface ICity {
    country_code: string
    country_id: string
    country_name: string
    id: string
    location: ILocation
    name: string
}

export interface IAccessibility {
    url: string | null
}

export interface IVenue {
    accessibility: IAccessibility
    address: string
    city: ICity
    doors_close_date: string | null
    doors_open_date: string
    highlights: any[]
    id: string
    image: IImage | null
    location: ILocation
    name: string
    perm_name: string
    profile_active: boolean
    space_name: string | null
}

export interface IAbout {
    description: string
    highlights: IHighlight[]
}

export interface IHighlight {
    external_link: string | null
    subtitle: string | null
    title: string
    type: string
}

export interface IEvent {
    summary_lineup: ISummaryLineup
    faqs: any[]
    offers_extras: boolean
    has_multiple_ticket_types: boolean
    date_unix: number
    presented_by: string
    id: string
    shopping_cart_enabled: boolean
    seating: string | null
    public_refund_policy: IPublicRefundPolicy | null
    perm_name: string
    billing_promoter: IBillingPromoter
    tty_to_extras: any[]
    dates: IDates
    seats_io_event_id: string | null
    name: string
    acquisition_type: string
    tags_types: ITagType[]
    images: IImages
    attendance_type: string
    status: string
    event_tag: string | null
    impression_id: string
    max_tickets: number
    social_links: ISocialLinks
    unicorn: boolean
    is_fully_locked: boolean
    is_hidden_event: boolean
    is_ticket_available_at_door: boolean
    seats_io_public_key: string | null
    new: boolean
    score: number
    previews: IPreview[]
    streaming_options: string | null
    announcement_date_unix: number
    price?: IPrice
    properties: string[]
    venues: IVenue[]
    marketeers: IMarketeer[]
    about: IAbout
    secondary_status: string | null
}

export interface IPublicRefundPolicy {
    hours: number
    type: string
}

export interface IMarketeer {
    fb_pixel_id: string | null
    ga_tracking_id: string | null
    google_ads_conversion_id: string | null
    google_ads_purchase_conversion_label: string | null
    id: number
    name: string
    privacy_policy_link: string
    show_opt_in_form: boolean
    show_web_opt_in_form: boolean
    tiktok_pixel_id: string | null
    twitter_checkout_initiated_pixel_id: string | null
    twitter_pixel_id: string | null
    twitter_purchase_pixel_id: string | null
}

export interface ITag {
    subtitle: string | null
    title: string
    value: string
}

export interface ISection {
    section_type: string
    subtitle: string | null
    tags: ITag[]
    title: string | null
    action: string | null
    events: IEvent[]
    image: string | null
    key: string | null
    load_more: string | null
    section_hash: string | null
    suggestion_name: string | null
    suggestion_type: string | null
}

export interface IEventsResponse {
    next_page_cursor: string
    sections: ISection[]
}

interface ILineupItem {
    time: string | null
    title: string
    type: 'section_header' | 'artist'
    artist_id?: string
    following?: any
    image?: {
        url: string
    }
    name?: string
    performing_time?: string | null
    perm_name?: string
    slug?: string
}

export interface ILineupResponse {
    lineup: ILineupItem[]
}
