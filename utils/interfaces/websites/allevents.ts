export interface IApiResponse {
    message: string
    error: number
    request: IRequestDetails
    search_result: IEvent[]
    global_suggestions: IEvent[]
    page: number
    rows: number
    filters: IFilters
}

interface IRequestDetails {
    query: string | null
    timestamp: number
}

export interface IEvent {
    event_id: string
    eventname: string
    thumb_url: string
    thumb_url_large: string
    banner_url: string
    start_time: string
    end_time: string
    start_time_display: string
    location: string
    venue: IVenueDetails
    label: string
    featured: string
    event_url: string
    share_url: string
    object_type: string
    end_url: string
    distance: number
    ticket: ITicketDetails
    tickets: ITicketDetails
    recurring_event_details: IRecurringEventDetails
    display_day: string
    display_month: string
    display_end_day: string | null
    interested_count: string | number
    custom_params: ICustomParams | ICustomParams[]
    app_display_time: string
    display_time_label: string
    categories?: string[]
    tags?: string[]
}

interface IVenueDetails {
    street: string
    city: string
    state: string
    country: string
    latitude: string
    longitude: string
    full_address: string
}

interface ITicketDetails {
    has_tickets: boolean
    ticket_url?: string
    ticket_currency?: string
    min_ticket_price?: string
    max_ticket_price?: string
}

interface IRecurringEventDetails {
    has_slots: boolean
    ignore_date?: number
}

interface ICustomParams {
    has_slots?: boolean
    ignore_date?: number
    interested_count?: string | number
}

interface IFilters {
    geo_point: IGeoPoint
    dates: IDateRange
    categories: string | null
    formats: string | null
    keyword: string | null
    price: string | null
    radius: IRadius
}

interface IGeoPoint {
    latitude: string
    longitude: string
    radius: string
}

interface IDateRange {
    start_time: string
    end_time: string
}

interface IRadius {
    value: string | null
    min_value: number
}
