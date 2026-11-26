export type FlowOptions = { periodMinutes?: number; levels: number; archiveSource: string };

export const flowPeriods = [
  { minutes: 1, label: '1 dk', interval: '1m' },
  { minutes: 5, label: '5 dk', interval: '1m' },
  { minutes: 15, label: '15 dk', interval: '1m' },
  { minutes: 60, label: '1 sa', interval: '1m' },
  { minutes: 240, label: '4 sa', interval: '1m' },
  { minutes: 1440, label: '24 sa', interval: '5m' },
  { minutes: 10080, label: '7 gün', interval: '1h' },
] as const;

export const defaultFlowOptions: FlowOptions = { periodMinutes: 60, levels: 16, archiveSource: '' };
