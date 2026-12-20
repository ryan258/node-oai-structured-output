// Complete synthetic items use the same fields the generation pipeline publishes.
export function savedItem(overrides = {}) {
  return {
    item: 'Synthetic completed step',
    eta: { eta: 'Synthetic estimate' },
    analogy: { event: 'Synthetic event', similarity: 'Similar', lesson: 'A lesson' },
    stakeholders: [{ name: 'Synthetic group', role: 'Participant', description: 'A role' }],
    innovation: { idea: 'Synthetic idea', potential: 'A benefit', challenges: 'A challenge' },
    futureTimelines: { optimistic: 'Earlier', realistic: 'Expected', pessimistic: 'Later' },
    ...overrides,
  };
}

export function malformedItems() {
  return [
    null, [], 'invalid item', { item: 'Missing completed details' },
    savedItem({ item: null }),
    savedItem({ eta: null }),
    savedItem({ eta: { eta: 4 } }),
    savedItem({ analogy: { event: 'Incomplete' } }),
    savedItem({ stakeholders: {} }),
    savedItem({ stakeholders: [null] }),
    savedItem({ stakeholders: [{ name: 'Incomplete' }] }),
    savedItem({ innovation: null }),
    savedItem({ futureTimelines: [] }),
    savedItem({ futureTimelines: { optimistic: 'Earlier', realistic: 'Expected', pessimistic: 'Later', wildcard: null } }),
  ];
}
