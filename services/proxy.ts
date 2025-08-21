import https from 'https'
import axios from 'axios'
import { cert } from '../utils/constants'

function getProxyClient(
    proxyUrl: string,
    headers: {
        'x-http-request-url': string
        'x-website-url'?: string
    }
) {
    return axios.create({
        baseURL: proxyUrl,
        responseType: 'json',
        headers,
        timeout: 120_000,
        httpsAgent: new https.Agent({
            ca: cert!
        })
    })
}

export const proxyService = {
    getProxyClient
}
