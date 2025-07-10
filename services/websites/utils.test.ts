import { websiteServiceUtils } from './utils'
import { IMappedEvent } from '../../utils/interfaces/events'

describe('isCategorySubcategoryPairPresentInTags', () => {
    it('should return true if a valid category-subcategory pair is present', () => {
        const tags = ['#concerts', '#rock']
        expect(websiteServiceUtils.isCategorySubcategoryPairPresentInTags(tags)).toBe(true)
    })

    it('should return false if only a category tag is present', () => {
        const tags = ['#concerts']
        expect(websiteServiceUtils.isCategorySubcategoryPairPresentInTags(tags)).toBe(false)
    })

    it('should return false if only a subcategory tag is present', () => {
        const tags = ['#rock']
        expect(websiteServiceUtils.isCategorySubcategoryPairPresentInTags(tags)).toBe(false)
    })

    it('should return false if the subcategory does not belong to the category', () => {
        const tags = ['#concerts', '#basketball']
        expect(websiteServiceUtils.isCategorySubcategoryPairPresentInTags(tags)).toBe(false)
    })

    it('should return false for an empty array of tags', () => {
        const tags: string[] = []
        expect(websiteServiceUtils.isCategorySubcategoryPairPresentInTags(tags)).toBe(false)
    })

    it('should return false for an array of tags with no valid pairs', () => {
        const tags = ['#music', '#other']
        expect(websiteServiceUtils.isCategorySubcategoryPairPresentInTags(tags)).toBe(false)
    })

    it('should return true for a more complex array of tags with a valid pair', () => {
        const tags = ['#music', '#other', '#concerts', '#classical']
        expect(websiteServiceUtils.isCategorySubcategoryPairPresentInTags(tags)).toBe(true)
    })
})

describe('addMissingTagsAdditionalProcessor', () => {
    it('should add category tag if subcategory is present and category is missing', () => {
        const chunk: IMappedEvent[] = [
            { tags: ['#rock'] } as any,
            { tags: ['#pop', '#concerts'] } as any,
            { tags: ['#basketball'] } as any
        ]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toContain('#concerts')
        expect(chunk[1].tags).toHaveLength(2)
        expect(chunk[2].tags).toContain('#sport')
    })

    it('should not add category tag if category is already present', () => {
        const chunk: IMappedEvent[] = [
            { tags: ['#concerts', '#rock'] } as any
        ]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toHaveLength(2)
    })

    it('should handle events with no tags', () => {
        const chunk: IMappedEvent[] = [
            {} as any
        ]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toBeUndefined()
    })

    it('should handle events with empty tags array', () => {
        const chunk: IMappedEvent[] = [
            { tags: [] } as any
        ]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toHaveLength(0)
    })

    it('should move category and subcategory to the beginning of the tags array', () => {
        const chunk: IMappedEvent[] = [
            { tags: ['#other', '#rock'] } as any
        ]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toEqual(['#concerts', '#rock', '#other'])
    })
});