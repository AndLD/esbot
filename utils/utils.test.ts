import { Utils } from './utils';

describe('Utils.refineTags', () => {
    it('should add a category tag if a subcategory is present', () => {
        const tags = ['#rock'];
        const refined = Utils.refineTags(tags);
        expect(refined).toContain('#concerts');
    });

    it('should not add a category tag if it is already present', () => {
        const tags = ['#concerts', '#rock'];
        const refined = Utils.refineTags(tags);
        expect(refined).toEqual(['#concerts', '#rock']);
    });

    it('should handle tags with trigger keywords', () => {
        const tags = ['#metal'];
        const refined = Utils.refineTags(tags);
        expect(refined).toContain('#concerts');
        expect(refined).toContain('#rock');
    });

    it('should return an empty array if no tags are provided', () => {
        const tags: string[] = [];
        const refined = Utils.refineTags(tags);
        expect(refined).toEqual([]);
    });

    it('should handle multiple subcategories from different categories', () => {
        const tags = ['#rock', '#basketball'];
        const refined = Utils.refineTags(tags);
        expect(refined).toContain('#concerts');
        expect(refined).toContain('#sport');
    });

    it('should not add a category if no subcategory or trigger is present', () => {
        const tags = ['#random'];
        const refined = Utils.refineTags(tags);
        expect(refined).toEqual(['#random']);
    });
});
