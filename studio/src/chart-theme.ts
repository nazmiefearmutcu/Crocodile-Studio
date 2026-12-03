import { ColorType, CrosshairMode, type ChartOptions, type DeepPartial } from 'lightweight-charts';
import { localChartTick } from './chart-time';

export const CHART_COLORS = {
  background: '#101c2d',
  text: '#9cadaf',
  mutedText: '#9cadc2',
  border: '#26394f',
  separator: '#26394f',
  separatorHover: '#40546e',
  gridVert: '#20314866',
  gridHorz: '#20314890',
  crosshair: '#859bb6',
  crosshairLabel: '#334964',
} as const;

export function baseChartOptions(options: {
  textColor?: string;
  fontFamily?: string;
  horzGridColor?: string;
  crosshair?: DeepPartial<ChartOptions['crosshair']>;
  timeScale?: DeepPartial<ChartOptions['timeScale']>;
  rightPriceScale?: DeepPartial<ChartOptions['rightPriceScale']>;
  leftPriceScale?: DeepPartial<ChartOptions['leftPriceScale']>;
  localization?: DeepPartial<ChartOptions['localization']>;
} = {}): DeepPartial<ChartOptions> {
  return {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: CHART_COLORS.background },
      textColor: options.textColor ?? CHART_COLORS.text,
      ...(options.fontFamily ? { fontFamily: options.fontFamily } : {}),
      attributionLogo: false,
      panes: {
        separatorColor: CHART_COLORS.separator,
        separatorHoverColor: CHART_COLORS.separatorHover,
      },
    },
    grid: {
      vertLines: { color: CHART_COLORS.gridVert },
      horzLines: { color: options.horzGridColor ?? CHART_COLORS.gridHorz },
    },
    ...(options.crosshair !== undefined
      ? { crosshair: options.crosshair }
      : {
          crosshair: {
            mode: CrosshairMode.Normal,
            horzLine: { color: CHART_COLORS.crosshair, labelBackgroundColor: CHART_COLORS.crosshairLabel },
            vertLine: { color: CHART_COLORS.crosshair, labelBackgroundColor: CHART_COLORS.crosshairLabel },
          },
        }),
    localization: {
      locale: 'tr-TR',
      ...options.localization,
    },
    timeScale: {
      borderColor: CHART_COLORS.border,
      timeVisible: true,
      tickMarkFormatter: localChartTick,
      ...options.timeScale,
    },
    rightPriceScale: {
      borderColor: CHART_COLORS.border,
      ...options.rightPriceScale,
    },
    ...(options.leftPriceScale ? { leftPriceScale: options.leftPriceScale } : {}),
  };
}
