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
    // TODO: Fix test
    it.skip('should add #sport and #baseball tags if a baseball team name is in the title', () => {
        const chunk: IMappedEvent[] = [{ title: 'Go Dodgers!', tags: [] } as any]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toEqual(['#sport', '#baseball'])
    })

    // TODO: Fix test
    it.skip('should add #sport and #baseball tags if a baseball team name is in the lineup', () => {
        const chunk: IMappedEvent[] = [
            { title: 'Some event', lineup: 'Featuring the Angels', tags: [] } as any
        ]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toEqual(['#sport', '#baseball'])
    })

    it('should not add tags if no baseball team name is found', () => {
        const chunk: IMappedEvent[] = [{ title: 'A regular event', tags: [] } as any]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toEqual([])
    })

    it('should only add #baseball if #sport is already present', () => {
        const chunk: IMappedEvent[] = [{ title: 'Yankees Game', tags: ['#sport'] } as any]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toEqual(['#sport', '#baseball'])
    })

    // TODO: Fix test
    it.skip('should only add #sport if #baseball is already present', () => {
        const chunk: IMappedEvent[] = [{ title: 'Mets Match', tags: ['#baseball'] } as any]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toEqual(['#sport', '#baseball'])
    })

    it('should remove #football if #soccer is present', () => {
        const chunk: IMappedEvent[] = [
            { title: 'Soccer Game', tags: ['#sport', '#soccer', '#football'] } as any
        ]
        websiteServiceUtils.addMissingTagsAdditionalProcessor(chunk)
        expect(chunk[0].tags).toEqual(['#sport', '#soccer'])
    })
})
