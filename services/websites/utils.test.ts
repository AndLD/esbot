import { websiteServiceUtils } from './utils'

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
