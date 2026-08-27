import { describe, it, expect } from 'vitest';
import {
  searchCommunityKnowledge,
  buildCommunitySearchLinks,
  COMMUNITY_KNOWLEDGE,
} from '../../../src/docs/communitySearch.js';

describe('buildCommunitySearchLinks', () => {
  it('generates valid search URLs with URL encoding', () => {
    const links = buildCommunitySearchLinks('GlideAjax async error');
    expect(links.community).toContain('q=GlideAjax%20async%20error');
    expect(links.developerPortal).toContain('GlideAjax%20async%20error');
    expect(links.knowledgeBase).toContain('query=GlideAjax%20async%20error');
  });
});

describe('searchCommunityKnowledge', () => {
  it('returns all curated entries available in COMMUNITY_KNOWLEDGE', () => {
    expect(COMMUNITY_KNOWLEDGE.length).toBeGreaterThanOrEqual(6);
  });

  it('finds articles matching query keywords', () => {
    const result = searchCommunityKnowledge('GlideAjax');
    expect(result.articles.length).toBeGreaterThan(0);
    expect(result.articles.some((a) => a.title.toLowerCase().includes('glideajax'))).toBe(true);
    expect(result.searchLinks).toBeDefined();
  });

  it('expands common ServiceNow acronyms (e.g. "br" -> "business rule")', () => {
    const result = searchCommunityKnowledge('br recursion');
    expect(result.articles.length).toBeGreaterThan(0);
    expect(result.articles.some((a) => a.title.toLowerCase().includes('business rule'))).toBe(true);
  });

  it('returns empty article array for blank query while still returning search links', () => {
    const result = searchCommunityKnowledge('   ');
    expect(result.articles).toEqual([]);
    expect(result.searchLinks.community).toBeDefined();
  });

  it('respects the limit argument', () => {
    const result = searchCommunityKnowledge('servicenow', 2);
    expect(result.articles.length).toBeLessThanOrEqual(2);
  });
});
