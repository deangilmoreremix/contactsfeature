/**
 * Extra demo fixtures for AI panels (kept separate from demoFixtures.ts).
 * Only used when a panel is explicitly in demo mode.
 */

export const demoForecastPipeline = () => {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const stages: Array<[string, number, number, number]> = [
    ['prospecting', 15, 500000, 15],
    ['qualification', 12, 800000, 30],
    ['proposal', 10, 750000, 55],
    ['negotiation', 5, 450000, 75],
  ];
  const deals: any[] = [];
  stages.forEach(([stage, count, total, probability]) => {
    for (let i = 0; i < count; i++) {
      deals.push({
        id: `demo-${stage}-${i + 1}`,
        name: `Demo ${stage} deal ${i + 1}`,
        value: Math.round(total / count),
        stage,
        probability,
        age: 10 + i * 4,
        lastActivity: new Date(now - (i + 1) * day).toISOString(),
        owner: 'Demo Owner',
        industry: 'Software',
        companySize: 200,
        competitors: [],
        riskFactors: [],
        nextSteps: [],
      });
    }
  });
  return deals;
};
