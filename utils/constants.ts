import fs from 'fs'
import path from 'path'
import { getLogger } from './logger'
import { Utils } from './utils'

const logger = getLogger('utils/constants')

export const startTimestamp = Date.now()

export const environment = process.env.NODE_ENV || 'development'
export const isProduction = environment === 'production'

export const JSON_FILENAME = 'data.json'

export const staticDir = path.join(__dirname, '..', 'static')
export const jsonFilePath = path.join(staticDir, JSON_FILENAME)

export enum DATE_TYPE {
    ANNOUNCED_DATE = 'announced_date',
    LISTING_DATE = 'listing_date'
}

export enum WEBSITES {
    RA = 'https://ra.co',
    DICE = 'https://dice.fm',
    TICKETMASTER = 'https://www.ticketmaster.com',
    AXS = 'https://www.axs.com',
    EVENTBRITE = 'https://www.eventbrite.com',
    ALLEVENTS = 'https://allevents.in',
    TODAYTIX = 'https://www.todaytix.com',
    STUBHUB = 'https://www.stubhub.com',
    LIVENATION = 'https://www.livenation.com',
    SEATGEEK = 'https://seatgeek.com',
    VIVIDSEATS = 'https://www.vividseats.com'
}

const TICKETMASTER_API_KEYS = process.env.TICKETMASTER_API_KEYS
if (!TICKETMASTER_API_KEYS) {
    logger.warn('TICKETMASTER parsing not available. TICKETMASTER_API_KEYS env var is not set.')
}

type WebsiteApiDetails = {
    apiBaseUrl: string
    dateType: DATE_TYPE
    apiKeys?: string[]
    pageSize: number
    defaultMaxEventsPerSession: number
    proxyUrl?: string
}

const proxyUrl = process.env.PROXY_URL

export const WEBSITES_API: Record<WEBSITES, WebsiteApiDetails> = {
    [WEBSITES.RA]: {
        apiBaseUrl: WEBSITES.RA,
        dateType: DATE_TYPE.ANNOUNCED_DATE,
        // Max is 100
        pageSize: 100,
        defaultMaxEventsPerSession: 0
    },
    [WEBSITES.DICE]: {
        apiBaseUrl: 'https://api.dice.fm',
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is any
        pageSize: 200,
        defaultMaxEventsPerSession: 0
    },
    [WEBSITES.TICKETMASTER]: {
        apiBaseUrl: 'https://app.ticketmaster.com',
        dateType: DATE_TYPE.LISTING_DATE,
        apiKeys: TICKETMASTER_API_KEYS?.split(',') || [],
        // Max is 200
        pageSize: 200,
        defaultMaxEventsPerSession: 50 // Due to average speed is 1 event per 1 minute
    },
    [WEBSITES.AXS]: {
        apiBaseUrl: 'https://unifiedapisearch.discovery-prod.axs.com',
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is 100
        pageSize: 100,
        defaultMaxEventsPerSession: 0,
        proxyUrl
    },
    [WEBSITES.EVENTBRITE]: {
        apiBaseUrl: WEBSITES.EVENTBRITE,
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is 50
        pageSize: 50,
        defaultMaxEventsPerSession: 0
    },
    [WEBSITES.ALLEVENTS]: {
        apiBaseUrl: WEBSITES.ALLEVENTS,
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is any
        pageSize: 200,
        defaultMaxEventsPerSession: 0
    },
    [WEBSITES.TODAYTIX]: {
        apiBaseUrl: 'https://content-service.todaytix.com',
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is ?
        pageSize: 54,
        defaultMaxEventsPerSession: 0
    },
    [WEBSITES.STUBHUB]: {
        apiBaseUrl: WEBSITES.STUBHUB,
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is any
        pageSize: 200,
        defaultMaxEventsPerSession: 0
    },
    [WEBSITES.LIVENATION]: {
        apiBaseUrl: 'https://api.livenation.com',
        dateType: DATE_TYPE.ANNOUNCED_DATE,
        // Max is ?
        pageSize: 100, // Due to processed 30 events in 1 hour
        defaultMaxEventsPerSession: 28
    },
    [WEBSITES.SEATGEEK]: {
        apiBaseUrl: WEBSITES.SEATGEEK,
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is 100
        pageSize: 100,
        defaultMaxEventsPerSession: 0
    },
    [WEBSITES.VIVIDSEATS]: {
        apiBaseUrl: WEBSITES.VIVIDSEATS,
        dateType: DATE_TYPE.LISTING_DATE,
        // Max is ?
        pageSize: 200,
        defaultMaxEventsPerSession: 0
    }
}

export const IS_MAX_EVENTS_PER_SESSION_STRICT = true

// TODO: Fix mocking
export const IS_MOCK = false

export const TELEGRAM_CHANNEL_ID = process.env.TELEGRAM_CHANNEL_ID

export enum COLLECTION {
    EVENTS = 'events'
}

export const DEFAULT_MAX_EVENTS_PER_SESSION = 0

export const MAX_MESSAGE_CAPTION_SIZE = 2000

export const EVENT_STATUSES_TO_SKIP = ['postponed', 'cancelled', 'canceled']

export enum COUNTRIES {
    USA = 'United States'
}
export const COUNTRIES_BY_CODES: Record<string, COUNTRIES> = {
    US: COUNTRIES.USA
}
export enum CITIES {
    LOS_ANGELES = 'Los Angeles'
}
export const COUNTIES: Record<CITIES, string[]> = {
    [CITIES.LOS_ANGELES]: [
        'Agoura Hills',
        'Alhambra',
        'Arcadia',
        'Artesia',
        'Avalon',
        'Azusa',
        'Baldwin Park',
        'Bell',
        'Bell Gardens',
        'Bellflower',
        'Beverly Hills',
        'Bradbury',
        'Burbank',
        'Calabasas',
        'Carson',
        'Cerritos',
        'Claremont',
        'Commerce',
        'Compton',
        'Covina',
        'Cudahy',
        'Culver City',
        'Diamond Bar',
        'Downey',
        'Duarte',
        'El Monte',
        'El Segundo',
        'Gardena',
        'Glendale',
        'Glendora',
        'Hawaiian Gardens',
        'Hawthorne',
        'Hermosa Beach',
        'Hidden Hills',
        'Huntington Park',
        'Industry',
        'Inglewood',
        'Irwindale',
        'La Cañada Flintridge',
        'La Habra Heights',
        'La Mirada',
        'La Puente',
        'La Verne',
        'Lakewood',
        'Lancaster',
        'Lawndale',
        'Lomita',
        'Long Beach',
        'Los Angeles',
        'Lynwood',
        'Malibu',
        'Manhattan Beach',
        'Maywood',
        'Monrovia',
        'Montebello',
        'Monterey Park',
        'Norwalk',
        'Palmdale',
        'Palos Verdes Estates',
        'Paramount',
        'Pasadena',
        'Pico Rivera',
        'Pomona',
        'Rancho Palos Verdes',
        'Redondo Beach',
        'Rolling Hills',
        'Rolling Hills Estates',
        'Rosemead',
        'San Dimas',
        'San Fernando',
        'San Gabriel',
        'San Marino',
        'Santa Clarita',
        'Santa Fe Springs',
        'Santa Monica',
        'Sierra Madre',
        'Signal Hill',
        'South El Monte',
        'South Gate',
        'South Pasadena',
        'Temple City',
        'Torrance',
        'Vernon',
        'Walnut',
        'West Covina',
        'West Hollywood',
        'Westlake Village',
        'Whittier'
    ]
}

export const BLACKLIST_KEYWORDS = ['parking']

export const SPORT_GAME_NAMES = [
    'soccer',
    'basketball',
    'baseball',
    'football',
    'tennis',
    'hockey',
    'golf',
    'cricket',
    'rugby',
    'volleyball',
    'badminton',
    'table tennis',
    'swimming',
    'boxing',
    'wrestling',
    'mma',
    'cycling',
    'track and field',
    'skiing',
    'snowboarding'
]
export const SPORT_USA_BASEBALL_TEAM_NAMES = [
    'Baltimore Orioles',
    'Boston Red Sox',
    'Chicago White Sox',
    'Cleveland Guardians',
    'Detroit Tigers',
    'Houston Astros',
    'Kansas City Royals',
    'Los Angeles Angels',
    'Minnesota Twins',
    'New York Yankees',
    'Oakland Athletics',
    'Seattle Mariners',
    'Tampa Bay Rays',
    'Texas Rangers',
    'Toronto Blue Jays',
    'Arizona Diamondbacks',
    'Atlanta Braves',
    'Chicago Cubs',
    'Cincinnati Reds',
    'Colorado Rockies',
    'Los Angeles Dodgers',
    'Miami Marlins',
    'Milwaukee Brewers',
    'New York Mets',
    'Philadelphia Phillies',
    'Pittsburgh Pirates',
    'San Diego Padres',
    'San Francisco Giants',
    'St. Louis Cardinals',
    'Washington Nationals',
    'Buffalo Bisons',
    'Charlotte Knights',
    'Durham Bulls',
    'Jacksonville Jumbo Shrimp',
    'Lehigh Valley IronPigs',
    'Norfolk Tides',
    'Rochester Red Wings',
    'Scranton/Wilkes‑Barre RailRiders',
    'Syracuse Mets',
    'Worcester Red Sox',
    'Albuquerque Isotopes',
    'El Paso Chihuahuas',
    'Las Vegas Aviators',
    'Oklahoma City Comets',
    'Reno Aces',
    'Round Rock Express',
    'Sacramento River Cats',
    'Salt Lake Bees',
    'Sugar Land Space Cowboys',
    'Tacoma Rainier’s',
    'Akron RubberDucks',
    'Altoona Curve',
    'Binghamton Rumble Ponies',
    'Chesapeake Baysox',
    'Erie SeaWolves',
    'Harrisburg Senators',
    'Hartford Yard Goats',
    'New Hampshire Fisher Cats',
    'Portland Sea Dogs',
    'Reading Fightin Phils',
    'Richmond Flying Squirrels',
    'Somerset Patriots',
    'Biloxi Shuckers',
    'Birmingham Barons',
    'Chattanooga Lookouts',
    'Columbus Clippers',
    'Knoxville Smokies',
    'Montgomery Biscuits',
    'Pensacola Blue Wahoos',
    'Rocket City Trash Pandas',
    'Amarillo Sod Poodles',
    'Arkansas Travelers',
    'Corpus Christi Hooks',
    'Frisco RoughRiders',
    'Midland RockHounds',
    'Northwest Arkansas Naturals',
    'San Antonio Missions',
    'Springfield Cardinals',
    'Tulsa Drillers',
    'Wichita Wind Surge',
    'Beloit Sky Carp',
    'Cedar Rapids Kernels',
    'Dayton Dragons',
    'Fort Wayne TinCaps',
    'Great Lakes Loons',
    'Lake County Captains',
    'Lansing Lugnuts',
    'Peoria Chiefs',
    'Quad Cities River Bandits',
    'South Bend Cubs',
    'West Michigan Whitecaps',
    'Wisconsin Timber Rattlers',
    'Aberdeen IronBirds',
    'Asheville Tourists',
    'Bowling Green Hot Rods',
    'Brooklyn Cyclones',
    'Greensboro Grasshoppers',
    'Greenville Drive',
    'Hub City Spartanburgers',
    'Hudson Valley Renegades',
    'Jersey Shore BlueClaws',
    'Rome Emperors',
    'Wilmington Blue Rocks',
    'Winston‑Salem Dash',
    'Eugene Emeralds',
    'Everett AquaSox',
    'Hillsboro Hops',
    'Spokane Indians',
    'Tri‑City Dust Devils',
    'Vancouver Canadians',
    'Augusta GreenJackets',
    'Carolina Mudcats',
    'Charleston RiverDogs',
    'Columbia Fireflies',
    'Delmarva Shorebirds',
    'Fayetteville Woodpeckers',
    'Fredericksburg Nationals',
    'Hickory Crawdads',
    'Kannapolis Cannon Ballers',
    'Lynchburg Hillcats',
    'Myrtle Beach Pelicans',
    'Salem Red Sox',
    'Bradenton Marauders',
    'Clearwater Threshers',
    'Daytona Tortugas',
    'Dunedin Blue Jays',
    'Fort Myers Mighty Mussels',
    'Jupiter Hammerheads',
    'Lakeland Flying Tigers',
    'Palm Beach Cardinals',
    'St. Lucie Mets',
    'Tampa Tarpons',
    'Fresno Grizzlies',
    'Inland Empire 66ers',
    'Lake Elsinore Storm',
    'Modesto Nuts',
    'Rancho Cucamonga Quakes',
    'San Jose Giants',
    'Stockton Ports',
    'Visalia Rawhide',
    'Charleston Dirty Birds',
    'Gastonia Ghost Peppers',
    'Hagerstown Flying Boxcars',
    'High Point Rockers',
    'Lancaster Stormers',
    'Lexington Legends',
    'Long Island Ducks',
    'Southern Maryland Blue Crabs',
    'Staten Island FerryHawks',
    'York Revolution',
    'Chicago Dogs',
    'Cleburne Railroaders',
    'Fargo‑Moorhead RedHawks',
    'Gary SouthShore RailCats',
    'Kane County Cougars',
    'Kansas City Monarchs',
    'Lake Country DockHounds',
    'Lincoln Saltdogs',
    'Milwaukee Milkmen',
    'Sioux City Explorers',
    'Sioux Falls Canaries',
    'Winnipeg Goldeyes',
    'Brockton Rox',
    'Evansville Otters',
    'Florence Y’alls',
    'Gateway Grizzlies',
    'Joliet Slammers',
    'Lake Erie Crushers',
    'New Jersey Jackals',
    'New York Boulders',
    'Ottawa Titans',
    'Québec Capitales',
    'Schaumburg Boomers',
    'Sussex County Miners',
    'Tri‑City ValleyCats',
    'Washington Wild Things',
    'Windy City ThunderBolts'
]
export const SPORT_USA_BASEBALL_TEAM_NAMES_WITHOUT_CITIES = [
    'Orioles',
    'Red Sox',
    'White Sox',
    'Guardians',
    'Tigers',
    'Astros',
    'Royals',
    'Angels',
    'Twins',
    'Yankees',
    'Athletics',
    'Mariners',
    'Rays',
    'Rangers',
    'Blue Jays',
    'Diamondbacks',
    'Braves',
    'Cubs',
    'Reds',
    'Rockies',
    'Dodgers',
    'Marlins',
    'Brewers',
    'Mets',
    'Phillies',
    'Pirates',
    'Padres',
    'Giants',
    'Cardinals',
    'Nationals',
    'Bisons',
    'Knights',
    'Bulls',
    'Jumbo Shrimp',
    'IronPigs',
    'Tides',
    'Red Wings',
    'RailRiders',
    'Mets',
    'Red Sox',
    'Isotopes',
    'Chihuahuas',
    'Aviators',
    'Comets',
    'Aces',
    'Express',
    'River Cats',
    'Bees',
    'Space Cowboys',
    'Rainier’s',
    'RubberDucks',
    'Curve',
    'Rumble Ponies',
    'Baysox',
    'SeaWolves',
    'Senators',
    'Yard Goats',
    'Fisher Cats',
    'Sea Dogs',
    'Fightin Phils',
    'Flying Squirrels',
    'Patriots',
    'Shuckers',
    'Barons',
    'Lookouts',
    'Clippers',
    'Smokies',
    'Biscuits',
    'Blue Wahoos',
    'Trash Pandas',
    'Sod Poodles',
    'Travelers',
    'Hooks',
    'RoughRiders',
    'RockHounds',
    'Naturals',
    'Missions',
    'Cardinals',
    'Drillers',
    'Wind Surge',
    'Sky Carp',
    'Kernels',
    'Dragons',
    'TinCaps',
    'Loons',
    'Captains',
    'Lugnuts',
    'Chiefs',
    'River Bandits',
    'Cubs',
    'Whitecaps',
    'Timber Rattlers',
    'IronBirds',
    'Tourists',
    'Hot Rods',
    'Cyclones',
    'Grasshoppers',
    'Drive',
    'Spartanburgers',
    'Renegades',
    'BlueClaws',
    'Emperors',
    'Blue Rocks',
    'Dash',
    'Emeralds',
    'AquaSox',
    'Hops',
    'Indians',
    'Dust Devils',
    'Canadians',
    'GreenJackets',
    'Mudcats',
    'RiverDogs',
    'Fireflies',
    'Shorebirds',
    'Woodpeckers',
    'Nationals',
    'Crawdads',
    'Cannon Ballers',
    'Hillcats',
    'Pelicans',
    'Red Sox',
    'Marauders',
    'Threshers',
    'Tortugas',
    'Blue Jays',
    'Mighty Mussels',
    'Hammerheads',
    'Flying Tigers',
    'Cardinals',
    'Mets',
    'Tarpons',
    'Grizzlies',
    '66ers',
    'Storm',
    'Nuts',
    'Quakes',
    'Giants',
    'Ports',
    'Rawhide',
    'Dirty Birds',
    'Ghost Peppers',
    'Flying Boxcars',
    'Rockers',
    'Stormers',
    'Legends',
    'Ducks',
    'Blue Crabs',
    'FerryHawks',
    'Revolution',
    'Dogs',
    'Railroaders',
    'RedHawks',
    'RailCats',
    'Cougars',
    'Monarchs',
    'DockHounds',
    'Saltdogs',
    'Milkmen',
    'Explorers',
    'Canaries',
    'Goldeyes',
    'Rox',
    'Otters',
    'Y’alls',
    'Grizzlies',
    'Slammers',
    'Crushers',
    'Jackals',
    'Boulders',
    'Titans',
    'Capitales',
    'Boomers',
    'Miners',
    'ValleyCats',
    'Wild Things',
    'ThunderBolts'
]

export const cert = fs.existsSync('./cert/cert.pem') ? fs.readFileSync('./cert/cert.pem') : null

export enum MESSAGE_FORMAT {
    HTML = 'html',
    MARKDOWN = 'markdown',
    TELEGRAM_MARKDOWN = 'telegram_markdown'
}

export const DEFAULT_RATING = 5

export const SEND_PARSED_EVENTS_TO_TELEGRAM = process.env.SEND_PARSED_EVENTS_TO_TELEGRAM === '1'
export const SEND_ALL_PARSED_EVENTS_FOR_VALIDATION =
    process.env.SEND_ALL_PARSED_EVENTS_FOR_VALIDATION === '1'

// Not for search categories, just for definitions
export const NOT_USED_CATEGORIES = (() => {
    const RAW_NOT_USED_CATEGORIES = {
        Business: {
            business: [
                'career',
                'finance',
                'technology',
                'professional',
                'realestate',
                'ai',
                'medical',
                'wts',
                'marketing',
                'networking',
                'meetup',
                'industryevent'
            ],
            education: ['highschool', 'schoolactivities']
        },
        Film: {
            film: ['movie', 'tv', 'filmmedia', 'screening', 'nightmares']
        },
        Religion: {
            religion: [
                'spirituality',
                'mystic',
                'easternreligion',
                'christianity',
                'church',
                'religious'
            ]
        },
        lgbt: {
            lgbt: ['lgbtq', 'lgbtqevents'],
            lesbian: ['lesbianevents']
        },
        Dating: {
            dating: [
                'home',
                'lifestyle',
                'singles',
                'singlesevents',
                'speeddating',
                'speeddate',
                'speeddatingevents'
            ]
        }
        // TODO: Remove?
        // Party: {
        //     party: ['poolparty', 'poolparties', 'whiteparty', 'birthdayparty']
        // },
        // Food: {
        //     food: ['food', 'drink', 'pasta', 'wine', 'foodanddrink']
        // }
    }

    return Utils.escapeCategoryAndTriggerTags(RAW_NOT_USED_CATEGORIES)
})()

export const ALL_NOT_USED_TAGS = (() => {
    const allTags: string[] = []
    for (const category in NOT_USED_CATEGORIES) {
        allTags.push(category)
        for (const subcategory in NOT_USED_CATEGORIES[category]) {
            allTags.push(subcategory)
            allTags.push(...NOT_USED_CATEGORIES[category][subcategory])
        }
    }
    return [...new Set(allTags)]
})()
export const CATEGORIES_WITHOUT_NOT_USED_CATEGORIES = (() => {
    const RAW_CATEGORIES = {
        Concerts: {
            Rock: [
                'rock',
                'alternative rock',
                'hard rock',
                'classic rock',
                'punk rock',
                'alt rock',
                'metal',
                'rock show'
            ],
            Pop: ['pop', 'kpop', 'indiepop', 'poprock'],
            Classical: [
                'classical',
                'symphony',
                'orchestra',
                'chamber music',
                'string quartet',
                'philharmonic',
                'opera',
                'ballet'
            ],
            'Hip-hop': ['hip-hop', 'rap', 'trap', 'old school', 'new school', 'freestyle', 'drill'],
            'R&B': ['rb', 'soul', 'slow jam', 'funk'],
            Alternative: [
                'alternative',
                'indie',
                'indie rock',
                'indie pop',
                'alternative pop',
                'lo-fi',
                'bedroom pop',
                'dream pop'
            ],
            Jazz: ['jazz', 'live jazz', 'bebop', 'smooth jazz', 'blues'],
            Indie: ['indie', 'indie rock', 'indie pop', 'alternative pop'],
            Latin: [
                'latin',
                'reggaeton',
                'salsa',
                'bachata',
                'cumbia',
                'merengue',
                'latin pop',
                // Items added later:
                'latino',
                'afro-latino'
            ],
            'World Music': [
                'world music',
                'global sounds',
                'international music',
                'cultural rhythms',
                'ethnic music',
                'traditional music',
                'folklore',
                'heritage music',
                // Items added later:
                'afrobeats'
            ]
        },
        Sport: {
            Basketball: [
                'basketball',
                'nba',
                'clippers',
                'lakers',
                'hoops',
                '3x3',
                'dunk',
                'basket',
                'court',
                'slam dunk',
                'pickup'
            ],
            Soccer: ['football match', 'mls', 'lafc', 'fifa', 'world cup', 'soccer game'],
            Football: ['football', 'nfl', 'college football', 'super bowl', 'high school football'],
            Tennis: ['tennis', 'serve', 'match point', 'racket'],
            MMA: ['mma', 'ufc', 'mixed martial arts', 'fight night'],
            'Car Racing': [
                'car racing',
                'drift',
                'drag race',
                'track day',
                'auto show',
                'racing event',
                'rally',
                'motorsport',
                'street race'
            ],
            'Running Events': [
                'marathon',
                '5k',
                '10k',
                'half marathon',
                'trail run',
                'city run',
                'fun run',
                'charity run',
                'run club',
                'night run'
            ]
        },
        Theater: {
            Spectacle: ['spectacle', 'immersive show', 'large-scale', 'theatrical experience'],
            Plays: [
                'play',
                'stage play',
                'drama',
                'theatrical performance',
                'broadway play',
                'one-act'
            ],
            Musicals: [
                'musical',
                'musical theater',
                'broadway',
                'show tunes',
                'singing',
                'choreography',
                'musical number'
            ],
            Magic: [
                'magic',
                'illusionist',
                'magician',
                'escape act',
                'card tricks',
                'magic show',
                'hypnosis'
            ],
            Circus: ['circus', 'acrobats', 'clown', 'ringmaster', 'juggling', 'trapeze', 'cirque'],
            Ballet: ['ballet', 'choreography', 'classical dance', 'ensemble'],
            Opera: [
                'opera',
                'aria',
                'libretto',
                'soprano',
                'tenor',
                'mezzo',
                'overture',
                'philharmonic',
                'classical vocals'
            ],
            'Stand-up': ['stand-up', 'comedy', 'open mic', 'comic', 'comedian', 'comedy night']
        },
        Art: {
            'Gallery Openings': [
                'gallery opening',
                'vernissage',
                'new exhibit',
                'art show',
                'artist reception',
                'gallery night'
            ],
            'Art Fairs': ['art fair', 'art expo', 'artist booths', 'art market', 'popup fair'],
            Museums: [
                'museum',
                'exhibition',
                'permanent collection',
                'lacma',
                'the broad',
                'getty',
                'moca',
                'museum night',
                'free museum day'
            ],
            Installations: ['installation', 'immersive', 'light art'],
            'Street Art': ['street art', 'mural', 'graffiti', 'live painting'],
            Talks: [
                'artist talk',
                'curator talk',
                'panel',
                'art discussion',
                'moderated talk',
                'keynote speaker'
            ],
            'Performance Art': ['performance art', 'live act'],
            Workshops: [
                'art workshop',
                'painting class',
                'sculpture workshop',
                'ceramics',
                'creative class',
                'printmaking'
            ],
            // Items added later:
            books: ['author', 'authors', 'authortalks', 'booksigning', 'bookevents', 'romance']
        },
        Family: {
            'Holiday Specials': [
                'holiday event',
                'christmas',
                'halloween',
                'easter',
                'valentine',
                'santa',
                'pumpkin patch'
            ],
            'Family Festivals': ['family festival', 'cultural fest', 'family market'],
            'Amusement Parks': [
                'amusement park',
                'carnival rides',
                'disneyland',
                'universal studios',
                'family ride'
            ],
            'Zoo & Aquarium': [
                'zoo',
                'aquarium',
                'petting zoo',
                'animal encounter',
                'exotic animals',
                'nature park'
            ],
            'Kids’ Concerts': [
                'kids concert',
                'family music',
                "children's music",
                'live kids show',
                'kids band'
            ],
            'Science Events': ['science event', 'science center', 'kids lab', 'discovery center'],
            'Outdoor Games': ['outdoor games', 'relay', 'family picnic'],
            'Craft Workshops': ['craft workshop', 'arts & crafts', 'kids art', 'family art']
        }
    }

    return Utils.escapeCategoryAndTriggerTags(RAW_CATEGORIES)
})()
export const CATEGORIES = (() => {
    return {
        ...CATEGORIES_WITHOUT_NOT_USED_CATEGORIES,
        ...NOT_USED_CATEGORIES
    }
})()

export const ALL_AVAILABLE_TAGS = (() => {
    const allTags: string[] = []
    for (const category in CATEGORIES) {
        allTags.push(category)
        for (const subcategory in CATEGORIES[category]) {
            allTags.push(subcategory)
            allTags.push(...CATEGORIES[category][subcategory])
        }
    }
    return [...new Set(allTags)]
})()

export const CATEGORIES_SUBCATEGORIES = (() => {
    const result: Record<string, string[]> = {}

    for (const category in CATEGORIES) {
        result[category] = Object.keys(CATEGORIES[category])
    }

    return result
})()

export const SUBCATEGORIES_CATEGORIES = (() => {
    const result: Record<string, string> = {}

    for (const category in CATEGORIES) {
        for (const subcategory in CATEGORIES[category]) {
            result[subcategory] = category
        }
    }

    return result
})()

export const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o'
