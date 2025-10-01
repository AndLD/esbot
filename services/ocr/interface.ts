export interface IOcrService {
    recognize(imageUrl: string): Promise<string | null>
}
