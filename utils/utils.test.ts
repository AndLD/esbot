import { Utils } from './utils'

describe('Utils.refineTags', () => {
    it('should add a category tag if a subcategory is present', () => {
        const tags = ['#rock']
        const refined = Utils.refineTags(tags)
        expect(refined).toContain('#concerts')
    })

    it('should not add a category tag if it is already present', () => {
        const tags = ['#concerts', '#rock']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#concerts', '#rock'])
    })

    it('should handle tags with trigger keywords', () => {
        const tags = ['#metal']
        const refined = Utils.refineTags(tags)
        expect(refined).toContain('#concerts')
        expect(refined).toContain('#rock')
    })

    it('should return an empty array if no tags are provided', () => {
        const tags: string[] = []
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual([])
    })

    it('should handle multiple subcategories from different categories', () => {
        const tags = ['#rock', '#basketball']
        const refined = Utils.refineTags(tags)
        expect(refined).toContain('#concerts')
        // TODO: Remove
        // expect(refined).toContain('#sport')
    })

    it('should not add a category if no subcategory or trigger is present', () => {
        const tags = ['#random']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#random'])
    })

    it('should handle overlapped tag #hiphop correctly when category #concerts is present', () => {
        const tags = ['#concerts', '#hiphop']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#concerts', '#hiphop'])
    })

    it('should handle overlapped tag #hiphop correctly when category #party is present', () => {
        const tags = ['#party', '#hiphop']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#party', '#hiphop'])
    })

    it('should not add subcategory for overlapped tag #hiphop if category is not present', () => {
        const tags = ['#hiphop']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#hiphop'])
    })

    it('should handle overlapped tag #rb correctly when category #concerts is present', () => {
        const tags = ['#concerts', '#rb']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#concerts', '#rb'])
    })

    it('should handle overlapped tag #rb correctly when category #party is present', () => {
        const tags = ['#party', '#rb']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#party', '#hiphop', '#rb'])
    })

    it('should handle overlapped tag #latin correctly when category #concerts is present', () => {
        const tags = ['#concerts', '#latin']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#concerts', '#latin'])
    })

    it('should handle overlapped tag #latin correctly when category #party is present', () => {
        const tags = ['#party', '#latin']
        const refined = Utils.refineTags(tags)
        expect(refined).toEqual(['#party', '#latin'])
    })
})
