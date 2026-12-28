interface Window {
  scenariaTestAlerts: string[];
  scenariaTestBlocked: string[];
  scenariaTestClicks: string[][];
  scenariaTestDrawings: number;
  scenariaTestEnds: string[];
  scenariaTestLengths: Record<string, Set<number>>;
  scenariaTestLost: boolean;
  scenariaTestOpening: () => object | undefined;
  scenariaTestSaid: string[];
  scenariaTestSamples: () => number;
  scenariaTestSplits: Set<string>;
  scenariaTestStorageUsed: string[];
  scenariaTestWidths: Set<string>;
  tourArrangeClicks: string[];
}
