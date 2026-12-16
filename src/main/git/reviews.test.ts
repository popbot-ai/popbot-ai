import { describe, expect, it, vi } from 'vitest';

vi.mock('../persistence/settings', () => ({ getSetting: vi.fn(), setSetting: vi.fn() }));
vi.mock('../diagLog', () => ({ dlog: vi.fn() }));
vi.mock('../persistence/chats', () => ({ listClosedChats: vi.fn(() => []), listOpenChats: vi.fn(() => []) }));
vi.mock('../persistence/messages', () => ({ lastUserMessageAtByChat: vi.fn(() => new Map()) }));
vi.mock('./findAcrossRepos', () => ({ findAcrossRepos: vi.fn() }));

import { assigneeLogins, directReviewers, fromGhPrView } from './reviews';

describe('fromGhPrView', () => {
  // `gh pr view --json` returns plain arrays; the search returns { nodes }.
  const raw = {
    number: 7,
    author: { login: 'someone' },
    assignees: [{ id: 'U1', login: 'ben', name: 'Ben' }],
    reviewRequests: [
      { __typename: 'User', login: 'alice' },
      { __typename: 'Team', name: 'Core', slug: 'core' },
    ],
    latestReviews: [{ author: { login: 'carol' }, state: 'APPROVED', submittedAt: '2026-12-01T00:00:00Z' }],
  };

  it('reads assignees from the plain array', () => {
    expect(assigneeLogins(fromGhPrView(raw))).toEqual(['ben']);
  });

  it('reads personally requested reviewers and skips teams', () => {
    expect(directReviewers(fromGhPrView(raw))).toEqual(['alice']);
  });

  it('keeps the latest reviews', () => {
    expect(fromGhPrView(raw).latestReviews?.nodes?.[0]?.author?.login).toBe('carol');
  });

  it('leaves the search shape alone', () => {
    const search = { assignees: { nodes: [{ login: 'ben' }] } };
    expect(assigneeLogins(fromGhPrView(search))).toEqual(['ben']);
  });
});
